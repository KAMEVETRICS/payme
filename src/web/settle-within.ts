// A request through the Cloudflare tunnel is cut off after 100 s, while the server keeps
// working. Routes whose work can run longer answer in time with what they know so far and
// let the work finish (see `after` in the upload route).

/** The work's result if it settles within `ms`, else `{ done: false }`; the work carries on. */
export async function settleWithin<T>(work: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<{ done: false }>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), ms);
  });
  try {
    return await Promise.race([work.then((value) => ({ done: true as const, value })), late]);
  } finally {
    clearTimeout(timer);
  }
}
