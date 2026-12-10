// Emptying an old vault when a business moves to a new one. Only the owner can withdraw,
// so each call here becomes a Circle challenge the owner confirms.
import { encodeFunctionData, formatUnits, parseAbi, type Address, type Hex } from "viem";
import { EURC, USDC, tokenSymbol } from "../arc.ts";
import type { Receipt } from "../agent/process.ts";
import { receiptIdOf } from "./activity.ts";
import { SCHEDULER, itemState, type Resolution } from "./resolutions.ts";
import { CURRENT_VAULT_VERSION, type Business } from "./store.ts";

/** Vault versions a business can move from. */
export type OldVaultVersion = 2 | 3;

const v2Abi = parseAbi(["function withdraw(address to, uint256 amount)", "function cap() view returns (uint256)"]);
const v3Abi = parseAbi([
  "function withdraw(address token, address to, uint256 amount)",
  "function capOf(address token) view returns (uint256)",
]);

export const oldVaultAbi = { 2: v2Abi, 3: v3Abi } as const;

export type WithdrawCall = { token: Address; amount: bigint; callData: Hex };

/** The withdrawals that send everything left in an old vault back to its owner. v2 vaults held USDC only. */
export function withdrawCalls(version: OldVaultVersion, owner: Address, balances: { USDC: bigint; EURC: bigint }): WithdrawCall[] {
  if (version === 2) {
    if (balances.USDC === 0n) return [];
    return [{ token: USDC, amount: balances.USDC, callData: encodeFunctionData({ abi: v2Abi, functionName: "withdraw", args: [owner, balances.USDC] }) }];
  }
  return ([[USDC, balances.USDC], [EURC, balances.EURC]] as const)
    .filter(([, amount]) => amount > 0n)
    .map(([token, amount]) => ({
      token,
      amount,
      callData: encodeFunctionData({ abi: v3Abi, functionName: "withdraw", args: [token, owner, amount] }),
    }));
}

/**
 * The invoices on a vault still waiting for something: held, waiting for the owner's answer,
 * or approved but not paid yet. Nothing pays from a vault the business has moved away from,
 * so a move leaves these behind, and the owner is told before moving.
 */
export function stillOpen(decisions: Receipt[], answers: Map<string, Resolution[]>): Receipt[] {
  const waiting = new Set(["held", "open", "unpaid"]);
  return decisions.filter((r) => waiting.has(itemState(r, answers.get(receiptIdOf(r))).state));
}

export type MoveDeps = {
  /** The old vault's USDC cap and what it still holds. */
  readOld: (vault: Address, version: OldVaultVersion) => Promise<{ cap: bigint; USDC: bigint; EURC: bigint }>;
  /** A Circle challenge for the owner to confirm one withdrawal (its id), or null if Circle gave none. */
  challenge: (call: WithdrawCall) => Promise<string | null>;
  createVault: (owner: Address, capUsdc: string) => Promise<{ vault: Address; tx: Hex }>;
  save: (business: Business) => void;
  /** The old vault's invoices still waiting for something (see stillOpen). */
  waiting: () => Receipt[];
  /** Whether the old vault has paid this invoice: its invoicePaid, the same in every version. */
  invoicePaid: (vault: Address, invoiceId: Hex) => Promise<boolean>;
  /** The transaction in which the old vault paid an invoice, searching back to `sinceMs`; null if not found. */
  findPaid: (vault: Address, version: OldVaultVersion, invoiceId: Hex, sinceMs: number) => Promise<{ txHash: Hex; ruleId: number } | null>;
  record: (resolution: Resolution) => void;
};

export type MoveStep =
  | { step: "withdraw"; withdrawals: { challengeId: string; amount: string; token: string | null }[] }
  | { step: "moved"; vault: Address };

/**
 * One step of moving a business to a new vault. While the old vault holds anything, the step
 * is to send it back to the owner, one challenge per token, and nothing else changes: a
 * closed Circle window or a failed request leaves the business on its old vault, free to
 * start again, with no money left behind in a vault Payme no longer shows. Once the old vault
 * is empty, its payments are settled (see below), then the new vault is created with the old
 * cap and the business moves to it.
 */
export async function moveVaultStep(business: Business, deps: MoveDeps): Promise<MoveStep> {
  const version = (business.vaultVersion ?? 2) as OldVaultVersion;
  const old = business.vault;
  const { cap, USDC: usdc, EURC: eurc } = await deps.readOld(old, version);

  const calls = withdrawCalls(version, business.ownerAddress, { USDC: usdc, EURC: eurc });
  if (calls.length) {
    const withdrawals = [];
    for (const call of calls) {
      const challengeId = await deps.challenge(call);
      if (!challengeId) throw new Error("Circle didn't return a confirmation for the withdrawal. Please try again.");
      withdrawals.push({ challengeId, amount: formatUnits(call.amount, 6), token: tokenSymbol(call.token) });
    }
    return { step: "withdraw", withdrawals };
  }

  // The old vault is empty, so nothing more can be paid from it, and what it says it paid is
  // final. An invoice still waiting here would be left behind, and the owner told to send it
  // again. But its payment may have gone out without Payme seeing it confirmed (Circle
  // finished after the attempt stopped waiting, or the process stopped), and the new vault has
  // never seen the invoice: sending it again would pay it twice. So each one the old vault
  // paid is recorded as paid; if that payment can't be found, the move stops.
  for (const r of deps.waiting()) {
    if (!r.invoiceId || !(await deps.invoicePaid(old, r.invoiceId))) continue;
    const found = await deps.findPaid(old, version, r.invoiceId, Date.parse(r.at));
    if (!found) {
      throw new Error(
        `Your old vault already paid ${r.invoice.supplierName} ${r.invoice.invoiceNumber}, but Payme couldn't find that payment to record it. ` +
          "The move has stopped so the invoice doesn't show as unpaid and get paid twice. Please contact support.",
      );
    }
    deps.record({
      kind: "scheduled",
      receiptId: receiptIdOf(r),
      vault: old,
      at: new Date().toISOString(),
      by: SCHEDULER,
      ruleId: found.ruleId,
      payment: { status: "paid", txHash: found.txHash, circleTxId: "" },
    });
  }

  const { vault, tx } = await deps.createVault(business.ownerAddress, formatUnits(cap, 6));
  deps.save({
    ...business,
    previousVaults: [...(business.previousVaults ?? []), { vault: old, suppliers: business.suppliers, movedAt: new Date().toISOString() }],
    vault,
    vaultTx: tx,
    vaultVersion: CURRENT_VAULT_VERSION,
    suppliers: [],
  });
  return { step: "moved", vault };
}
