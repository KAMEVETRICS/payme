import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { Payment } from "../../src/agent/pay.ts";
import type { Receipt } from "../../src/agent/process.ts";
import { itemState, type Resolution } from "../../src/web/resolutions.ts";

const vault = "0x00000000000000000000000000000000000000a1" as const;
const asked = {
  id: "r-1",
  at: "2026-12-10T10:00:00.000Z",
  vault,
  invoice: { supplierName: "Adebayo Fabrics Ltd", invoiceNumber: "INV-1", total: "0.50", currency: "USD", dueDate: null, otherConcerns: null },
  ruleId: null,
  checks: [],
  decision: { action: "ask", reason: "New supplier.", holdUntil: null, by: "model" },
  dryRun: false,
  payment: null,
} as unknown as Receipt;

const paid: Payment = {
  status: "paid",
  txHash: `0x${"ee".repeat(32)}`,
  circleTxId: "circle-1",
  record: { blobId: "b", blobObjectId: "o", entryId: 1, suiTx: "t", url: "u" },
};
const event = (kind: "approved" | "retried" | "scheduled", payment: Payment, at: string): Resolution => ({
  kind,
  receiptId: "r-1",
  vault,
  at,
  by: kind === "scheduled" ? "Payer" : "owner",
  ruleId: 3,
  payment,
});

describe("itemState: a payment confirmed on chain stays paid", () => {
  it("whatever attempt is logged after it: a failed send or a refusal", () => {
    const later: Payment[] = [
      { status: "failed", circleTxId: "circle-2", circleState: "FAILED", error: "execution reverted" },
      { status: "refused", reason: "InvoiceAlreadyPaid", reasonArgs: [] },
    ];
    for (const payment of later) {
      const state = itemState(asked, [event("approved", paid, "2026-12-10T10:05:00.000Z"), event("retried", payment, "2026-12-10T10:05:01.000Z")]);
      assert.equal(state.state, "paid", `a ${payment.status} attempt logged after the payment must not undo it`);
      assert.equal(state.state === "paid" && state.payment.txHash, paid.txHash);
      assert.equal(state.state === "paid" && state.approvedByOwner, true);
    }
  });
});
