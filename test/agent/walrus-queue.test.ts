import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, utimesSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createQueue, WalrusTimeout } from "../../src/walrus-queue.ts";

const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/** A queue with its own lock file and short timings. */
function testQueue() {
  const lockPath = join(mkdtempSync(join(tmpdir(), "walrus-queue-")), "writer.lock");
  return { lockPath, queued: createQueue({ lockPath, pollMs: 5, heartbeatMs: 20, staleMs: 200, hardCapMs: 5_000 }) };
}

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
    const slow = queued(async () => (await later(150, null), events.push("slow end"), "too late"), 20);
    const next = queued(async () => (events.push("next start"), "next ran"), 1_000);
    await assert.rejects(slow, WalrusTimeout);
    assert.equal(await next, "next ran");
    assert.deepEqual(events, ["slow end", "next start"], "two writes must never overlap");
  });

  it("a failed upload passes its error through and doesn't block the queue", async () => {
    const { queued } = testQueue();
    await assert.rejects(queued(async () => { throw new Error("out of WAL"); }), /out of WAL/);
    assert.equal(await queued(async () => "ok"), "ok");
  });

  it("the time limit counts from when an upload is queued; one that runs out while waiting never starts", async () => {
    const { queued } = testQueue();
    let started = false;
    const first = queued(() => later(150, "first"), 1_000);
    const waiting = queued(async () => { started = true; return "late"; }, 40);
    const t0 = Date.now();
    await assert.rejects(waiting, WalrusTimeout);
    assert.ok(Date.now() - t0 < 120, "the caller hears back at its own deadline, not after the upload ahead of it");
    assert.equal(await first, "first");
    await later(20, null);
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
    const slow = queued(() => later(150, "done"), 20);
    await assert.rejects(slow, WalrusTimeout);
    assert.equal(existsSync(lockPath), true, "still uploading: the other process must keep waiting");
    await later(250, null);
    assert.equal(existsSync(lockPath), false);
  });

  it("keeps refreshing the lock during a long upload, so other processes don't think it stopped", async () => {
    const { queued, lockPath } = testQueue();
    const other = createQueue({ lockPath, pollMs: 5, heartbeatMs: 20, staleMs: 200, hardCapMs: 5_000 });
    const events: string[] = [];
    const long = queued(async () => { await later(500, null); events.push("long end"); }, 2_000);
    await later(20, null);
    const second = other(async () => { events.push("other start"); }, 2_000);
    await Promise.all([long, second]);
    assert.deepEqual(events, ["long end", "other start"]);
  });
});
