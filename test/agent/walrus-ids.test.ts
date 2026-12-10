import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { blobIdFromBytes32, bytes32FromBlobId } from "../../src/walrus-ids.ts";

// Bytes 0x00..0x1f: shows the conversion keeps byte order (no reversal, no padding).
const SEQUENCE_ID = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const SEQUENCE_HEX = "0x000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

describe("Walrus blob IDs on chain", () => {
  it("a blob ID becomes the bytes32 the vault stores, byte for byte", () => {
    assert.equal(bytes32FromBlobId(SEQUENCE_ID), SEQUENCE_HEX);
  });

  it("the bytes32 from a Paid event turns back into the same blob ID", () => {
    assert.equal(blobIdFromBytes32(SEQUENCE_HEX), SEQUENCE_ID);
  });

  it("round trips IDs that use the URL-safe characters - and _", () => {
    const id = "-_-_" + "A".repeat(38) + "w"; // 43 chars, 32 bytes
    assert.equal(blobIdFromBytes32(bytes32FromBlobId(id)), id);
  });

  it("refuses strings that are not a 32-byte URL-safe base64 ID", () => {
    for (const bad of ["", "abc", SEQUENCE_ID + "A", SEQUENCE_ID.slice(1), SEQUENCE_ID.replace("A", "+"), SEQUENCE_ID + "="]) {
      assert.throws(() => bytes32FromBlobId(bad), /blob ID/, `accepted ${JSON.stringify(bad)}`);
    }
  });

  it("refuses a zero record, which would mean the payment points at nothing", () => {
    assert.throws(() => blobIdFromBytes32(`0x${"0".repeat(64)}`), /no record/);
  });

  it("refuses hex that is not 32 bytes", () => {
    assert.throws(() => blobIdFromBytes32("0x1234"), /32 bytes/);
  });
});
