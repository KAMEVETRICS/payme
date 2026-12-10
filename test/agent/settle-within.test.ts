import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { settleWithin } from "../../src/web/settle-within.ts";

const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

describe("settleWithin: answer a request in time even if the work isn't finished", () => {
  it("returns the result of work that finishes in time", async () => {
    assert.deepEqual(await settleWithin(later(5, "paid"), 200), { done: true, value: "paid" });
  });

  it("says it isn't done yet when the work takes longer, without stopping it", async () => {
    let finished = false;
    const work = later(80, null).then(() => { finished = true; });
    assert.deepEqual(await settleWithin(work, 20), { done: false });
    await work;
    assert.equal(finished, true);
  });

  it("passes on an error that happens in time", async () => {
    await assert.rejects(settleWithin(Promise.reject(new Error("model unavailable")), 200), /model unavailable/);
  });
});
