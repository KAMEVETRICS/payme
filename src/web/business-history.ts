// Everything a business decided: on its current vault, and on the vaults it moved away from.
import type { Address } from "viem";
import type { Receipt } from "../agent/process.ts";
import { decisionsFor, receiptIdOf } from "./activity.ts";
import { SCHEDULER, resolutionsFor, type Resolution } from "./resolutions.ts";
import type { Business } from "./store.ts";
import { stillOpen } from "./vault-move.ts";

type Readers = {
  decisionsFor: (vault: Address) => Receipt[];
  resolutionsFor: (vault: Address) => Map<string, Resolution[]>;
};

/**
 * Decisions oldest first, and what followed each one. An invoice that was still waiting on a
 * vault when the business moved away from it gets a "left-behind" answer, dated the move:
 * nothing pays from an old vault, so it would otherwise show as held, or waiting, for good.
 */
export function businessHistory(business: Business, read: Readers = { decisionsFor, resolutionsFor }) {
  const decisions: Receipt[] = [];
  const answers = new Map<string, Resolution[]>();
  const add = (vault: Address, movedAt?: string) => {
    const mine = read.decisionsFor(vault);
    const history = read.resolutionsFor(vault);
    decisions.push(...mine);
    for (const [id, events] of history) answers.set(id, events);
    if (!movedAt) return;
    for (const r of stillOpen(mine, history)) {
      const id = receiptIdOf(r);
      answers.set(id, [...(history.get(id) ?? []), { kind: "left-behind", receiptId: id, vault, at: movedAt, by: SCHEDULER }]);
    }
  };
  add(business.vault);
  for (const previous of business.previousVaults ?? []) add(previous.vault, previous.movedAt);
  return { decisions: decisions.sort((a, b) => a.at.localeCompare(b.at)), answers };
}
