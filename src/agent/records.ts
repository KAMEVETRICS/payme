// The public records Payme stores on Walrus. A payment record is written just before the
// vault pays, and its Walrus blob ID is the `record` the vault requires and emits in Paid,
// so anyone holding the Arc transaction can fetch it and check it against the payment.
//
// Records never include the business's name, the sender's or owner's email address, or local
// file paths: the vault identifies who paid. The invoice file itself is stored encrypted;
// records carry only its SHA-256 and Walrus ID.
import type { Address, Hex } from "viem";
import { tokenSymbol } from "../arc.ts";
import type { Check, Decision } from "./checks.ts";
import type { Receipt } from "./process.ts";

export type AuthorisedBy = "agent" | "scheduler" | "owner-approval";

/** What the caller knows about why this payment is happening; payInvoice adds the payment itself. */
export type RecordContext = {
  authorisedBy: AuthorisedBy;
  receiptId: string;
  decisionRecord: string | null; // Walrus blob ID of the decision record
  invoiceSha256: string | null;
  invoiceRef: string | null; // Walrus blob ID of the encrypted invoice
};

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
  receipt: { walrus?: { decision: { blobId: string } | null; invoice: { blobId: string } | null; invoiceSha256: string } },
  receiptId: string,
  authorisedBy: AuthorisedBy,
): RecordContext {
  return {
    authorisedBy,
    receiptId,
    decisionRecord: receipt.walrus?.decision?.blobId ?? null,
    invoiceSha256: receipt.walrus?.invoiceSha256 ?? null,
    invoiceRef: receipt.walrus?.invoice?.blobId ?? null,
  };
}

/** What the agent saw and decided about one invoice (a receipt before any payment). */
export type DecisionFacts = Pick<
  Receipt,
  "at" | "vault" | "source" | "readBy" | "invoice" | "invoiceId" | "supplier" | "matchedBy" | "ruleId" | "seen" | "checks" | "decision"
> & { id: string };

export type InvoiceRefs = { invoiceSha256: string; invoiceRef: string | null; missingInvoiceCopy: boolean };

// Two checks quote the invoice's own words when they fail (text aimed at the agent, and the
// reader's other concerns, which can repeat bank details or prices). The public record says
// what was found; the words stay in the encrypted invoice.
const FOUND: Record<string, string> = {
  noInstructions: "The invoice contains text aimed at an automated reader. Its wording stays in the encrypted invoice.",
  concerns: "The invoice was flagged for a human review. The details stay in the encrypted invoice.",
};

const publicCheck = (c: Check): Check => (!c.ok && FOUND[c.id] ? { ...c, detail: FOUND[c.id] } : c);

// An "ask" is about something that looked wrong, so its reason can repeat what the invoice
// said; pay and hold reasons say why it was fine, and the model is told they are published.
// Model errors are for the operator, not the public.
function publicDecision(d: Decision) {
  return {
    action: d.action,
    reason: d.action === "ask" ? "The agent asked the owner to look at this invoice before paying it." : d.reason,
    holdUntil: d.holdUntil,
    by: d.by,
    ...(d.model ? { model: d.model } : {}),
  };
}

export function decisionRecord(d: DecisionFacts, refs: InvoiceRefs): object {
  const { invoice } = d;
  return {
    schema: "payme.decision/1",
    chain: ARC_CHAIN,
    receiptId: d.id,
    at: d.at,
    vault: d.vault,
    source: d.source ? { kind: d.source.kind, receivedAt: d.source.receivedAt } : { kind: "upload" },
    readBy: d.readBy,
    // The headline fields only: line items (prices) and any text aimed at the agent stay in the
    // encrypted invoice.
    invoice: {
      supplierName: invoice.supplierName,
      invoiceNumber: invoice.invoiceNumber,
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
      currency: invoice.currency,
      total: invoice.total,
      payToAddress: invoice.payToAddress,
      paymentDetailsChanged: invoice.paymentDetailsChanged,
    },
    invoiceId: d.invoiceId,
    supplier: d.supplier,
    matchedBy: d.matchedBy,
    ruleId: d.ruleId,
    seen: d.seen,
    checks: d.checks.map(publicCheck),
    decision: publicDecision(d.decision),
    invoiceSha256: refs.invoiceSha256,
    invoiceRef: refs.invoiceRef,
    missingInvoiceCopy: refs.missingInvoiceCopy,
  };
}
