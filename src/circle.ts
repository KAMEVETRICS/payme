// Circle developer-controlled wallets: client setup and a helper that sends a
// contract call from a wallet and waits for a final state.
import { appendFileSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { initiateDeveloperControlledWalletsClient } from "@circle-fin/developer-controlled-wallets";
import type { Hex } from "viem";
import { requireEnv } from "./arc.ts";
import { isFinalCircleState } from "./circle-states.ts";

export const ARC_TESTNET = "ARC-TESTNET";

export function circleClient() {
  return initiateDeveloperControlledWalletsClient({
    apiKey: requireEnv("CIRCLE_API_KEY"),
    entitySecret: requireEnv("CIRCLE_ENTITY_SECRET"),
  });
}

/** Append NAME=value to .env and to this process's environment. */
export function saveEnv(name: string, value: string) {
  const current = readFileSync(".env", "utf8");
  appendFileSync(".env", `${current.endsWith("\n") ? "" : "\n"}${name}=${value}\n`);
  process.env[name] = value;
}

export type CircleTxResult = { id: string; state: string; txHash?: Hex; errorReason?: string; errorDetails?: string };

/** Circle accepted the transaction but hadn't finished it when the caller stopped waiting: it may still complete. */
export class CirclePending extends Error {
  readonly id: string;
  readonly state: string;
  constructor(id: string, state: string, waitedMs = 0) {
    super(`Circle transaction ${id} still ${state} after ${Math.round(waitedMs / 1000)} s; it may still complete`);
    this.name = "CirclePending";
    this.id = id;
    this.state = state;
  }
}

/** Network failures that are safe to retry (the request may never have reached Circle). */
export function isNetworkError(err: unknown) {
  const code = (err as { code?: string })?.code;
  return ["ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ECONNABORTED"].includes(code ?? "");
}

/** Retry `call` on network failures. Only for reads, or writes that carry an idempotency key. */
export async function withRetries<T>(call: () => Promise<T>, attempts = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await call();
    } catch (err) {
      if (!isNetworkError(err) || i >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** i));
    }
  }
}

/** Where a Circle transaction stands now. */
export async function circleTransaction(client: ReturnType<typeof circleClient>, id: string): Promise<CircleTxResult> {
  const { data } = await withRetries(() => client.getTransaction({ id }));
  const tx = data?.transaction;
  return { id, state: tx?.state ?? "UNKNOWN", txHash: tx?.txHash as Hex | undefined, errorReason: tx?.errorReason, errorDetails: tx?.errorDetails };
}

/**
 * Send `callData` to `contract` from a Circle wallet and wait until Circle reports a
 * final state. Network failures are retried with the same idempotency key, so a
 * retry can never create a second transaction. `gasLimit` sets a fixed gas limit
 * instead of a fee level; Circle still simulates the call before broadcasting.
 * Throws CirclePending, with the transaction's id, if it isn't final after `waitMs`.
 */
export async function execute(
  client: ReturnType<typeof circleClient>,
  {
    walletId,
    contract,
    callData,
    gasLimit,
    waitMs = 120_000,
    pollMs = 1_000,
  }: { walletId: string; contract: string; callData: Hex; gasLimit?: bigint; waitMs?: number; pollMs?: number },
): Promise<CircleTxResult> {
  const fee = gasLimit
    ? ({ type: "absolute", config: { gasLimit: gasLimit.toString(), maxFee: "100", priorityFee: "5" } } as const)
    : ({ type: "level", config: { feeLevel: "MEDIUM" } } as const);
  const idempotencyKey = randomUUID();
  const created = await withRetries(() =>
    client.createContractExecutionTransaction({ walletId, contractAddress: contract, callData, fee, idempotencyKey }),
  );
  const id = created.data?.id;
  if (!id) throw new Error(`Circle did not return a transaction id: ${JSON.stringify(created.data)}`);

  const deadline = Date.now() + waitMs;
  for (;;) {
    const tx = await circleTransaction(client, id);
    if (isFinalCircleState(tx.state)) return tx;
    if (Date.now() > deadline) throw new CirclePending(id, tx.state, waitMs);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
