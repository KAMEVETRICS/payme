import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { modelDecision } from "../../src/agent/decide.ts";

describe("modelDecision: what the model answered, if it can be used", () => {
  it("keeps a hold until a due date or a time", () => {
    assert.equal(modelDecision({ action: "hold", reason: "Not due yet.", holdUntil: "2026-12-12" }, "m").holdUntil, "2026-12-12");
    assert.equal(modelDecision({ action: "hold", reason: "New address.", holdUntil: "2026-12-11T14:09:24Z" }, "m").holdUntil, "2026-12-11T14:09:24Z");
  });

  it("refuses a hold whose date isn't a date, so the coded rules decide instead", () => {
    assert.throws(() => modelDecision({ action: "hold", reason: "Not due yet.", holdUntil: "when it's due" }, "m"), /date/);
  });

  it("refuses a hold without a date, and an answer that isn't pay, hold or ask", () => {
    assert.throws(() => modelDecision({ action: "hold", reason: "Not due yet.", holdUntil: null }, "m"));
    assert.throws(() => modelDecision({ action: "wire it", reason: "x", holdUntil: null }, "m"));
  });

  it("drops a date given with pay or ask", () => {
    const d = modelDecision({ action: "pay", reason: " Due today. ", holdUntil: "2026-12-12" }, "m");
    assert.deepEqual(d, { action: "pay", reason: "Due today.", holdUntil: null, by: "model", model: "m" });
  });
});
