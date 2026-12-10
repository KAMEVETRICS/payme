import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createKeyedWrites } from "../../src/walrus-once.ts";
import { createQueue, WalrusTimeout } from "../../src/walrus-queue.ts";

const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "walrus-once-"));
  const queued = createQueue({ lockPath: join(dir, "writer.lock"), pollMs: 5, heartbeatMs: 20, staleMs: 200, hardCapMs: 5_000 });
  const once = createKeyedWrites(join(dir, "written"));
  let writes = 0;
  const write = (blobId: string, ms = 0) => async () => {
    writes++;
    await later(ms, null);
    return { blobId };
  };
  return { queued, once, write, writes: () => writes };
}

describe("a record that outlasts its caller is bought once", () => {
  it("the next write under the same key gets the record that finished after its caller gave up", async () => {
    const { queued, once, write, writes } = setup();
    await assert.rejects(queued(() => once("payment:r-1:k", write("first", 100)), 20), WalrusTimeout);
    assert.deepEqual(await queued(() => once("payment:r-1:k", write("second")), 1_000), { blobId: "first" });
    assert.equal(writes(), 1, "the second attempt must not pay for another record");
  });

  it("another key is written", async () => {
    const { queued, once, write, writes } = setup();
    await queued(() => once("payment:r-1:k", write("first")));
    assert.deepEqual(await queued(() => once("payment:r-2:k", write("second"))), { blobId: "second" });
    assert.equal(writes(), 2);
  });

  it("a write that failed is tried again", async () => {
    const { queued, once, write, writes } = setup();
    await assert.rejects(queued(() => once("payment:r-1:k", async () => { throw new Error("out of WAL"); })), /out of WAL/);
    assert.deepEqual(await queued(() => once("payment:r-1:k", write("second"))), { blobId: "second" });
    assert.equal(writes(), 1);
  });
});
