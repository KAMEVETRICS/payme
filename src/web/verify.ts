// Verify a Payme payment from its Arc transaction alone: read the vault's Paid event, take the
// Walrus record ID it carries, fetch that record from Walrus and check it describes the same
// payment. Only vaults Payme created count; anything else could emit a look-alike event. And
// only payments Payme's agent sent: a vault's owner can make any address its agent, which
// could then pay with a record it wrote itself.
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { decodeEventLog, getAddress, TransactionReceiptNotFoundError, type Address, type Hex } from "viem";
import { publicClient } from "../arc.ts";
import { PAID_BEFORE_V4, PAID_EVENT } from "../agent/vault.ts";
import { publicReason, withoutNames } from "../agent/records.ts";
import { blobIdFromBytes32, blobUrl, bytes32FromBlobId, type WalrusNetwork } from "../walrus-ids.ts";
import { fetchBlob } from "../walrus-read.ts";
import { listBusinesses } from "./store.ts";

const PAID_V4 = [PAID_EVENT] as const;
const PAID_OLDER = [[PAID_BEFORE_V4[3]], [PAID_BEFORE_V4[2]]] as const;

/** The hash typed into /verify's form. A repeated key (?tx=a&tx=b) arrives as an array: take the first. */
export function pastedTx(tx: string | string[] | undefined): string {
  return (Array.isArray(tx) ? (tx[0] ?? "") : (tx ?? "")).trim();
}

/** What the chain says happened. */
export type PaidFacts = {
  vault: Address;
  ruleId: number;
  invoiceId: Hex;
  payee: Address;
  token: Address;
  amount: bigint;
  periodIndex: bigint;
  record: Hex;
};

type Log = { address: Address; topics: [Hex, ...Hex[]] | []; data: Hex };
export type Classified = { kind: "not-found" | "not-payme" | "not-agent" | "before-records" } | { kind: "payment"; chain: PaidFacts };

/** Who sent the transaction, and the addresses Payme's agent pays from. */
export type SentBy = { from: Address; agents: Set<string> };

const decodes = (abi: (typeof PAID_OLDER)[number] | typeof PAID_V4, log: Log) => {
  try {
    return decodeEventLog({ abi, data: log.data, topics: log.topics, strict: true });
  } catch {
    return null;
  }
};

/** Find the Paid event in a transaction's logs and say what kind of payment it is. */
export function classifyPaidLogs(logs: readonly Log[], trustedVaults: Set<string>, sentBy: SentBy): Classified {
  let fallback: Classified = { kind: "not-found" };
  for (const log of logs) {
    const trusted = trustedVaults.has(log.address.toLowerCase());
    const v4 = decodes(PAID_V4, log);
    if (v4) {
      if (!trusted) {
        fallback = { kind: "not-payme" };
        continue;
      }
      if (!sentBy.agents.has(sentBy.from.toLowerCase())) return { kind: "not-agent" };
      const a = v4.args as { ruleId: bigint; invoiceId: Hex; payee: Address; token: Address; amount: bigint; periodIndex: bigint; record: Hex };
      return {
        kind: "payment",
        chain: { vault: getAddress(log.address), ruleId: Number(a.ruleId), invoiceId: a.invoiceId, payee: a.payee, token: a.token, amount: a.amount, periodIndex: a.periodIndex, record: a.record },
      };
    }
    if (PAID_OLDER.some((abi) => decodes(abi, log))) fallback = trusted ? { kind: "before-records" } : fallback.kind === "not-found" ? { kind: "not-payme" } : fallback;
  }
  return fallback;
}

export type Matches = { vault: boolean; payee: boolean; token: boolean; amount: boolean; invoiceId: boolean };

/** Does the record on Walrus describe the payment on chain? Field by field. */
export function compareRecord(chain: PaidFacts, record: unknown): Matches {
  const r = (record && typeof record === "object" ? record : {}) as Record<string, unknown>;
  const sameAddress = (value: unknown, expected: string) => typeof value === "string" && value.toLowerCase() === expected.toLowerCase();
  return {
    vault: sameAddress(r.vault, chain.vault),
    payee: sameAddress(r.payee, chain.payee),
    token: sameAddress(r.token, chain.token),
    amount: typeof r.amount === "string" && r.amount === chain.amount.toString(),
    invoiceId: sameAddress(r.invoiceId, chain.invoiceId),
  };
}

type DeployedVault = { address: string; agent?: string };

/** The vaults a deployment record vouches for: its current ones and those earlier deployments created. */
export function deployedVaults(record: { vaults?: DeployedVault[]; previousVaults?: DeployedVault[] }): DeployedVault[] {
  return [...(record.vaults ?? []), ...(record.previousVaults ?? [])];
}

function deploymentVaults(): DeployedVault[] {
  const record = "deployments/arc-testnet.json";
  return existsSync(record) ? deployedVaults(JSON.parse(readFileSync(record, "utf8"))) : [];
}

/** Every vault Payme created: each business's current and earlier vaults, and the deployments' own. */
export function trustedVaults(): Set<string> {
  const vaults: string[] = listBusinesses().flatMap((b) => [b.vault, ...(b.previousVaults ?? []).map((p) => p.vault)]);
  vaults.push(...deploymentVaults().map((v) => v.address));
  return new Set(vaults.map((v) => v.toLowerCase()));
}

/** The addresses Payme's agent has paid from: this deployment's agent, and those its own test vaults were given. */
export function trustedAgents(): Set<string> {
  const agents = [process.env.CIRCLE_AGENT_ADDRESS ?? "", ...deploymentVaults().map((v) => v.agent ?? "")];
  return new Set(agents.filter(Boolean).map((a) => a.toLowerCase()));
}

type Json = Record<string, unknown>;

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetchBlob(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return null;
    const value: unknown = await response.json();
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null; // Walrus unreachable, the blob isn't on that network or expired, or it isn't JSON
  }
}

/**
 * A public record, from whichever Walrus network holds it: records moved from testnet to
 * mainnet on December 12, 2026, and older ones stay on testnet. The ID on chain is made from
 * the record's content, so it can't name one record on testnet and another on mainnet. If both
 * have it, mainnet's copy is the one used: it's stored for longer. Once testnet has answered,
 * mainnet gets `patienceMs` more to do so.
 */
export async function fetchRecord(
  blobId: string,
  read: (url: string) => Promise<Json | null> = fetchJson,
  patienceMs = 2_000,
): Promise<{ doc: Json; network: WalrusNetwork } | null> {
  const lookup = async (network: WalrusNetwork) => {
    const doc = await read(blobUrl(blobId, network));
    return doc && { doc, network };
  };
  const mainnet = lookup("mainnet");
  const testnet = lookup("testnet");
  const enough = testnet.then((found) => (found ? delay(patienceMs, null) : mainnet));
  return (await Promise.race([mainnet, enough])) ?? testnet;
}

export type Verification =
  | { kind: "not-found" | "not-payme" | "not-agent" | "before-records"; txHash: Hex }
  | {
      kind: "payment";
      txHash: Hex;
      chain: PaidFacts;
      blobId: string;
      record: Json | null; // null: the record couldn't be fetched
      recordNetwork: WalrusNetwork | null; // where it was found
      matches: Matches | null;
      decision: Json | null; // the decision record the payment record points to
      decisionUrl: string | null; // null when it couldn't be fetched
    };

export async function verifyPayment(txHash: Hex): Promise<Verification> {
  let logs: readonly Log[];
  let from: Address;
  try {
    const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
    logs = receipt.status === "success" ? (receipt.logs as unknown as Log[]) : [];
    from = receipt.from;
  } catch (err) {
    if (err instanceof TransactionReceiptNotFoundError) return { kind: "not-found", txHash };
    throw err;
  }
  const found = classifyPaidLogs(logs, trustedVaults(), { from, agents: trustedAgents() });
  if (found.kind !== "payment") return { kind: found.kind, txHash };

  const blobId = blobIdFromBytes32(found.chain.record);
  const stored = await fetchRecord(blobId);
  const record = stored?.doc ?? null;
  const decisionId = typeof record?.decisionRecord === "string" && isBlobId(record.decisionRecord) ? record.decisionRecord : null;
  const decision = decisionId ? await fetchRecord(decisionId) : null;
  return {
    kind: "payment",
    txHash,
    chain: found.chain,
    blobId,
    record,
    recordNetwork: stored?.network ?? null,
    matches: record ? compareRecord(found.chain, record) : null,
    decision: decision?.doc ?? null,
    decisionUrl: decisionId && decision ? blobUrl(decisionId, decision.network) : null,
  };
}

function isBlobId(value: string): boolean {
  try {
    bytes32FromBlobId(value);
    return true;
  } catch {
    return false;
  }
}

export type ShownDecision = { heading: string; reason: string | null; action: string | null; checks: { ok: boolean; detail: string }[] };

/**
 * What /verify shows of a decision record. Records written before December 10, 2026 named the
 * supplier and the invoice number, and published the model's own reason; the page shows
 * neither, so it never repeats who the business buys from.
 */
export function shownDecision(record: unknown): ShownDecision | null {
  if (!record || typeof record !== "object") return null;
  const r = record as Record<string, unknown>;
  const invoice = (r.invoice ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  const names = { supplier: [str(r.supplier), str(invoice.supplierName)], invoiceNumber: str(invoice.invoiceNumber) };
  const total = str(invoice.total);
  const due = str(invoice.dueDate);
  const heading = `Invoice${total ? ` for ${total}${str(invoice.currency) ? ` ${invoice.currency}` : ""}` : ""}${due ? `, due ${due}` : ""}`;
  const decided = (r.decision ?? null) as { action?: unknown; reason?: unknown; holdUntil?: unknown } | null;
  const action = decided && (decided.action === "pay" || decided.action === "hold" || decided.action === "ask") ? decided.action : null;
  const reason = !action
    ? null
    : r.schema === "payme.decision/1"
      ? publicReason({ action, holdUntil: str(decided?.holdUntil) })
      : str(decided?.reason);
  const checks = Array.isArray(r.checks)
    ? (r.checks as { ok?: unknown; detail?: unknown }[]).map((c) => ({ ok: c.ok === true, detail: withoutNames(String(c.detail ?? ""), names) }))
    : [];
  return { heading, reason, action, checks };
}
