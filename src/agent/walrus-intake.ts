// When an invoice arrives: store the file encrypted on Walrus and the agent's decision as a
// public record pointing at it. Walrus trouble never stops an invoice from being decided:
// whatever couldn't be stored is null, and the reason is kept on the receipt.
import { createHash } from "node:crypto";
import { extname } from "node:path";
import { storeEncrypted, storePublic, type StoredRef } from "../walrus.ts";
import { decisionRecord, type DecisionFacts } from "./records.ts";
import type { Receipt } from "./process.ts";

export type IntakeDeps = {
  storeEncrypted: (name: string, bytes: Uint8Array, contentType: string) => Promise<StoredRef & { sealId: string }>;
  /** With a key, a record already stored under it is reused (see walrus-once.ts). */
  storePublic: (name: string, doc: object, key?: string) => Promise<StoredRef>;
};

const TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".txt": "text/plain",
  ".html": "text/html",
  ".eml": "message/rfc822",
  ".json": "application/json",
};

export const contentTypeFor = (file: string) => TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// One decision record per receipt: a payment that stores it later gets intake's, if that
// write finished after intake stopped waiting.
const decisionKey = (receiptId: string) => `decision:${receiptId}`;

export async function storeInvoiceAndDecision(
  facts: DecisionFacts,
  bytes: Uint8Array,
  contentType: string,
  deps: IntakeDeps = { storeEncrypted, storePublic },
): Promise<NonNullable<Receipt["walrus"]>> {
  const invoiceSha256 = createHash("sha256").update(bytes).digest("hex");
  const errors: string[] = [];

  const invoice = await deps.storeEncrypted(`invoice-${facts.id}`, bytes, contentType).catch((err) => {
    errors.push(`invoice not stored: ${message(err)}`);
    return null;
  });
  const record = decisionRecord(facts, { invoiceSha256, invoiceRef: invoice?.blobId ?? null, missingInvoiceCopy: !invoice });
  const decision = await deps.storePublic(`decision-${facts.decision.action}-${facts.id}`, record, decisionKey(facts.id)).catch((err) => {
    errors.push(`decision record not stored: ${message(err)}`);
    return null;
  });

  return { invoice, invoiceSha256, decision, ...(errors.length ? { error: errors.join("; ") } : {}) };
}

/**
 * The decision record for a payment of an invoice whose intake upload failed, stored now so
 * the payment record can point at it. Null if it fails again (the payment still goes ahead)
 * or if the invoice came in before Walrus records existed.
 */
export async function storeMissingDecision(
  receipt: Omit<DecisionFacts, "id"> & { walrus?: Receipt["walrus"] },
  receiptId: string,
  deps: Pick<IntakeDeps, "storePublic"> = { storePublic },
): Promise<string | null> {
  const { walrus } = receipt;
  if (!walrus) return null;
  if (walrus.decision) return walrus.decision.blobId;
  const record = decisionRecord(
    { ...receipt, id: receiptId },
    { invoiceSha256: walrus.invoiceSha256, invoiceRef: walrus.invoice?.blobId ?? null, missingInvoiceCopy: !walrus.invoice },
  );
  try {
    return (await deps.storePublic(`decision-${receipt.decision.action}-${receiptId}`, record, decisionKey(receiptId))).blobId;
  } catch (err) {
    console.warn(`The decision record for ${receiptId} still couldn't be stored; paying without it: ${message(err)}`);
    return null;
  }
}
