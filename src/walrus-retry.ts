// Retry a Walrus, Seal or Sui call that failed at the network level: a DNS miss, a dropped
// connection, a Sui node answering 503, a Seal key server asking the caller to retry. These
// come in short bursts and fail within a second. Anything else (a contract rejecting the
// entry, an empty wallet, a timeout) fails on the first try. So does a write that failed after
// Walrus may have charged for it (see withChargeMarked): trying again would pay again.
const TRANSIENT = /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|UND_ERR_|socket hang up|Service Unavailable|caller should retry/i;

/** A Walrus write that failed after it started uploading, when Walrus charges for storage. */
export class ChargedWriteFailed extends Error {
  constructor(cause: unknown) {
    super(`${cause instanceof Error ? cause.message : String(cause)} (after Walrus may have charged for storage, so not tried again now)`, { cause });
    this.name = "ChargedWriteFailed";
  }
}

/**
 * Run one Morse write, passing it an onProgress. Morse reports "uploading" just before it
 * registers the blob, the step that buys storage in WAL and SUI; the upload and certify steps
 * after it can still fail, and the storage stays bought. A failure from then on is marked
 * ChargedWriteFailed, which is never retried.
 */
export async function withChargeMarked<T>(write: (onProgress: (p: { phase: string }) => void) => Promise<T>): Promise<T> {
  let charged = false;
  try {
    return await write((p) => {
      if (p.phase === "uploading") charged = true;
    });
  } catch (err) {
    throw charged ? new ChargedWriteFailed(err) : err;
  }
}

/** True if the error, or anything it wraps, is a network failure worth another try. */
export function isTransient(err: unknown): boolean {
  for (let e = err, depth = 0; e instanceof Error && depth < 8; e = e.cause, depth++) {
    if (e instanceof ChargedWriteFailed) return false;
    const code = (e as { code?: unknown }).code;
    if (TRANSIENT.test(e.message) || (typeof code === "string" && TRANSIENT.test(code))) return true;
  }
  return false;
}

/** Run `task`, trying again after each delay while it keeps failing transiently. */
export async function retryTransient<T>(
  task: () => Promise<T>,
  delaysMs: readonly number[] = [2_000, 5_000],
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await task();
    } catch (err) {
      if (attempt >= delaysMs.length || !isTransient(err)) throw err;
      await sleep(delaysMs[attempt]);
    }
  }
}
