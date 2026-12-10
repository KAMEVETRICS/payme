// A Walrus write whose caller stopped waiting still finishes, and is paid for (see
// walrus-queue.ts). Writing under a key keeps what it stored, so the next attempt at the same
// thing (the scheduler retries an unpaid invoice every minute) gets that record instead of
// buying another. Call it inside the Walrus queue: the check and the write then happen while
// this process holds the writer lock, so a write still running elsewhere finishes first.
//
// A write that fails may still have been paid for: Walrus charges when it registers a blob,
// before the upload and certify steps that can fail. So after a failure the same key waits
// before it is written again, 5 minutes at first and twice as long after each failure in a
// row, up to 6 hours. Without it the scheduler, which retries every minute, could buy
// storage every minute until the key ran dry.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

const FIRST_WAIT_MS = 5 * 60_000;
const LONGEST_WAIT_MS = 6 * 60 * 60_000;

/** A write under this key failed recently; it is not tried again until `until`. */
export class WalrusBackoff extends Error {
  readonly until: Date;
  constructor(until: Date) {
    super(`Storing this record on Walrus failed recently, so Payme will try again after ${until.toISOString()}.`);
    this.name = "WalrusBackoff";
    this.until = until;
  }
}

type Failures = { count: number; retryAt: number };

const saveJson = (file: string, value: unknown) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  renameSync(`${file}.tmp`, file);
};

export function createKeyedWrites(dir = "data/walrus-written", now: () => number = Date.now) {
  return async function once<T>(key: string, write: () => Promise<T>): Promise<T> {
    const file = `${dir}/${createHash("sha256").update(key).digest("hex")}.json`;
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as T;
    const failedFile = `${file}.failed`;
    const failures: Failures | null = existsSync(failedFile) ? JSON.parse(readFileSync(failedFile, "utf8")) : null;
    if (failures && now() < failures.retryAt) throw new WalrusBackoff(new Date(failures.retryAt));

    mkdirSync(dir, { recursive: true });
    let result: T;
    try {
      result = await write();
    } catch (err) {
      const count = (failures?.count ?? 0) + 1;
      saveJson(failedFile, { count, retryAt: now() + Math.min(FIRST_WAIT_MS * 2 ** (count - 1), LONGEST_WAIT_MS) } satisfies Failures);
      throw err;
    }
    saveJson(file, result);
    rmSync(failedFile, { force: true });
    return result;
  };
}

/** Writes in this deployment's data directory. */
export const writeOnce = createKeyedWrites();
