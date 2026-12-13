// The public records Payme stores on Walrus. A payment record is written just before the
// vault pays, and its Walrus blob ID is the `record` the vault requires and emits in Paid,
// so anyone holding the Arc transaction can fetch it and check it against the payment.
//
// Records never include the business's name, the supplier's name, the invoice number, the
// sender's or owner's email address, or local file paths: the vault identifies who paid. The invoice file itself is stored encrypted;
// records carry only its SHA-256 and Walrus ID.
import type { Address, Hex } from "viem";
import { tokenSymbol } from "../arc.ts";
import { networkOf, type WalrusNetwork } from "../walrus-ids.ts";
import type { Check, Decision } from "./checks.ts";
import type { Receipt } from "./process.ts";

export type AuthorisedBy = "agent" | "scheduler" | "owner-approval";

/** What the caller knows about why this payment is happening; payInvoice adds the payment itself. */
export type RecordContext = {
  authorisedBy: AuthorisedBy;
  receiptId: string;
  decisionRecord: string | null; // Walrus blob ID of the decision record
  invoiceSha256: string | null;
} & InvoiceCopy;

/** Where an invoice's encrypted copy is on Walrus; nulls when none was stored. */
export type InvoiceCopy = { invoiceRef: string | null; invoiceNetwork: WalrusNetwork | null };

type StoredCopy = { blobId: string; network?: WalrusNetwork };
export const invoiceCopy = (stored: StoredCopy | null | undefined): InvoiceCopy => ({
  invoiceRef: stored?.blobId ?? null,
  invoiceNetwork: stored ? networkOf(stored) : null,
});

export type PaymentRecordInput = RecordContext & {
  vault: Address;
  ruleId: number;
  invoiceId: Hex;
  payee: Address;
  token: Address;
  amount: bigint;
};

export const ARC_CHAIN = { name: "Arc testnet", chainId: 5042002 } as const;

export function paymentRecord(input: PaymentRecordInput): object {
  return {
    schema: "payme.payment/1",
    chain: ARC_CHAIN,
    vault: input.vault,
    ruleId: input.ruleId,
    invoiceId: input.invoiceId,
    payee: input.payee,
    token: input.token,
    tokenSymbol: tokenSymbol(input.token),
    amount: input.amount.toString(), // base units (6 decimals for USDC and EURC)
    authorisedBy: input.authorisedBy,
    receiptId: input.receiptId,
    decisionRecord: input.decisionRecord,
    invoiceSha256: input.invoiceSha256,
    invoiceRef: input.invoiceRef,
    invoiceNetwork: input.invoiceNetwork,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Who authorised a payment that is tried again later: whoever authorised its first attempt,
 * not whatever process or click sends it again.
 */
export function paymentAuthority(action: Decision["action"], approvedByOwner: boolean): AuthorisedBy {
  if (approvedByOwner) return "owner-approval";
  return action === "pay" ? "agent" : "scheduler";
}

/** The record context for a payment of an invoice already on file (scheduler, approvals, retries). */
export function recordContext(
  receipt: { walrus?: { decision: { blobId: string } | null; invoice: StoredCopy | null; invoiceSha256: string } },
  receiptId: string,
  authorisedBy: AuthorisedBy,
): RecordContext {
  return {
    authorisedBy,
    receiptId,
    decisionRecord: receipt.walrus?.decision?.blobId ?? null,
    invoiceSha256: receipt.walrus?.invoiceSha256 ?? null,
    ...invoiceCopy(receipt.walrus?.invoice),
  };
}

/** What the agent saw and decided about one invoice (a receipt before any payment). */
export type DecisionFacts = Pick<
  Receipt,
  "at" | "vault" | "source" | "readBy" | "invoice" | "invoiceId" | "supplier" | "matchedBy" | "ruleId" | "seen" | "checks" | "decision"
> & { id: string };

export type InvoiceRefs = { invoiceSha256: string; missingInvoiceCopy: boolean } & InvoiceCopy;

// Two checks quote the invoice's own words when they fail (text aimed at the agent, and the
// reader's other concerns, which can repeat bank details or prices). The public record says
// what was found; the words stay in the encrypted invoice.
const FOUND: Record<string, string> = {
  noInstructions: "The invoice contains text aimed at an automated reader. Its wording stays in the encrypted invoice.",
  concerns: "The invoice was flagged for a human review. The details stay in the encrypted invoice.",
};

// Who the business buys from and its invoice numbers stay private: the payee's wallet and the
// amount are on chain anyway, but a name or invoice number would tell anyone who the business
// deals with. Two check lines are reworded; any other line that names the supplier or the
// invoice number has the name replaced, so a check added later can't publish one by mistake.
const NAMELESS: Record<string, (c: Check) => string | null> = {
  supplier: (c) => (c.ok ? null : "No supplier on file matches this invoice's name or address."),
  notPaid: (c) => (c.ok ? null : "This invoice has already been paid."),
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function withoutNames(text: string, names: { supplier: (string | null | undefined)[]; invoiceNumber: string | null | undefined }): string {
  let out = text;
  const replace = (name: string | null | undefined, by: string) => {
    const n = name?.trim();
    if (n && n.length > 1) out = out.replace(new RegExp(escapeRegExp(n), "gi"), by);
  };
  // Longest first, so "Atlas Packaging Ltd" isn't left as "the supplier Ltd".
  for (const n of [...names.supplier].sort((a, b) => (b?.length ?? 0) - (a?.length ?? 0))) replace(n, "the supplier");
  replace(names.invoiceNumber, "this invoice");
  return out;
}

function publicCheck(c: Check, names: Parameters<typeof withoutNames>[1]): Check {
  const detail = (!c.ok && FOUND[c.id]) || NAMELESS[c.id]?.(c) || withoutNames(c.detail, names);
  return { ...c, detail };
}

// The public reason is Payme's own sentence, never the model's: the model's words can repeat
// the supplier, the items or the agreed terms. The model's full reason stays in the owner's
// dashboard. Model errors are for the operator, not the public.
export function publicReason(d: Pick<Decision, "action" | "holdUntil">): string {
  if (d.action === "pay") return "Every check passed, so Payme pays it now.";
  if (d.action === "hold") return `Every check passed. Payme holds it until ${d.holdUntil ?? "it is due"} and pays it then.`;
  return "The agent asked the owner to look at this invoice before paying it.";
}

function publicDecision(d: Decision) {
  return {
    action: d.action,
    reason: publicReason(d),
    holdUntil: d.holdUntil,
    by: d.by,
    ...(d.model ? { model: d.model } : {}),
  };
}

export function decisionRecord(d: DecisionFacts, refs: InvoiceRefs): object {
  const { invoice } = d;
  const names = { supplier: [d.supplier, invoice.supplierName], invoiceNumber: invoice.invoiceNumber };
  return {
    schema: "payme.decision/2",
    chain: ARC_CHAIN,
    receiptId: d.id,
    at: d.at,
    vault: d.vault,
    source: d.source ? { kind: d.source.kind, receivedAt: d.source.receivedAt } : { kind: "upload" },
    readBy: d.readBy,
    // Dates, amount and payee only: the supplier's name, the invoice number, line items (prices)
    // and any text aimed at the agent stay in the encrypted invoice.
    invoice: {
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
      currency: invoice.currency,
      total: invoice.total,
      payToAddress: invoice.payToAddress,
      paymentDetailsChanged: invoice.paymentDetailsChanged,
    },
    invoiceId: d.invoiceId,
    matchedBy: d.matchedBy,
    ruleId: d.ruleId,
    seen: d.seen,
    checks: d.checks.map((c) => publicCheck(c, names)),
    decision: publicDecision(d.decision),
    invoiceSha256: refs.invoiceSha256,
    invoiceRef: refs.invoiceRef,
    invoiceNetwork: refs.invoiceNetwork,
    missingInvoiceCopy: refs.missingInvoiceCopy,
  };
}
