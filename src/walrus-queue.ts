// Walrus writes spend gas from one Sui key and use its publisher cap. Two transactions that use
// the same coin or cap at once can fail, or leave the objects locked until the Sui epoch ends
// (about a day), which would stop every payment. So writes run one at a time: within a process
// through this queue, and across processes (the web server and the scheduler share the key)
// through a lock file that its holder keeps refreshing.
//
// Each write has a deadline counted from when it was queued, so a caller (an owner waiting on
// an approval) hears back in time even behind other writes. A write whose deadline passes
// before it starts never runs. One that runs past it is abandoned, not cancelled: its caller
// gets WalrusTimeout, and the next write waits until it has really finished (or HARD_CAP_MS).
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class WalrusTimeout extends Error {
  constructor(ms: number) {
    super(`Walrus didn't finish within ${Math.round(ms / 1000)} s`);
    this.name = "WalrusTimeout";
  }
}

export type QueueOptions = {
  lockPath: string;
  /** A lock not refreshed for this long belongs to a process that stopped. */
  staleMs: number;
  heartbeatMs: number;
  pollMs: number;
  /** An abandoned write that still hasn't finished after this long is assumed dead. */
  hardCapMs: number;
};

const DEFAULTS: QueueOptions = {
  lockPath: "data/walrus-writer.lock",
  staleMs: 45_000,
  heartbeatMs: 10_000,
  pollMs: 250,
  hardCapMs: 10 * 60_000,
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const code = (err: unknown) => (err as NodeJS.ErrnoException).code;

type Lock = { release: () => void };

function holds(path: string, token: string): boolean {
  try {
    return readFileSync(path, "utf8") === token;
  } catch (err) {
    if (code(err) === "ENOENT") return false;
    throw err;
  }
}

function tryLock(o: QueueOptions): Lock | null {
  const token = `${process.pid} ${randomUUID()}`;
  try {
    writeFileSync(o.lockPath, token, { flag: "wx" });
  } catch (err) {
    if (code(err) !== "EEXIST") throw err;
    try {
      if (Date.now() - statSync(o.lockPath).mtimeMs > o.staleMs) {
        console.warn(`Taking over the Walrus writer lock: ${o.lockPath} hasn't been refreshed for ${o.staleMs / 1000} s`);
        unlinkSync(o.lockPath);
      }
    } catch (gone) {
      if (code(gone) !== "ENOENT") throw gone; // released meanwhile: try again
    }
    return null;
  }
  // Runs on a timer, where a throw would take the whole server down: log and carry on.
  const heartbeat = setInterval(() => {
    try {
      if (!holds(o.lockPath, token)) {
        console.warn(`The Walrus writer lock ${o.lockPath} was taken over while this process held it`);
        clearInterval(heartbeat);
        return;
      }
      const now = new Date();
      utimesSync(o.lockPath, now, now);
    } catch (err) {
      console.warn(`Couldn't refresh the Walrus writer lock ${o.lockPath}:`, err);
    }
  }, o.heartbeatMs);
  heartbeat.unref();
  return {
    release() {
      clearInterval(heartbeat);
      if (holds(o.lockPath, token)) unlinkSync(o.lockPath);
    },
  };
}

/** Wait for the lock until the deadline; null if it passes first. */
async function acquire(o: QueueOptions, deadline: number): Promise<Lock | null> {
  mkdirSync(dirname(o.lockPath), { recursive: true });
  while (Date.now() < deadline) {
    const lock = tryLock(o);
    if (lock) return lock;
    await sleep(Math.min(o.pollMs, deadline - Date.now()));
  }
  return null;
}

export function createQueue(options: Partial<QueueOptions> = {}) {
  const o = { ...DEFAULTS, ...options };
  let tail: Promise<void> = Promise.resolve();

  return function queued<T>(task: () => Promise<T>, timeoutMs = 60_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    const turn = tail;
    let finish!: () => void;
    tail = new Promise<void>((resolve) => (finish = resolve));

    const work = (async () => {
      await turn;
      let lock: Lock | null;
      try {
        lock = await acquire(o, deadline);
      } catch (err) {
        finish();
        throw err;
      }
      if (!lock) {
        finish();
        throw new WalrusTimeout(timeoutMs);
      }
      const held = lock;
      const running = (async () => task())();
      // Keep the lock and this process's turn until the write has really finished, even if
      // its caller has stopped waiting for it.
      let cap: NodeJS.Timeout | undefined;
      const capped = new Promise<void>((resolve) => {
        cap = setTimeout(() => {
          console.warn(`A Walrus write still hadn't finished after ${o.hardCapMs / 1000} s; letting the next one start`);
          resolve();
        }, o.hardCapMs);
        cap.unref();
      });
      void Promise.race([running.then(() => undefined, () => undefined), capped]).then(() => {
        clearTimeout(cap);
        try {
          held.release();
        } catch (err) {
          console.error(`Couldn't release the Walrus writer lock ${o.lockPath}:`, err);
        }
        finish();
      });
      return running;
    })();

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new WalrusTimeout(timeoutMs)), timeoutMs);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  };
}

/** The queue every Walrus write in this process goes through. */
export const queued = createQueue();
