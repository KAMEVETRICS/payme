import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { getAddress, toEventSelector, type Hex } from "viem";
import { PAID_EVENT, findOldPaidLog, findPaidLog, type OldPaidLogReader, type PaidLogReader } from "../../src/agent/vault.ts";
import { vaultAbi } from "../../src/rules.ts";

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

describe("findOldPaidLog: the same search on a v2 or v3 vault, whose Paid had no record", () => {
  // The events exactly as the v2 and v3 contracts declared them: a different list of fields
  // is a different event, and a search for it finds nothing.
  const declared = {
    2: "Paid(uint256,bytes32,address,uint256,uint256)",
    3: "Paid(uint256,bytes32,address,address,uint256,uint256)",
  };

  for (const version of [2, 3] as const) {
    it(`searches a v${version} vault for its own Paid event and returns the rule it paid under`, async () => {
      const searched: string[] = [];
      const reader: OldPaidLogReader = {
        getBlockNumber: async () => 1_000_000n,
        getLogs: async ({ address, event, args }) => {
          assert.equal(address, vault);
          assert.equal(args.invoiceId, invoiceId);
          searched.push(toEventSelector(event));
          return [{ transactionHash: `0x${"ab".repeat(32)}`, args: { ruleId: 7n } }];
        },
      };
      const found = await findOldPaidLog(reader, vault, version, invoiceId, NOW - HOUR, NOW);
      assert.deepEqual(found, { txHash: `0x${"ab".repeat(32)}`, ruleId: 7 });
      assert.deepEqual(searched, [toEventSelector(declared[version])]);
    });
  }

  it("returns null when the vault never paid the invoice in that time", async () => {
    const reader: OldPaidLogReader = { getBlockNumber: async () => 1_000_000n, getLogs: async () => [] };
    assert.equal(await findOldPaidLog(reader, vault, 3, invoiceId, NOW - HOUR, NOW), null);
  });
});

describe("PAID_EVENT: the one copy of the v4 Paid event that searches and /verify use", () => {
  it("is the event PayerVault declares, so a change to the contract can't leave it behind", () => {
    const declared = (vaultAbi as readonly { type: string; name?: string }[]).find((x) => x.type === "event" && x.name === "Paid");
    assert.ok(declared, "PayerVault declares Paid");
    assert.equal(toEventSelector(PAID_EVENT), toEventSelector(declared as Parameters<typeof toEventSelector>[0]));
  });
});
