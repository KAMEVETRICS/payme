// Plain-language text for the dashboard.
import type { Payment } from "../agent/pay.ts";
import { stillConfirming } from "../circle-states.ts";

const REFUSALS: Record<string, string> = {
  PayeeNotYetActive: "the address is new, so it waits out the 24-hour delay before the first payment",
  PayeeMismatch: "the address does not match the approved one",
  InvoiceAlreadyPaid: "this invoice has already been paid",
  OverBudget: "it is over what is left on the rule",
  OverCap: "it would go over your vault's cap",
  InsufficientBalance: "there is not enough in your vault",
  RuleExpired: "the approval has expired",
  RuleNotActive: "the approval was stopped",
  VaultExpired: "your vault has expired",
};

/** Why a payment did not go out, in a phrase. */
export function paymentProblem(payment: Payment): string | null {
  if (payment.status === "refused") return REFUSALS[payment.reason] ?? `the vault refused it (${payment.reason})`;
  // No Circle transaction: it failed before sending. Every payment stores its record on Walrus first.
  if (payment.status === "failed" && !payment.circleTxId && /\bWalrus\b/.test(payment.error)) return "its record could not be stored on Walrus, so it was not sent";
  if (stillConfirming(payment)) return "Circle is still confirming it, and Payme will check again";
  if (payment.status === "failed") return `it could not be sent (${payment.error || payment.circleState})`;
  return null;
}
