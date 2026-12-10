// Retry a Walrus, Seal or Sui call that failed at the network level: a DNS miss, a dropped
// connection, a Sui node answering 503, a Seal key server asking the caller to retry. These
// come in short bursts and fail within a second, before anything has been paid for. Anything
// else (a contract rejecting the entry, an empty wallet, a timeout) fails on the first try.
const TRANSIENT = /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|UND_ERR_|socket hang up|Service Unavailable|caller should retry/i;

/** True if the error, or anything it wraps, is a network failure worth another try. */
export function isTransient(err: unknown): boolean {
  for (let e = err, depth = 0; e instanceof Error && depth < 8; e = e.cause, depth++) {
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
