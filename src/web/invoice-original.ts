// The invoice file behind one of a business's decisions, for its signed-in owner. The copy on
// Walrus is encrypted; Payme's server decrypts it with its publisher capability. If Walrus
// can't serve it, the file kept on the server is used instead.
//
// The Walrus copy is looked up by its entry number in the publication this server is set up
// with now. After a new publication (a rerun of walrus:setup, or receipts copied to another
// environment) that number can belong to another invoice, so the decrypted file is served
// only if its SHA-256 is the one recorded when this invoice arrived.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { Receipt } from "../agent/process.ts";
import { contentTypeFor } from "../agent/walrus-intake.ts";
import type { WalrusNetwork } from "../walrus-ids.ts";
import { readEncrypted } from "../walrus.ts";
import { receiptIdOf } from "./activity.ts";

export type OriginalDeps = {
  readEncrypted: (ref: { entryId: number; network?: WalrusNetwork }) => Promise<Uint8Array>;
  readLocal: (file: string) => Uint8Array;
};

export type Original = { bytes: Uint8Array; contentType: string; name: string; source: "walrus" | "local" };

/** `decisions` must be this business's own; anything else is not found. */
export async function originalInvoice(
  decisions: Receipt[],
  receiptId: string,
  deps: OriginalDeps = { readEncrypted, readLocal: (file) => readFileSync(file) },
): Promise<Original | null> {
  const receipt = decisions.find((r) => receiptIdOf(r) === receiptId);
  if (!receipt) return null;
  const file = { contentType: contentTypeFor(receipt.file), name: basename(receipt.file) };
  if (receipt.walrus?.invoice) {
    try {
      const bytes = await deps.readEncrypted(receipt.walrus.invoice);
      if (createHash("sha256").update(bytes).digest("hex") === receipt.walrus.invoiceSha256) return { ...file, bytes, source: "walrus" };
      console.warn(`The Walrus copy of invoice ${receiptId} isn't the invoice on file (another publication?); using the server's copy`);
    } catch {
      // Walrus or the Seal key servers unavailable: try the server's copy.
    }
  }
  try {
    return { ...file, bytes: deps.readLocal(receipt.file), source: "local" };
  } catch {
    return null;
  }
}
