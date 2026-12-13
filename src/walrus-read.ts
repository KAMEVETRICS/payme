/**
 * Fetch a file from Walrus's public aggregator, looking again if it says "not found". Its
 * cache repeats a "not found" for up to an hour, so a file asked for seconds after it was
 * stored would look missing long after it arrived. The second request asks for Walrus's
 * stricter consistency check, which has a cache entry of its own.
 */
export async function fetchBlob(
  url: string,
  init?: RequestInit,
  fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<Response> {
  const response = await fetcher(url, init);
  return response.status === 404 ? fetcher(`${url}?strict_consistency_check=true`, init) : response;
}
