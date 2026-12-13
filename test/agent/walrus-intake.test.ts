import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { contentTypeFor, storeInvoiceAndDecision, storeMissingDecision, type IntakeDeps } from "../../src/agent/walrus-intake.ts";
import type { DecisionFacts } from "../../src/agent/records.ts";
import type { StoredRef } from "../../src/walrus.ts";

const ref = (blobId: string): StoredRef => ({ blobId, blobObjectId: "0x1", entryId: 1, suiTx: "tx", url: `https://agg/v1/blobs/${blobId}` });
const INVOICE_ID = "A".repeat(42) + "w";
const DECISION_ID = "B".repeat(42) + "w";
const bytes = new TextEncoder().encode("%PDF-1.4 fake invoice");
const sha = createHash("sha256").update(bytes).digest("hex");
const facts = {
  id: "r-1",
  at: "2026-12-10T10:00:00.000Z",
  business: "Owner Test Imports",
  vault: "0x00000000000000000000000000000000000000aa",
  readBy: "model",
  invoice: { supplierName: "Atlas", payToAddress: null, invoiceNumber: "1", issueDate: null, dueDate: null, currency: "USD", total: "1", lineItems: [], paymentDetailsChanged: false, textAddressedToAutomation: null, otherConcerns: null },
  invoiceId: null,
  supplier: null,
  matchedBy: null,
  ruleId: null,
  seen: { chainTime: "x", vaultBalanceUsdc: "0", capRemainingUsdc: "0", ruleRemainingUsdc: null },
  checks: [],
  decision: { action: "ask", reason: "Unknown supplier." },
} as unknown as DecisionFacts;

function deps(overrides: Partial<IntakeDeps> = {}) {
  const published: object[] = [];
  const base: IntakeDeps = {
    storeEncrypted: async () => ({ ...ref(INVOICE_ID), network: "mainnet", sealId: "abcd" }),
    storePublic: async (_name, doc) => (published.push(doc), ref(DECISION_ID)),
  };
  return { deps: { ...base, ...overrides }, published };
}

describe("storeInvoiceAndDecision: what an arriving invoice leaves on Walrus", () => {
  it("stores the encrypted invoice and a decision record that points at it", async () => {
    const t = deps();
    const walrus = await storeInvoiceAndDecision(facts, bytes, "application/pdf", t.deps);
    assert.equal(walrus.invoiceSha256, sha);
    assert.equal(walrus.invoice?.blobId, INVOICE_ID);
    assert.equal(walrus.decision?.blobId, DECISION_ID);
    assert.equal(walrus.error, undefined);
    const record = t.published[0] as Record<string, unknown>;
    assert.equal(record.invoiceRef, INVOICE_ID);
    assert.equal(record.invoiceNetwork, "mainnet");
    assert.equal(record.invoiceSha256, sha);
    assert.equal(record.missingInvoiceCopy, false);
  });

  it("if the encrypted upload fails, the decision is still recorded and says the copy is missing", async () => {
    const t = deps({ storeEncrypted: async () => { throw new Error("Seal key servers unreachable"); } });
    const walrus = await storeInvoiceAndDecision(facts, bytes, "application/pdf", t.deps);
    assert.equal(walrus.invoice, null);
    assert.equal(walrus.decision?.blobId, DECISION_ID);
    assert.match(walrus.error ?? "", /Seal key servers unreachable/);
    assert.equal((t.published[0] as Record<string, unknown>).missingInvoiceCopy, true);
    assert.equal((t.published[0] as Record<string, unknown>).invoiceNetwork, null);
  });

  it("if Walrus is down entirely, it never throws: the invoice still gets decided", async () => {
    const down = async () => { throw new Error("fetch failed"); };
    const walrus = await storeInvoiceAndDecision(facts, bytes, "application/pdf", { storeEncrypted: down, storePublic: down });
    assert.equal(walrus.invoice, null);
    assert.equal(walrus.decision, null);
    assert.equal(walrus.invoiceSha256, sha);
    assert.match(walrus.error ?? "", /fetch failed/);
  });
});

describe("storeMissingDecision: the decision record a payment points at, if intake couldn't store it", () => {
  const lost = { ...facts, walrus: { invoice: null, invoiceSha256: sha, decision: null, error: "decision record not stored: fetch failed" } };

  it("stores the decision record of an invoice whose intake upload failed, noting the missing copy", async () => {
    const t = deps();
    assert.equal(await storeMissingDecision(lost, "r-1", t.deps), DECISION_ID);
    const record = t.published[0] as Record<string, unknown>;
    assert.equal(record.schema, "payme.decision/2");
    assert.equal(record.receiptId, "r-1");
    assert.equal(record.invoiceSha256, sha);
    assert.equal(record.missingInvoiceCopy, true);
  });

  it("asks for it under the key intake used, so an intake write that finished late is the one reused", async () => {
    const keys: (string | undefined)[] = [];
    const t = deps({ storePublic: async (_name, _doc, key) => (keys.push(key), ref(DECISION_ID)) });
    await storeInvoiceAndDecision(facts, bytes, "application/pdf", t.deps);
    await storeMissingDecision(lost, "r-1", t.deps);
    assert.match(keys[0] ?? "", /r-1/);
    assert.equal(keys[1], keys[0]);
  });

  it("returns null if it fails again, and stores nothing for invoices from before Walrus", async () => {
    assert.equal(await storeMissingDecision(lost, "r-1", deps({ storePublic: async () => { throw new Error("fetch failed"); } }).deps), null);
    const t = deps();
    assert.equal(await storeMissingDecision(facts, "r-1", t.deps), null);
    assert.equal(t.published.length, 0);
  });
});

describe("contentTypeFor", () => {
  it("names common invoice files and falls back to bytes", () => {
    assert.equal(contentTypeFor("receipts/inbox/a.PDF"), "application/pdf");
    assert.equal(contentTypeFor("x.png"), "image/png");
    assert.equal(contentTypeFor("x.jpeg"), "image/jpeg");
    assert.equal(contentTypeFor("x.unknown"), "application/octet-stream");
  });
});
