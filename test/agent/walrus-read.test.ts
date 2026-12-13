// Walrus's public aggregator answers "not found" for a file stored seconds ago, then repeats
// that cached answer for up to an hour. These tests pin the second look that gets past it.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { fetchBlob } from "../../src/walrus-read.ts";

const URL_ = "https://aggregator.example/v1/blobs/abc";
const STRICT = `${URL_}?strict_consistency_check=true`;

/** Answers each address with a status, and keeps what was asked. */
function aggregator(statuses: Record<string, number>) {
  const asked: { url: string; init?: RequestInit }[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    asked.push({ url, init });
    assert.ok(url in statuses, `unexpected request to ${url}`);
    return new Response(`from ${url}`, { status: statuses[url] });
  };
  return { fetcher, asked };
}

describe("fetchBlob: a file the aggregator still remembers as missing", () => {
  it("is asked for again at an address with its own cache entry", async () => {
    const a = aggregator({ [URL_]: 404, [STRICT]: 200 });
    const response = await fetchBlob(URL_, undefined, a.fetcher);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), `from ${STRICT}`);
  });
  it("a file that is there is asked for once", async () => {
    const a = aggregator({ [URL_]: 200 });
    assert.equal((await fetchBlob(URL_, undefined, a.fetcher)).status, 200);
    assert.equal(a.asked.length, 1);
  });
  it("a file that really isn't there stays not found", async () => {
    const a = aggregator({ [URL_]: 404, [STRICT]: 404 });
    assert.equal((await fetchBlob(URL_, undefined, a.fetcher)).status, 404);
    assert.equal(a.asked.length, 2);
  });
  it("other failures are the caller's to handle, not asked again", async () => {
    const a = aggregator({ [URL_]: 503 });
    assert.equal((await fetchBlob(URL_, undefined, a.fetcher)).status, 503);
    assert.equal(a.asked.length, 1);
  });
  it("both requests keep the caller's time limit", async () => {
    const a = aggregator({ [URL_]: 404, [STRICT]: 200 });
    const signal = AbortSignal.timeout(1_000);
    await fetchBlob(URL_, { signal }, a.fetcher);
    assert.deepEqual(a.asked.map((r) => r.init?.signal === signal), [true, true]);
  });
});
