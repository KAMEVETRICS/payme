// Pays an invoice from the vault through the agent's Circle wallet. Every payment path (the
// agent's decision, the scheduler, an owner's approval, a retry) comes through here.
//
// The vault (v4) refuses any payment without a Walrus record, so the order is:
//   1. check the payment against the contract (with a placeholder record): a payment the
//      vault would refuse spends nothing on Walrus;
//   2. store the public payment record on Walrus; if that fails, nothing is paid (throws);
//   3. pay, passing the record's Walrus blob ID, which the vault emits in Paid.
import { BaseError, ContractFunctionRevertedError, encodeFunctionData, type Address, type Hex } from "viem";
import { publicClient, requireEnv } from "../arc.ts";
import { CirclePending, circleClient, circleTransaction, execute, type CircleTxResult } from "../circle.ts";
import { isFinalCircleState, stillConfirming } from "../circle-states.ts";
import { vaultAbi } from "../rules.ts";
import { findPaidLog } from "./vault.ts";
import { blobIdFromBytes32, blobUrl, bytes32FromBlobId, walrusNetwork } from "../walrus-ids.ts";
import { storePublic, type StoredRef } from "../walrus.ts";
import { paymentRecord, type RecordContext } from "./records.ts";

/** A payment's record as the vault's Paid event names it, when no attempt kept the full reference. */
export type RecordOnChain = Pick<StoredRef, "blobId" | "url">;

export type Payment =
  // Vaults before v4 paid without a Walrus record, so their payments have none.
  | { status: "paid"; txHash: Hex; circleTxId: string; record?: StoredRef | RecordOnChain }
  | { status: "refused"; reason: string; reasonArgs: unknown }
  | {
      status: "failed";
      circleTxId: string;
      circleState: string;
      error: string;
      record?: StoredRef;
      recordKey?: string;
      /** When Circle accepted a transaction it hadn't finished when the attempt stopped waiting. */
      pendingSince?: string;
    };

export type PayArgs = { vault: Address; ruleId: number; invoiceId: Hex; payee: Address; amount: bigint };

export type PayRequest = PayArgs & {
  record: RecordContext;
  /** The last attempt at this payment, if any: its record is reused if the payment hasn't changed. */
  previous?: Payment | null;
  /** Stores the invoice's decision record when intake couldn't; null if that fails again. */
  storeDecision?: () => Promise<string | null>;
};

export type PayDeps = {
  /** Null if the vault would accept the payment, else why it would refuse. Throws if the check itself fails. */
  simulate: (args: PayArgs) => Promise<{ reason: string; reasonArgs: unknown } | null>;
  ruleToken: (vault: Address, ruleId: number) => Promise<Address>;
  /** Stores a public record; with a key, a record already stored under it is reused. */
  store: (name: string, doc: object, key?: string) => Promise<StoredRef>;
  execute: (vault: Address, callData: Hex) => Promise<CircleTxResult>;
  /** Where a Circle transaction from an earlier attempt stands now. */
  circleTx: (id: string) => Promise<CircleTxResult>;
  /** The transaction in which the vault paid this invoice, if it can be found. */
  findPaid: (vault: Address, invoiceId: Hex) => Promise<{ txHash: Hex; record: Hex } | null>;
};

// Any non-zero value: the checks that can refuse a payment don't depend on which record it carries.
const PLACEHOLDER_RECORD: Hex = `0x${"0".repeat(63)}1`;

/** The vault's pay() arguments, in order; every caller builds them here so none falls behind the contract. */
export const payArgs = (a: PayArgs, record: Hex) => [BigInt(a.ruleId), a.invoiceId, a.payee, a.amount, record] as const;

const chainDeps: PayDeps = {
  async simulate(a) {
    try {
      await publicClient.simulateContract({
        account: requireEnv("CIRCLE_AGENT_ADDRESS") as Address,
        address: a.vault,
        abi: vaultAbi,
        functionName: "pay",
        args: payArgs(a, PLACEHOLDER_RECORD),
      });
      return null;
    } catch (err) {
      const revert = err instanceof BaseError ? err.walk((e) => e instanceof ContractFunctionRevertedError) : null;
      if (revert instanceof ContractFunctionRevertedError) return { reason: revert.data?.errorName ?? "unknown", reasonArgs: revert.data?.args };
      throw err;
    }
  },
  async ruleToken(vault, ruleId) {
    const [terms] = (await publicClient.readContract({ address: vault, abi: vaultAbi, functionName: "rule", args: [BigInt(ruleId)] })) as [
      { token: Address },
      boolean,
    ];
    return terms.token;
  },
  store: storePublic,
  execute: (vault, callData) => execute(circleClient(), { walletId: requireEnv("CIRCLE_AGENT_WALLET_ID"), contract: vault, callData }),
  circleTx: (id) => circleTransaction(circleClient(), id),
  // A payment lost by its own attempt is retried within minutes; three days back is plenty.
  findPaid: (vault, invoiceId) =>
    findPaidLog(publicClient as unknown as Parameters<typeof findPaidLog>[0], vault, invoiceId, Date.now() - 3 * 86_400_000),
};

/** How long a payment waits on a Circle transaction that hasn't finished before it is sent again. */
export const GIVE_UP_CONFIRMING_AFTER_MS = 15 * 60_000;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** What a payment record says about the payment itself; records with equal keys are interchangeable. */
const recordKeyOf = (p: PayArgs & { token: Address }) => [p.vault, p.ruleId, p.invoiceId, p.payee, p.token, p.amount].join(":").toLowerCase();

/**
 * Pay an invoice under a rule. `payee` is the address the invoice asked for, so the vault
 * refuses it (PayeeMismatch) rather than quietly paying someone else. Throws when nothing
 * was sent because the check or the Walrus upload failed; a request to Circle that fails
 * comes back as a failed attempt that keeps its record for the next try.
 */
export async function payInvoice(args: PayRequest, deps: PayDeps = chainDeps): Promise<Payment> {
  // The last attempt reached Circle, which was still confirming it when the attempt stopped
  // waiting. Ask Circle how it ended before sending anything again.
  const last = args.previous;
  if (last?.status === "failed" && last.record && stillConfirming(last)) {
    const tx = await deps.circleTx(last.circleTxId);
    if (tx.state === "COMPLETE" && tx.txHash) return { status: "paid", txHash: tx.txHash, circleTxId: tx.id, record: last.record };
    // Still going: nothing new is sent, unless Circle has had it too long. It can leave a
    // transaction unfinished for good (STUCK) or lose it (UNKNOWN), and waiting on it forever
    // would leave the invoice unpaid with nobody told. The vault pays each invoice once, so
    // checking and sending again below can't pay twice. An attempt saved without a start time
    // predates this wait, so it has waited long enough.
    const since = last.pendingSince ? Date.parse(last.pendingSince) : Number.NEGATIVE_INFINITY;
    if (!isFinalCircleState(tx.state) && Date.now() - since < GIVE_UP_CONFIRMING_AFTER_MS) return { ...last, circleState: tx.state };
    // It failed, or Circle has had it too long: try again below, with the same record.
  }

  const refusal = await deps.simulate(args);
  if (refusal?.reason === "InvoiceAlreadyPaid") {
    // An earlier attempt went out but wasn't recorded as paid (its process stopped, or Circle
    // confirmed after the attempt gave up): record that payment instead of a refusal.
    const found = await deps.findPaid(args.vault, args.invoiceId);
    if (found) {
      const blobId = blobIdFromBytes32(found.record);
      const kept = args.previous?.status === "failed" && args.previous.record?.blobId === blobId ? args.previous.record : null;
      return { status: "paid", txHash: found.txHash, circleTxId: "", record: kept ?? { blobId, url: blobUrl(blobId, walrusNetwork()) } };
    }
  }
  if (refusal) return { status: "refused", ...refusal };

  const token = await deps.ruleToken(args.vault, args.ruleId);
  const { vault, ruleId, invoiceId, payee, amount, previous } = args;
  const recordKey = recordKeyOf({ vault, ruleId, invoiceId, payee, token, amount });
  // The scheduler retries an unpaid invoice every minute and each record costs WAL and SUI,
  // so a retry of an unchanged payment pays with the record its last attempt stored. The key
  // covers a write that outlasted the last attempt: it finished (and was paid for) anyway.
  const reused = previous?.status === "failed" && previous.record && previous.recordKey === recordKey ? previous.record : null;
  const record =
    reused ??
    (await deps.store(
      `payment-${args.record.receiptId}`,
      paymentRecord({
        ...args.record,
        decisionRecord: args.record.decisionRecord ?? (await args.storeDecision?.()) ?? null,
        vault,
        ruleId,
        invoiceId,
        payee,
        token,
        amount,
      }),
      `payment:${args.record.receiptId}:${recordKey}`,
    ));

  const callData = encodeFunctionData({ abi: vaultAbi, functionName: "pay", args: payArgs(args, bytes32FromBlobId(record.blobId)) });
  let result: CircleTxResult;
  try {
    result = await deps.execute(vault, callData);
  } catch (err) {
    // Not a failure yet: the next attempt asks Circle how it ended.
    if (err instanceof CirclePending) {
      return { status: "failed", circleTxId: err.id, circleState: err.state, error: "", record, recordKey, pendingSince: new Date().toISOString() };
    }
    return { status: "failed", circleTxId: "", circleState: "ERROR", error: message(err), record, recordKey };
  }
  if (result.state === "COMPLETE" && result.txHash) return { status: "paid", txHash: result.txHash, circleTxId: result.id, record };
  return {
    status: "failed",
    circleTxId: result.id,
    circleState: result.state,
    error: `${result.errorReason ?? ""} ${result.errorDetails ?? ""}`.trim(),
    record,
    recordKey,
  };
}

/**
 * Whether a retry failed the same way as the attempt before it (the scheduler saves and logs
 * only changes). A failure that carries a different record is a change: saving it lets the
 * next attempt reuse that record. So is a change of Circle transaction while one is still
 * confirming: saving it lets the next attempt ask Circle about the right one instead of
 * sending another.
 */
export const sameFailure = (a: Payment, b: Payment) => {
  if (a.status === "paid" || b.status !== a.status) return false;
  if (a.status === "refused") return a.reason === (b as typeof a).reason;
  const next = b as typeof a;
  if ((stillConfirming(a) || stillConfirming(next)) && next.circleTxId !== a.circleTxId) return false;
  return a.record?.blobId === next.record?.blobId;
};

/**
 * Run a payment attempt; if it couldn't be attempted at all (the check, the Walrus upload or
 * the request to Circle threw), keep it as a failed attempt so the scheduler retries it. Nothing
 * was sent, so a failed `previous` attempt still stands: its Circle transaction (which may still
 * be confirming) and its record are kept for the next attempt.
 */
export async function paymentOrFailure(attempt: () => Promise<Payment>, previous?: Payment | null): Promise<Payment> {
  try {
    return await attempt();
  } catch (err) {
    if (previous?.status === "failed") return { ...previous, error: message(err) };
    return { status: "failed", circleTxId: "", circleState: "ERROR", error: message(err) };
  }
}
