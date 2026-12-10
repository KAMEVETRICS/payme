// A Walrus write whose caller stopped waiting still finishes, and is paid for (see
// walrus-queue.ts). Writing under a key keeps what it stored, so the next attempt at the same
// thing (the scheduler retries an unpaid invoice every minute) gets that record instead of
// buying another. Call it inside the Walrus queue: the check and the write then happen while
// this process holds the writer lock, so a write still running elsewhere finishes first.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export function createKeyedWrites(dir = "data/walrus-written") {
  return async function once<T>(key: string, write: () => Promise<T>): Promise<T> {
    const file = `${dir}/${createHash("sha256").update(key).digest("hex")}.json`;
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as T;
    const result = await write();
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(result));
    renameSync(`${file}.tmp`, file);
    return result;
  };
}

/** Writes in this deployment's data directory. */
export const writeOnce = createKeyedWrites();
