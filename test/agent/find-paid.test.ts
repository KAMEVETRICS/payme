import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { getAddress, type Hex } from "viem";
import { findPaidLog, type PaidLogReader } from "../../src/agent/vault.ts";

const vault = getAddress("0x00000000000000000000000000000000000000a1");
const invoiceId: Hex = `0x${"cd".repeat(32)}`;
const NOW = Date.parse("2026-12-10T12:00:00Z");
const HOUR = 3_600_000;

/** A chain whose newest block is 1,000,000, with the payment (if any) in block `paidIn`. */
function chain(paidIn: bigint | null) {
  const windows: [bigint, bigint][] = [];
  const reader: PaidLogReader = {
    getBlockNumber: async () => 1_000_000n,
    getLogs: async ({ fromBlock, toBlock }) => {
      windows.push([fromBlock, toBlock]);
      assert.ok(toBlock - fromBlock < 10_000n, "Arc's RPC refuses log searches over 10,000 blocks");
      return paidIn !== null && fromBlock <= paidIn && paidIn <= toBlock ? [{ transactionHash: `0x${"ab".repeat(32)}`, args: { record: `0x${"01".repeat(32)}` } }] : [];
    },
  };
  return { reader, windows };
}

describe("findPaidLog: the transaction that paid an invoice", () => {
  it("searches back from the newest block, a window at a time, and stops at the payment", async () => {
    const { reader, windows } = chain(975_000n);
    const found = await findPaidLog(reader, vault, invoiceId, NOW - 24 * HOUR, NOW);
    assert.deepEqual(found, { txHash: `0x${"ab".repeat(32)}`, record: `0x${"01".repeat(32)}` });
    assert.deepEqual(windows, [
      [990_001n, 1_000_000n],
      [980_001n, 990_000n],
      [970_001n, 980_000n],
    ]);
  });

  it("goes back no further than the payment could be (Arc makes about two blocks a second)", async () => {
    // One hour is at most 9,000 blocks even at 0.4 s a block.
    const { reader, windows } = chain(null);
    assert.equal(await findPaidLog(reader, vault, invoiceId, NOW - HOUR, NOW), null);
    assert.deepEqual(windows, [[991_000n, 1_000_000n]]);
  });
});
