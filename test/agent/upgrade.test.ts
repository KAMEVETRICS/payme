import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { decodeFunctionData, getAddress, parseAbi, type Address } from "viem";
import { EURC, USDC } from "../../src/arc.ts";
import type { Business } from "../../src/web/store.ts";
import { moveVaultStep, withdrawCalls, type MoveDeps } from "../../src/web/vault-move.ts";

const owner: Address = getAddress("0x00000000000000000000000000000000000000aa");
const v2 = parseAbi(["function withdraw(address to, uint256 amount)"]);
const v3 = parseAbi(["function withdraw(address token, address to, uint256 amount)"]);

describe("withdrawCalls: what the owner signs to empty an old vault", () => {
  it("v2 vault with USDC: one withdraw(to, amount)", () => {
    const calls = withdrawCalls(2, owner, { USDC: 5n, EURC: 0n });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].token, USDC);
    assert.equal(calls[0].amount, 5n);
    const { functionName, args } = decodeFunctionData({ abi: v2, data: calls[0].callData });
    assert.equal(functionName, "withdraw");
    assert.deepEqual(args, [owner, 5n]);
  });

  it("v3 vault with USDC only: one withdraw(USDC, to, amount)", () => {
    const calls = withdrawCalls(3, owner, { USDC: 5n, EURC: 0n });
    assert.equal(calls.length, 1);
    const { args } = decodeFunctionData({ abi: v3, data: calls[0].callData });
    assert.deepEqual(args, [USDC, owner, 5n]);
  });

  it("v3 vault with USDC and EURC: one withdraw per token", () => {
    const calls = withdrawCalls(3, owner, { USDC: 5n, EURC: 7n });
    assert.deepEqual(
      calls.map((c) => decodeFunctionData({ abi: v3, data: c.callData }).args),
      [
        [USDC, owner, 5n],
        [EURC, owner, 7n],
      ],
    );
  });

  it("nothing left in the vault: nothing to sign", () => {
    assert.deepEqual(withdrawCalls(2, owner, { USDC: 0n, EURC: 0n }), []);
    assert.deepEqual(withdrawCalls(3, owner, { USDC: 0n, EURC: 0n }), []);
  });

  it("v2 vaults never held EURC, so EURC is ignored there", () => {
    assert.equal(withdrawCalls(2, owner, { USDC: 0n, EURC: 9n }).length, 0);
  });
});

describe("moveVaultStep: a business leaves its old vault only once it is empty", () => {
  const OLD: Address = getAddress("0x00000000000000000000000000000000000000c1");
  const NEW: Address = getAddress("0x00000000000000000000000000000000000000c2");
  const business: Business = {
    business: "Owner Test Imports",
    vault: OLD,
    suppliers: [{ name: "Atlas Packaging", address: getAddress("0x00000000000000000000000000000000000000d1"), ruleId: 1, terms: "Boxes" }],
    ownerId: "u-1",
    ownerEmail: "owner@example.com",
    ownerWalletId: "w-1",
    ownerAddress: owner,
    vaultTx: `0x${"11".repeat(32)}`,
    createdAt: "2026-10-01T00:00:00.000Z",
    vaultVersion: 3,
  };

  function moveDeps(left: { USDC: bigint; EURC: bigint }, challengeId: string | null = "ch") {
    const created: string[] = [];
    const saved: Business[] = [];
    let n = 0;
    const deps: MoveDeps = {
      readOld: async () => ({ cap: 250_000_000n, ...left }),
      challenge: async () => (challengeId ? `${challengeId}-${++n}` : null),
      createVault: async (_owner, cap) => (created.push(cap), { vault: NEW, tx: `0x${"22".repeat(32)}` }),
      save: (b) => void saved.push(b),
    };
    return { deps, created, saved };
  }

  it("with money left, asks the owner to take it back first and changes nothing else", async () => {
    const t = moveDeps({ USDC: 5_000_000n, EURC: 7_000_000n });
    const step = await moveVaultStep(business, t.deps);
    assert.deepEqual(step, {
      step: "withdraw",
      withdrawals: [
        { challengeId: "ch-1", amount: "5", token: "USDC" },
        { challengeId: "ch-2", amount: "7", token: "EURC" },
      ],
    });
    assert.deepEqual(t.created, [], "no new vault until the old one is empty");
    assert.deepEqual(t.saved, [], "the business stays on its old vault, so it can start again");
  });

  it("once the old vault is empty, creates the new vault with the old cap and moves the business", async () => {
    const t = moveDeps({ USDC: 0n, EURC: 0n });
    assert.deepEqual(await moveVaultStep(business, t.deps), { step: "moved", vault: NEW });
    assert.deepEqual(t.created, ["250"]);
    const [saved] = t.saved;
    assert.equal(saved.vault, NEW);
    assert.equal(saved.vaultVersion, 4);
    assert.deepEqual(saved.suppliers, []);
    assert.equal(saved.previousVaults?.at(-1)?.vault, OLD);
    assert.equal(saved.previousVaults?.at(-1)?.suppliers[0].name, "Atlas Packaging");
  });

  it("stops with an error if Circle returns no confirmation for a withdrawal", async () => {
    const t = moveDeps({ USDC: 5_000_000n, EURC: 0n }, null);
    await assert.rejects(moveVaultStep(business, t.deps), /try again/);
    assert.deepEqual(t.saved, []);
  });
});
