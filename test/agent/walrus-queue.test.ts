import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, utimesSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createQueue, WalrusTimeout } from "../../src/walrus-queue.ts";

const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/** A queue with its own lock file, which looks for a free lock often. */
function testQueue() {
  const lockPath = join(mkdtempSync(join(tmpdir(), "walrus-queue-")), "writer.lock");
  return { lockPath, queued: createQueue({ lockPath, pollMs: 5, heartbeatMs: 20, staleMs: 5_000, hardCapMs: 5_000 }) };
}

/** An upload that goes on until the test calls finish(), so no test depends on how fast the machine is. */
function openUpload<T>(value: T) {
  let finish!: () => void;
  const done = new Promise<T>((resolve) => (finish = () => resolve(value)));
  return { upload: () => done, finish };
}
/** Time for an upload to start, even on a busy machine, before its caller stops waiting. */
const START_MS = 500;
const PLENTY_MS = 10_000;

describe("Walrus uploads run one at a time", () => {
  it("a second upload starts only after the first one finishes", async () => {
    const { queued } = testQueue();
    const events: string[] = [];
    const first = queued(async () => {
      events.push("first start");
      await later(30, null);
      events.push("first end");
      return 1;
    });
    const second = queued(async () => {
      events.push("second start");
      return 2;
    });
    assert.deepEqual(await Promise.all([first, second]), [1, 2]);
    assert.deepEqual(events, ["first start", "first end", "second start"]);
  });

  it("an upload that takes too long fails with WalrusTimeout, and the next one waits until it has really finished", async () => {
    const { queued } = testQueue();
    const events: string[] = [];
    const { upload, finish } = openUpload("too late");
    const slow = queued(async () => { events.push("slow start"); await upload(); events.push("slow end"); }, START_MS);
    const next = queued(async () => (events.push("next start"), "next ran"), PLENTY_MS);
    await assert.rejects(slow, WalrusTimeout);
    events.push("caller told");
    await later(50, null); // a queue that moved on too early would start the next one here
    finish();
    assert.equal(await next, "next ran");
    assert.deepEqual(events, ["slow start", "caller told", "slow end", "next start"], "two writes must never overlap");
  });

  it("a failed upload passes its error through and doesn't block the queue", async () => {
    const { queued } = testQueue();
    await assert.rejects(queued(async () => { throw new Error("out of WAL"); }), /out of WAL/);
    assert.equal(await queued(async () => "ok"), "ok");
  });

  it("the time limit counts from when an upload is queued; one that runs out while waiting never starts", async () => {
    const { queued } = testQueue();
    let started = false;
    const { upload, finish } = openUpload("first");
    const first = queued(upload, PLENTY_MS);
    const waiting = queued(async () => { started = true; return "late"; }, 40);
    await assert.rejects(waiting, WalrusTimeout, "the caller hears back at its own deadline, while the upload ahead of it goes on");
    finish();
    assert.equal(await first, "first");
    await queued(async () => null, PLENTY_MS); // the queue has gone past the one that ran out
    assert.equal(started, false);
  });
});

describe("Walrus uploads from different processes don't overlap", () => {
  it("holds the lock file while uploading and removes it afterwards", async () => {
    const { queued, lockPath } = testQueue();
    let held = false;
    await queued(async () => { held = existsSync(lockPath); });
    assert.equal(held, true);
    assert.equal(existsSync(lockPath), false);
  });

  it("waits while another process holds the lock", async () => {
    const { queued, lockPath } = testQueue();
    writeFileSync(lockPath, "other process");
    let startedAt = 0;
    const upload = queued(async () => { startedAt = Date.now(); }, 2_000);
    await later(60, null);
    assert.equal(startedAt, 0, "must not start while the lock is held");
    const freedAt = Date.now();
    unlinkSync(lockPath);
    await upload;
    assert.ok(startedAt >= freedAt);
  });

  it("gives up at its deadline if the lock stays held", async () => {
    const { queued, lockPath } = testQueue();
    writeFileSync(lockPath, "other process");
    const keepFresh = setInterval(() => utimesSync(lockPath, new Date(), new Date()), 20);
    try {
      let started = false;
      await assert.rejects(queued(async () => { started = true; }, 80), WalrusTimeout);
      assert.equal(started, false);
    } finally {
      clearInterval(keepFresh);
    }
  });

  it("takes over a lock left by a process that stopped (no longer refreshed)", async () => {
    const { queued, lockPath } = testQueue();
    writeFileSync(lockPath, "crashed process");
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockPath, old, old);
    assert.equal(await queued(async () => "ran", 1_000), "ran");
  });

  it("an abandoned upload keeps the lock until it has finished", async () => {
    const { queued, lockPath } = testQueue();
    const { upload, finish } = openUpload("done");
    await assert.rejects(queued(upload, START_MS), WalrusTimeout);
    await later(50, null); // a lock let go when the caller stopped waiting would be gone by now
    assert.equal(existsSync(lockPath), true, "still uploading: the other process must keep waiting");
    finish();
    await later(1, null);
    assert.equal(existsSync(lockPath), false);
  });

  it("keeps refreshing the lock during a long upload, so other processes don't think it stopped", async () => {
    const { queued, lockPath } = testQueue();
    const other = createQueue({ lockPath, pollMs: 5, heartbeatMs: 20, staleMs: 1_000, hardCapMs: 5_000 });
    const events: string[] = [];
    const long = queued(async () => { await later(1_600, null); events.push("long end"); }, PLENTY_MS);
    await later(20, null);
    const second = other(async () => { events.push("other start"); }, PLENTY_MS);
    await Promise.all([long, second]);
    assert.deepEqual(events, ["long end", "other start"]);
  });
});
