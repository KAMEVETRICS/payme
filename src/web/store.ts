// Business records, one JSON file per owner. A business record is the agent's
// Workspace plus who owns it. Postgres replaces this when there is more than a handful.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import type { Address, Hex } from "viem";
import type { Workspace } from "../agent/workspace.ts";

export type Business = Workspace & {
  ownerId: string; // Circle user id
  // As typed at sign-in. Circle doesn't tell the server which email a sign-in used, so this is
  // a contact hint, not an identity: nothing is keyed on it or trusts it.
  ownerEmail: string;
  ownerWalletId: string;
  ownerAddress: Address;
  vaultTx: Hex;
  createdAt: string;
  inboxKey?: string; // private part of the business's invoice email address
  vaultVersion?: number; // 4 records every payment on Walrus; 3 pays USDC and EURC; absent means v2 (USDC only)
  previousVaults?: { vault: Address; suppliers: Workspace["suppliers"]; movedAt: string }[];
};

/** Vault v4 refuses payments without a Walrus record. Older vaults (v2, v3) must move to a new one before Payer uses them. */
export const CURRENT_VAULT_VERSION = 4;
export const needsNewVault = (b: Business) => (b.vaultVersion ?? 2) < CURRENT_VAULT_VERSION;

const DIR = "data/businesses";
const pathFor = (ownerId: string) => `${DIR}/${ownerId.replace(/[^a-zA-Z0-9-]/g, "")}.json`;

export function getBusiness(ownerId: string): Business | null {
  const path = pathFor(ownerId);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Business) : null;
}

export function listBusinesses(): Business[] {
  if (!existsSync(DIR)) return [];
  return readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(`${DIR}/${f}`, "utf8")) as Business);
}

export function saveBusiness(business: Business) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(pathFor(business.ownerId), JSON.stringify(business, null, 2) + "\n");
}
