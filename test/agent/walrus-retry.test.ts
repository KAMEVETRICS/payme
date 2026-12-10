import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { isTransient, retryTransient, withChargeMarked } from "../../src/walrus-retry.ts";

// How Morse reports a network failure: its own error, with the real one underneath.
const wrapped = (message: string, cause: unknown) => Object.assign(new Error(message), { cause });
const dnsMiss = () => wrapped("Seal call failed: fetch failed", wrapped("fetch failed", Object.assign(new Error("getaddrinfo ENOTFOUND seal-key-server-testnet-1.mystenlabs.com"), { code: "ENOTFOUND" })));
const noSleep = async () => {};

describe("isTransient: which Walrus, Seal and Sui failures are worth another try", () => {
  it("network failures, however deeply wrapped", () => {
    assert.equal(isTransient(dnsMiss()), true);
    assert.equal(isTransient(wrapped("Walrus call failed: fetch failed", new Error("fetch failed"))), true);
    assert.equal(isTransient(new Error("Service Unavailable")), true); // a Sui node behind its load balancer
    assert.equal(isTransient(wrapped("Seal call failed: Internal server error, caller should retry", new Error("Internal server error, caller should retry"))), true);
    assert.equal(isTransient(Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" })), true);
  });

  it("not a contract rejecting the entry, an empty wallet, a timeout or a bad argument", () => {
    assert.equal(isTransient(new Error("Contract aborted: entry::EBlobNotDeletable (code 8)")), false);
    assert.equal(isTransient(wrapped("Walrus call failed: Insufficient WAL balance", new Error("InsufficientCoinBalance"))), false);
    assert.equal(isTransient(new Error("Walrus did not answer within 60 s")), false);
    assert.equal(isTransient("fetch failed"), false); // only errors count
    assert.equal(isTransient(null), false);
  });
});

describe("retryTransient", () => {
  it("tries again after a network failure and returns the later success", async () => {
    let attempts = 0;
    const result = await retryTransient(async () => {
      attempts++;
      if (attempts < 3) throw dnsMiss();
      return "stored";
    }, [1, 1], noSleep);
    assert.equal(result, "stored");
    assert.equal(attempts, 3);
  });

  it("waits the given delays between attempts", async () => {
    const waited: number[] = [];
    let attempts = 0;
    await retryTransient(async () => {
      if (++attempts < 3) throw dnsMiss();
    }, [2_000, 5_000], async (ms) => void waited.push(ms));
    assert.deepEqual(waited, [2_000, 5_000]);
  });

  it("does not repeat a failure that would fail the same way again", async () => {
    let attempts = 0;
    await assert.rejects(
      retryTransient(async () => {
        attempts++;
        throw new Error("Contract aborted: entry::EBlobNotDeletable (code 8)");
      }, [1, 1], noSleep),
      /EBlobNotDeletable/,
    );
    assert.equal(attempts, 1);
  });

  it("gives up after the last delay and reports the last failure", async () => {
    let attempts = 0;
    await assert.rejects(
      retryTransient(async () => {
        attempts++;
        throw dnsMiss();
      }, [1, 1], noSleep),
      /Seal call failed: fetch failed/,
    );
    assert.equal(attempts, 3);
  });
});

describe("withChargeMarked: a write is never repeated once Walrus may have charged for it", () => {
  // Morse reports "uploading" just before it registers the blob, which is when Walrus charges.
  it("a network failure after the upload started is not tried again", async () => {
    let tries = 0;
    const write = () =>
      withChargeMarked(async (onProgress) => {
        tries++;
        onProgress({ phase: "uploading" });
        throw wrapped("Walrus call failed: fetch failed", new Error("fetch failed"));
      });
    await assert.rejects(retryTransient(write, [1, 1], noSleep), /fetch failed/);
    assert.equal(tries, 1);
  });

  it("a network failure before it (the Seal key servers, say) is still tried again", async () => {
    let tries = 0;
    const write = () =>
      withChargeMarked(async () => {
        if (++tries < 2) throw dnsMiss();
        return "stored";
      });
    assert.equal(await retryTransient(write, [1, 1], noSleep), "stored");
    assert.equal(tries, 2);
  });
});
