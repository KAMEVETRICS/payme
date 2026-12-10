import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import type { Receipt } from "../../src/agent/process.ts";
import { originalInvoice } from "../../src/web/invoice-original.ts";

const receipt = (id: string, walrus?: Receipt["walrus"]) =>
  ({ id, file: `receipts/uploads/${id}.pdf`, walrus }) as unknown as Receipt;
const stored = { blobId: "b", blobObjectId: "o", entryId: 4, suiTx: "t", url: "u", sealId: "s" };
const pdf = new TextEncoder().encode("%PDF-1.4");
const pdfSha = createHash("sha256").update(pdf).digest("hex");

describe("originalInvoice: the owner opens the invoice behind a decision", () => {
  it("decrypts the copy on Walrus when there is one", async () => {
    let asked: unknown;
    const found = await originalInvoice([receipt("r1", { invoice: stored, invoiceSha256: pdfSha, decision: null })], "r1", {
      readEncrypted: async (ref) => ((asked = ref), pdf),
      readLocal: () => { throw new Error("should not read the local file"); },
    });
    assert.equal(found?.source, "walrus");
    assert.equal(found?.contentType, "application/pdf");
    assert.deepEqual(found?.bytes, pdf);
    assert.deepEqual(asked, stored);
  });

  it("falls back to the file on the server if Walrus can't serve it", async () => {
    const found = await originalInvoice([receipt("r1", { invoice: stored, invoiceSha256: pdfSha, decision: null })], "r1", {
      readEncrypted: async () => { throw new Error("Seal key servers unreachable"); },
      readLocal: () => pdf,
    });
    assert.equal(found?.source, "local");
  });

  it("a copy on Walrus that isn't this invoice is never served: the server's copy is", async () => {
    const found = await originalInvoice([receipt("r1", { invoice: stored, invoiceSha256: pdfSha, decision: null })], "r1", {
      readEncrypted: async () => new TextEncoder().encode("another business's invoice"),
      readLocal: () => pdf,
    });
    assert.equal(found?.source, "local");
    assert.deepEqual(found?.bytes, pdf);
  });

  it("a copy on Walrus that isn't this invoice, and no file on the server: not found", async () => {
    const found = await originalInvoice([receipt("r1", { invoice: stored, invoiceSha256: pdfSha, decision: null })], "r1", {
      readEncrypted: async () => new TextEncoder().encode("another business's invoice"),
      readLocal: () => { throw new Error("ENOENT"); },
    });
    assert.equal(found, null);
  });

  it("an invoice with no Walrus copy is served from the server", async () => {
    const found = await originalInvoice([receipt("r1")], "r1", {
      readEncrypted: async () => { throw new Error("should not ask Walrus"); },
      readLocal: () => pdf,
    });
    assert.equal(found?.source, "local");
  });

  it("a receipt that isn't among this business's decisions is not found", async () => {
    const found = await originalInvoice([receipt("mine")], "someone-elses", {
      readEncrypted: async () => pdf,
      readLocal: () => pdf,
    });
    assert.equal(found, null);
  });

  it("nothing on Walrus and no local file: not found", async () => {
    const found = await originalInvoice([receipt("r1")], "r1", {
      readEncrypted: async () => pdf,
      readLocal: () => { throw new Error("ENOENT"); },
    });
    assert.equal(found, null);
  });
});
