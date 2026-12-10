import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { getAddress, type Address } from "viem";
import type { Receipt } from "../../src/agent/process.ts";
import { businessHistory } from "../../src/web/business-history.ts";
import { itemState, type Resolution } from "../../src/web/resolutions.ts";
import type { Business } from "../../src/web/store.ts";
import { stillOpen } from "../../src/web/vault-move.ts";

const oldVault: Address = getAddress("0x00000000000000000000000000000000000000a1");
const newVault: Address = getAddress("0x00000000000000000000000000000000000000a2");

function receipt(id: string, vault: Address, action: "pay" | "hold" | "ask", payment: Receipt["payment"] = null): Receipt {
  return {
    id,
    at: "2026-12-09T10:00:00.000Z",
    business: "Test business",
    vault,
    file: `data/uploads/${id}.pdf`,
    readBy: "model",
    invoice: {
      supplierName: "Adebayo Fabrics Ltd",
      payToAddress: "0xC8d0AaeC424D993F3673AB1d010758bA4B4B5116",
      invoiceNumber: id,
      issueDate: "2026-12-09",
      dueDate: "2026-12-12",
      currency: "USD",
      total: "0.50",
      lineItems: [],
      paymentDetailsChanged: false,
      textAddressedToAutomation: null,
      otherConcerns: null,
    },
    invoiceId: `0x${"cd".repeat(32)}`,
    supplier: "Adebayo Fabrics Ltd",
    matchedBy: "address",
    ruleId: 1,
    seen: { chainTime: "2026-12-09T10:00:00.000Z", vaultBalanceUsdc: "2", capRemainingUsdc: "2", ruleRemainingUsdc: "2" },
    checks: [],
    decision: { action, reason: "test", holdUntil: action === "hold" ? "2026-12-12" : null, by: "model" },
    dryRun: false,
    payment,
  };
}

const paidOut: Receipt["payment"] = {
  status: "paid",
  txHash: `0x${"ee".repeat(32)}`,
  circleTxId: "circle-1",
  record: { blobId: "b", blobObjectId: "o", entryId: 1, suiTx: "t", url: "u" },
};
const notSent: Receipt["payment"] = { status: "failed", circleTxId: "", circleState: "ERROR", error: "fetch failed" };

const held = receipt("held", oldVault, "hold");
const asked = receipt("asked", oldVault, "ask");
const paid = receipt("paid", oldVault, "pay", paidOut);
const unpaid = receipt("unpaid", oldVault, "pay", notSent);

describe("moving to a new vault: invoices still waiting on the old one", () => {
  it("before the move, the owner is told which invoices won't move: held, waiting for an answer, or not paid yet", () => {
    assert.deepEqual(stillOpen([held, asked, paid, unpaid], new Map()).map((r) => r.id), ["held", "asked", "unpaid"]);
  });

  it("an invoice the owner already rejected isn't among them", () => {
    const rejected: Resolution = { kind: "rejected", receiptId: "asked", vault: oldVault, at: "2026-12-09T11:00:00.000Z", by: "owner" };
    assert.deepEqual(stillOpen([asked], new Map([["asked", [rejected]]])), []);
  });

  it("after the move, they show as left behind; paid ones and the new vault's invoices are unchanged", () => {
    const business = {
      vault: newVault,
      previousVaults: [{ vault: oldVault, suppliers: [], movedAt: "2026-12-10T12:00:00.000Z" }],
    } as unknown as Business;
    const fresh = receipt("fresh", newVault, "hold");
    const decisionsByVault = new Map([[oldVault, [held, asked, paid, unpaid]], [newVault, [fresh]]]);
    const { decisions, answers } = businessHistory(business, {
      decisionsFor: (vault) => decisionsByVault.get(vault) ?? [],
      resolutionsFor: () => new Map(),
    });
    const states = Object.fromEntries(decisions.map((d) => [d.id, itemState(d, answers.get(d.id!)).state]));
    assert.deepEqual(states, { held: "left-behind", asked: "left-behind", paid: "done", unpaid: "left-behind", fresh: "held" });
  });
});
