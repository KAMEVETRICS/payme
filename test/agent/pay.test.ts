import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { decodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { payInvoice, paymentOrFailure, sameFailure, type PayDeps, type Payment } from "../../src/agent/pay.ts";
import { CirclePending } from "../../src/circle.ts";
import { USDC } from "../../src/arc.ts";
import { vaultAbi } from "../../src/rules.ts";
import { bytes32FromBlobId } from "../../src/walrus-ids.ts";
import type { StoredRef } from "../../src/walrus.ts";

const vault: Address = getAddress("0x00000000000000000000000000000000000000aa");
const payee: Address = getAddress("0x00000000000000000000000000000000000000bb");
const invoiceId: Hex = `0x${"cd".repeat(32)}`;
const args = {
  vault,
  ruleId: 2,
  invoiceId,
  payee,
  amount: 2_000_000n,
  record: {
    authorisedBy: "scheduler" as const,
    receiptId: "r-1",
    decisionRecord: null,
    invoiceSha256: null,
    invoiceRef: null,
    invoiceNetwork: null,
  },
};
const stored: StoredRef = {
  blobId: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
  blobObjectId: "0x1234",
  entryId: 7,
  suiTx: "SuiDigest",
  url: "https://aggregator.example/v1/blobs/AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
};

/** Deps that record what was called; each test overrides the part it exercises. */
function deps(overrides: Partial<PayDeps> = {}) {
  const calls: string[] = [];
  const sent: Hex[] = [];
  const stores: object[] = [];
  const base: PayDeps = {
    simulate: async () => (calls.push("simulate"), null),
    ruleToken: async () => (calls.push("ruleToken"), USDC),
    store: async (_name, doc) => (calls.push("store"), stores.push(doc), stored),
    findPaid: async () => (calls.push("findPaid"), null),
    circleTx: async (id) => (calls.push("circleTx"), { id, state: "SENT" }),
    execute: async (_vault, callData) => (calls.push("execute"), sent.push(callData), { id: "circle-1", state: "COMPLETE", txHash: `0x${"ee".repeat(32)}` }),
  };
  return { deps: { ...base, ...overrides }, calls, sent, stores };
}

describe("payInvoice: every payment carries its Walrus record", () => {
  it("payInvoice: refused payment uploads nothing", async () => {
    const t = deps({ simulate: async () => ({ reason: "OverBudget", reasonArgs: [2n, 1n, 2_000_000n] }) });
    const payment = await payInvoice(args, t.deps);
    assert.equal(payment.status, "refused");
    assert.equal(payment.status === "refused" && payment.reason, "OverBudget");
    assert.ok(!t.calls.includes("store"), "a refused payment must not spend WAL");
    assert.ok(!t.calls.includes("execute"));
  });

  it("payInvoice: upload failure sends nothing", async () => {
    const t = deps({ store: async () => { throw new Error("Insufficient WAL balance"); } });
    await assert.rejects(payInvoice(args, t.deps), /Insufficient WAL/);
    assert.ok(!t.calls.includes("execute"), "no payment without its record");
  });

  it("payInvoice: pays with the record's blob ID", async () => {
    const t = deps();
    const payment = await payInvoice(args, t.deps);
    assert.deepEqual(t.calls, ["simulate", "ruleToken", "store", "execute"]);
    const { functionName, args: sentArgs } = decodeFunctionData({ abi: vaultAbi, data: t.sent[0] });
    assert.equal(functionName, "pay");
    assert.deepEqual(sentArgs, [2n, invoiceId, payee, 2_000_000n, bytes32FromBlobId(stored.blobId)]);
    assert.equal(payment.status, "paid");
    assert.deepEqual(payment.status === "paid" && payment.record, stored);
  });

  it("the stored record states the payment the vault is asked to make", async () => {
    const t = deps();
    await payInvoice(args, t.deps);
    const record = t.stores[0] as Record<string, unknown>;
    assert.equal(record.amount, "2000000");
    assert.equal(record.payee, payee);
    assert.equal(record.token, USDC);
    assert.equal(record.invoiceId, invoiceId);
    assert.equal(record.authorisedBy, "scheduler");
  });

  it("a Circle failure after the upload is reported with the record it used", async () => {
    const t = deps({ execute: async () => ({ id: "circle-2", state: "FAILED", errorReason: "EXECUTION_REVERTED" }) });
    const payment = await payInvoice(args, t.deps);
    assert.equal(payment.status, "failed");
    assert.deepEqual(payment.status === "failed" && payment.record, stored);
  });
});

describe("payInvoice: a payment tried again doesn't pay for its record again", () => {
  const outOfGas = () => deps({ execute: async () => ({ id: "circle-3", state: "FAILED", errorReason: "INSUFFICIENT_NATIVE_TOKEN" }) });

  it("an unchanged payment reuses the record its last attempt stored", async () => {
    const first = await payInvoice(args, outOfGas().deps);
    const t = deps();
    const payment = await payInvoice({ ...args, previous: first }, t.deps);
    assert.deepEqual(t.calls, ["simulate", "ruleToken", "execute"], "no second upload");
    assert.deepEqual(decodeFunctionData({ abi: vaultAbi, data: t.sent[0] }).args[4], bytes32FromBlobId(stored.blobId));
    assert.equal(payment.status, "paid");
  });

  it("asks for its record under a key naming the receipt and the payment, so a write that outlasts an attempt is reused", async () => {
    const keys: (string | undefined)[] = [];
    const t = deps({ store: async (_name, _doc, key) => (keys.push(key), stored) });
    await payInvoice(args, t.deps);
    await payInvoice(args, t.deps);
    await payInvoice({ ...args, amount: 3_000_000n }, t.deps);
    assert.match(keys[0] ?? "", /r-1/);
    assert.equal(keys[1], keys[0], "the same payment tried again asks for the same record");
    assert.notEqual(keys[2], keys[0], "a payment that changed needs a record of its own");
  });

  it("a payment that changed (another rule, here) stores a new record", async () => {
    const first = await payInvoice(args, outOfGas().deps);
    const t = deps();
    await payInvoice({ ...args, ruleId: 5, previous: first }, t.deps);
    assert.deepEqual(t.calls, ["simulate", "ruleToken", "store", "execute"]);
  });

  it("a request to Circle that throws keeps the record for the next attempt", async () => {
    const t = deps({ execute: async () => { throw new Error("Circle API unavailable"); } });
    const payment = await payInvoice(args, t.deps);
    assert.equal(payment.status, "failed");
    assert.deepEqual(payment.status === "failed" && payment.record, stored);
    const again = deps();
    await payInvoice({ ...args, previous: payment }, again.deps);
    assert.ok(!again.calls.includes("store"));
  });

  it("the scheduler keeps a failure that newly carries a record, and skips one that repeats", () => {
    const noRecord: Payment = { status: "failed", circleTxId: "", circleState: "ERROR", error: "Walrus call failed: fetch failed" };
    const withRecord: Payment = { status: "failed", circleTxId: "circle-3", circleState: "FAILED", error: "INSUFFICIENT_NATIVE_TOKEN", record: stored, recordKey: "k" };
    assert.equal(sameFailure(noRecord, withRecord), false);
    assert.equal(sameFailure(withRecord, { ...withRecord, circleTxId: "circle-4" }), true);
    assert.equal(sameFailure(noRecord, { ...noRecord, error: "Walrus didn't finish within 60 s" }), true);
  });

  // A retry that reused the record and reached Circle, which is still confirming it. Unsaved,
  // the next run would see only the earlier, finished failure and send another transaction
  // instead of asking Circle how this one ended.
  it("the scheduler keeps a retry Circle is still confirming under a new transaction", () => {
    const finished: Payment = { status: "failed", circleTxId: "circle-3", circleState: "FAILED", error: "INSUFFICIENT_NATIVE_TOKEN", record: stored, recordKey: "k" };
    const confirming: Payment = { status: "failed", circleTxId: "circle-4", circleState: "SENT", error: "", record: stored, recordKey: "k" };
    assert.equal(sameFailure(finished, confirming), false);
    assert.equal(sameFailure(confirming, { ...confirming, circleState: "QUEUED" }), true, "the same transaction still confirming is unchanged");
    // A stuck transaction was sent again and the new one failed: without saving it, the stuck
    // one stays the last attempt and every run sends again.
    assert.equal(sameFailure(confirming, { ...finished, circleTxId: "circle-6" }), false);
  });
});

describe("payInvoice: a payment points at its decision even if intake couldn't store it", () => {
  it("stores the missing decision record first and points the payment record at it", async () => {
    const t = deps();
    let asked = 0;
    await payInvoice({ ...args, storeDecision: async () => (asked++, "DecisionBlob") }, t.deps);
    assert.equal(asked, 1);
    assert.equal((t.stores[0] as Record<string, unknown>).decisionRecord, "DecisionBlob");
  });

  it("doesn't store it again when the invoice already has one, or when the record is reused", async () => {
    let asked = 0;
    const storeDecision = async () => (asked++, "DecisionBlob");
    await payInvoice({ ...args, record: { ...args.record, decisionRecord: "Existing" }, storeDecision }, deps().deps);
    const first = await payInvoice({ ...args, record: { ...args.record, decisionRecord: "Existing" } }, deps({ execute: async () => ({ id: "c", state: "FAILED" }) }).deps);
    await payInvoice({ ...args, previous: first, storeDecision }, deps().deps);
    assert.equal(asked, 0);
  });

  it("pays without it if storing it fails again", async () => {
    const t = deps();
    const payment = await payInvoice({ ...args, storeDecision: async () => null }, t.deps);
    assert.equal((t.stores[0] as Record<string, unknown>).decisionRecord, null);
    assert.equal(payment.status, "paid");
  });
});

describe("payInvoice: a payment Circle is still confirming when the attempt stops waiting", () => {
  const paidTx: Hex = `0x${"ab".repeat(32)}`;
  const pendingAttempt = () => payInvoice(args, deps({ execute: async () => { throw new CirclePending("circle-5", "SENT"); } }).deps);

  it("is kept as not confirmed yet, with its Circle id and record, not as a failure", async () => {
    const payment = await pendingAttempt();
    assert.equal(payment.status, "failed");
    assert.equal(payment.status === "failed" && payment.circleTxId, "circle-5");
    assert.equal(payment.status === "failed" && payment.circleState, "SENT");
    assert.deepEqual(payment.status === "failed" && payment.record, stored);
  });

  it("the next attempt asks Circle first: confirmed means paid, and nothing is sent again", async () => {
    const previous = await pendingAttempt();
    const t = deps({ circleTx: async (id) => (t.calls.push("circleTx"), { id, state: "COMPLETE", txHash: paidTx }) });
    const payment = await payInvoice({ ...args, previous }, t.deps);
    assert.equal(payment.status === "paid" && payment.txHash, paidTx);
    assert.deepEqual(payment.status === "paid" && payment.record, stored);
    assert.deepEqual(t.calls, ["circleTx"]);
  });

  it("still confirming: nothing is sent, and the attempt counts as unchanged", async () => {
    const previous = await pendingAttempt();
    const t = deps();
    const payment = await payInvoice({ ...args, previous }, t.deps);
    assert.deepEqual(t.calls, ["circleTx"]);
    assert.ok(sameFailure(previous, payment), "the scheduler doesn't log it again");
  });

  it("notes when Circle started confirming it", async () => {
    const before = Date.now();
    const payment = await pendingAttempt();
    const since = payment.status === "failed" ? Date.parse(payment.pendingSince ?? "") : NaN;
    assert.ok(since >= before && since <= Date.now());
  });

  // Circle can leave a transaction unfinished for good (STUCK), or lose it (UNKNOWN). The
  // vault pays each invoice once, so checking it again and sending it again can't pay twice.
  it("not finished after 15 minutes: checked against the vault again and sent again, with the same record", async () => {
    const previous: Payment = { ...(await pendingAttempt()), pendingSince: new Date(Date.now() - 16 * 60_000).toISOString() } as Payment;
    const t = deps({ circleTx: async (id) => (t.calls.push("circleTx"), { id, state: "STUCK" }) });
    const payment = await payInvoice({ ...args, previous }, t.deps);
    assert.deepEqual(t.calls, ["circleTx", "simulate", "ruleToken", "execute"], "no new record is bought");
    assert.equal(payment.status, "paid");
  });

  it("saved before Payme noted when it started: treated as past the wait", async () => {
    const { pendingSince: _, ...previous } = (await pendingAttempt()) as Extract<Payment, { status: "failed" }>;
    const t = deps({ circleTx: async (id) => (t.calls.push("circleTx"), { id, state: "UNKNOWN" }) });
    await payInvoice({ ...args, previous }, t.deps);
    assert.deepEqual(t.calls, ["circleTx", "simulate", "ruleToken", "execute"]);
  });

  it("failed after all: tried again with the same record", async () => {
    const previous = await pendingAttempt();
    const t = deps({ circleTx: async (id) => (t.calls.push("circleTx"), { id, state: "FAILED", errorReason: "EXECUTION_REVERTED" }) });
    const payment = await payInvoice({ ...args, previous }, t.deps);
    assert.deepEqual(t.calls, ["circleTx", "simulate", "ruleToken", "execute"]);
    assert.equal(payment.status, "paid");
  });
});

describe("payInvoice: an invoice the vault says is already paid", () => {
  const alreadyPaid = { simulate: async () => ({ reason: "InvoiceAlreadyPaid", reasonArgs: [invoiceId] }) };
  const paidTx: Hex = `0x${"ab".repeat(32)}`;
  const onChain = { txHash: paidTx, record: bytes32FromBlobId(stored.blobId) };

  it("finds the payment on chain and records it as paid, with the record its last attempt stored", async () => {
    // An earlier attempt went out but was never recorded as paid (the process stopped, or Circle answered late).
    const t = deps({ ...alreadyPaid, findPaid: async () => (t.calls.push("findPaid"), onChain) });
    const previous: Payment = { status: "failed", circleTxId: "", circleState: "ERROR", error: "Circle API unavailable", record: stored, recordKey: "k" };
    const payment = await payInvoice({ ...args, previous }, t.deps);
    assert.equal(payment.status, "paid");
    assert.equal(payment.status === "paid" && payment.txHash, paidTx);
    assert.deepEqual(payment.status === "paid" && payment.record, stored);
    assert.deepEqual(t.calls, ["findPaid"], "nothing is stored or sent again");
  });

  it("names the record from the chain when no earlier attempt kept it", async () => {
    const t = deps({ ...alreadyPaid, findPaid: async () => onChain });
    const payment = await payInvoice(args, t.deps);
    assert.equal(payment.status === "paid" && payment.record.blobId, stored.blobId);
    assert.ok(payment.status === "paid" && payment.record.url.endsWith(stored.blobId));
  });

  it("stays refused if the payment can't be found", async () => {
    const t = deps(alreadyPaid);
    const payment = await payInvoice(args, t.deps);
    assert.equal(payment.status === "refused" && payment.reason, "InvoiceAlreadyPaid");
  });

  it("other refusals don't look for a payment", async () => {
    const t = deps({ simulate: async () => ({ reason: "OverBudget", reasonArgs: [] }) });
    await payInvoice(args, t.deps);
    assert.ok(!t.calls.includes("findPaid"));
  });
});

describe("paymentOrFailure: a payment that couldn't be attempted is kept as an unpaid attempt", () => {
  it("passes a real outcome through unchanged", async () => {
    const refused = { status: "refused" as const, reason: "OverBudget", reasonArgs: [] };
    assert.deepEqual(await paymentOrFailure(async () => refused), refused);
  });

  it("turns a thrown error (e.g. Walrus down) into a failed attempt that will be retried", async () => {
    const payment = await paymentOrFailure(async () => { throw new Error("Walrus didn't finish within 60 s"); });
    assert.deepEqual(payment, { status: "failed", circleTxId: "", circleState: "ERROR", error: "Walrus didn't finish within 60 s" });
  });

  // The owner's Retry while Circle is still confirming the last attempt, and asking Circle
  // fails (the network). Forgetting that transaction would have the next run send another,
  // and forgetting the record would buy a new one on Walrus.
  it("keeps the last attempt's Circle transaction and record when a retry throws", async () => {
    const previous: Payment = { status: "failed", circleTxId: "circle-5", circleState: "SENT", error: "", record: stored, recordKey: "k" };
    const payment = await paymentOrFailure(async () => { throw new Error("fetch failed"); }, previous);
    assert.deepEqual(payment, { ...previous, error: "fetch failed" });
  });

  it("a last attempt that was refused leaves nothing to keep", async () => {
    const previous: Payment = { status: "refused", reason: "OverBudget", reasonArgs: [] };
    const payment = await paymentOrFailure(async () => { throw new Error("fetch failed"); }, previous);
    assert.deepEqual(payment, { status: "failed", circleTxId: "", circleState: "ERROR", error: "fetch failed" });
  });
});
