import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { WalrusBackoff, createKeyedWrites } from "../../src/walrus-once.ts";
import { createQueue, WalrusTimeout } from "../../src/walrus-queue.ts";

const MINUTE = 60_000;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "walrus-once-"));
  const queued = createQueue({ lockPath: join(dir, "writer.lock"), pollMs: 5, heartbeatMs: 20, staleMs: 200, hardCapMs: 5_000 });
  const clock = { now: Date.parse("2026-12-10T12:00:00Z") };
  const once = createKeyedWrites(join(dir, "written"), () => clock.now);
  let writes = 0;
  const write = (blobId: string) => async () => {
    writes++;
    return { blobId };
  };
  return { queued, once, write, writes: () => writes, clock };
}

describe("a record that outlasts its caller is bought once", () => {
  it("the next write under the same key gets the record that finished after its caller gave up", async () => {
    const { queued, once, write, writes } = setup();
    // The half second is for the write to start on a busy machine. It can't finish before `finish`.
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const slow = async () => {
      const ref = await write("first")();
      await finished;
      return ref;
    };
    await assert.rejects(queued(() => once("payment:r-1:k", slow), 500), WalrusTimeout);
    finish();
    assert.deepEqual(await queued(() => once("payment:r-1:k", write("second")), 4_000), { blobId: "first" });
    assert.equal(writes(), 1, "the second attempt must not pay for another record");
  });

  it("another key is written", async () => {
    const { queued, once, write, writes } = setup();
    await queued(() => once("payment:r-1:k", write("first")));
    assert.deepEqual(await queued(() => once("payment:r-2:k", write("second"))), { blobId: "second" });
    assert.equal(writes(), 2);
  });

  // Walrus charges when it registers a blob, before the upload and certify steps that can still
  // fail. The scheduler retries an unpaid invoice every minute, so without a wait each failure
  // could buy storage again, every minute, until the key runs dry.
  it("a write that failed is tried again only after a wait, since it may have bought storage", async () => {
    const { queued, once, write, writes, clock } = setup();
    await assert.rejects(queued(() => once("payment:r-1:k", async () => { throw new Error("certify failed"); })), /certify failed/);
    clock.now += 1 * MINUTE;
    await assert.rejects(queued(() => once("payment:r-1:k", write("second"))), WalrusBackoff);
    assert.equal(writes(), 0, "nothing is written during the wait");
    clock.now += 4 * MINUTE;
    assert.deepEqual(await queued(() => once("payment:r-1:k", write("second"))), { blobId: "second" });
    assert.equal(writes(), 1);
  });

  it("each failure in a row doubles the wait, up to six hours", async () => {
    const { queued, once, clock } = setup();
    const fail = () => queued(() => once("payment:r-1:k", async () => { throw new Error("certify failed"); }));
    const waits: number[] = [];
    await assert.rejects(fail(), /certify failed/);
    for (let i = 0; i < 9; i++) {
      // Each loop ends on the first real attempt after the wait, which fails again.
      const start = clock.now;
      while (await fail().then(() => false, (e) => e instanceof WalrusBackoff)) clock.now += MINUTE;
      waits.push((clock.now - start) / MINUTE);
    }
    assert.deepEqual(waits, [5, 10, 20, 40, 80, 160, 320, 360, 360]);
  });

  it("the wait belongs to one key: other records are written as usual", async () => {
    const { queued, once, write } = setup();
    await assert.rejects(queued(() => once("payment:r-1:k", async () => { throw new Error("certify failed"); })));
    assert.deepEqual(await queued(() => once("payment:r-2:k", write("other"))), { blobId: "other" });
  });
});
