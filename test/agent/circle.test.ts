import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { CirclePending, execute, type circleClient } from "../../src/circle.ts";

/** A Circle client that accepts the transaction and then reports `states`, one per poll (the last one repeats). */
function circle(...states: string[]) {
  let polls = 0;
  return {
    createContractExecutionTransaction: async () => ({ data: { id: "circle-1", state: "INITIATED" } }),
    getTransaction: async () => {
      const state = states[Math.min(polls++, states.length - 1)];
      return { data: { transaction: { id: "circle-1", state, ...(state === "COMPLETE" ? { txHash: `0x${"ab".repeat(32)}` } : {}) } } };
    },
  } as unknown as ReturnType<typeof circleClient>;
}
const call = { walletId: "w-1", contract: "0x00000000000000000000000000000000000000a1", callData: "0x" as const, waitMs: 40, pollMs: 5 };

describe("execute: sending a contract call through Circle", () => {
  it("returns the final state once Circle reaches one", async () => {
    const result = await execute(circle("QUEUED", "SENT", "COMPLETE"), { ...call, waitMs: 10_000 });
    assert.deepEqual([result.id, result.state, result.txHash], ["circle-1", "COMPLETE", `0x${"ab".repeat(32)}`]);
  });

  it("a transaction still going after the wait is reported as pending, with its Circle id, not as failed", async () => {
    await assert.rejects(execute(circle("SENT"), call), (err) => err instanceof CirclePending && err.id === "circle-1" && err.state === "SENT");
  });
});
