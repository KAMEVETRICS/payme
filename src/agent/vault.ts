// Reads what the agent needs from a vault on chain.
import { erc20Abi, parseAbiItem, type Address, type Hex } from "viem";
import { TOKENS, TOKEN_SYMBOLS, publicClient, type TokenSymbol } from "../arc.ts";
import { vaultAbi } from "../rules.ts";

export type RuleState = {
  id: number;
  payee: Address;
  token: Address;
  budget: bigint;
  period: bigint;
  startsAt: bigint;
  expiresAt: bigint;
  active: boolean;
  remaining: bigint; // what can still be paid this period
};

/** One token in the vault: what it holds and what the cap still allows. */
export type Funds = { token: Address; balance: bigint; capRemaining: bigint };

export type VaultState = {
  chainTime: bigint;
  funds: Record<TokenSymbol, Funds>;
  expiresAt: bigint;
  rules: Map<number, RuleState>;
};

const read = (vault: Address, functionName: string, args: unknown[] = []) =>
  publicClient.readContract({ address: vault, abi: vaultAbi, functionName, args });

async function fundsOf(vault: Address, symbol: TokenSymbol): Promise<Funds> {
  const token = TOKENS[symbol].address;
  const [balance, capRemaining] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [vault] }),
    read(vault, "capRemaining", [token]) as Promise<bigint>,
  ]);
  return { token, balance, capRemaining };
}

export async function readVaultState(vault: Address): Promise<VaultState> {
  const [{ timestamp }, funds, expiresAt, ruleCount] = await Promise.all([
    publicClient.getBlock(),
    Promise.all(TOKEN_SYMBOLS.map((s) => fundsOf(vault, s))),
    read(vault, "expiresAt") as Promise<bigint>,
    read(vault, "ruleCount") as Promise<bigint>,
  ]);
  const rules = new Map<number, RuleState>();
  for (let id = 1; id <= Number(ruleCount); id++) {
    const [[terms, active], remaining] = await Promise.all([
      read(vault, "rule", [BigInt(id)]) as Promise<
        [{ payee: Address; token: Address; budget: bigint; period: bigint; startsAt: bigint; expiresAt: bigint }, boolean]
      >,
      read(vault, "ruleRemaining", [BigInt(id)]) as Promise<bigint>,
    ]);
    rules.set(id, { id, ...terms, active, remaining });
  }
  return {
    chainTime: timestamp,
    funds: Object.fromEntries(TOKEN_SYMBOLS.map((s, i) => [s, funds[i]])) as Record<TokenSymbol, Funds>,
    expiresAt,
    rules,
  };
}

export const isInvoicePaid = (vault: Address, invoiceId: Hex) =>
  read(vault, "invoicePaid", [invoiceId]) as Promise<boolean>;

/** PayerVault v4's Paid event: the one copy, for searching payments and for /verify. */
export const PAID_EVENT = parseAbiItem(
  "event Paid(uint256 indexed ruleId, bytes32 indexed invoiceId, address indexed payee, address token, uint256 amount, uint256 periodIndex, bytes32 record)",
);

/** The two chain reads findPaidLog needs (publicClient has both). */
export type PaidLogReader = {
  getBlockNumber: () => Promise<bigint>;
  getLogs: (query: {
    address: Address;
    event: typeof PAID_EVENT;
    args: { invoiceId: Hex };
    fromBlock: bigint;
    toBlock: bigint;
  }) => Promise<readonly { transactionHash: Hex | null; args: { record?: Hex } }[]>;
};

// Arc's public RPC refuses a log search over about 10,000 blocks (checked 2026-12-10: 10,000
// worked, 100,000 failed). Arc makes a block about every 0.5 s; counting 0.4 s a block
// searches a little further back than needed, never less.
const LOG_WINDOW = 10_000n;
const MIN_SECONDS_PER_BLOCK = 0.4;
const MAX_WINDOWS = 200; // about 11 days

/** Search back from the newest block, a window at a time, to `sinceMs`; the first thing `inWindow` finds. */
async function searchBack<T>(
  getBlockNumber: () => Promise<bigint>,
  inWindow: (fromBlock: bigint, toBlock: bigint) => Promise<T | null>,
  sinceMs: number,
  nowMs: number,
): Promise<T | null> {
  const latest = await getBlockNumber();
  const back = BigInt(Math.ceil(Math.max(0, nowMs - sinceMs) / 1000 / MIN_SECONDS_PER_BLOCK));
  const oldest = latest > back ? latest - back : 0n;
  let to = latest;
  for (let i = 0; i < MAX_WINDOWS && to >= oldest; i++) {
    const from = to - LOG_WINDOW + 1n > oldest ? to - LOG_WINDOW + 1n : oldest;
    const found = await inWindow(from, to);
    if (found) return found;
    if (from === 0n) break;
    to = from - 1n;
  }
  return null;
}

/**
 * The transaction in which a vault paid an invoice, searching back from the newest block to
 * the earliest the payment could be (`sinceMs`). Null if it isn't in that range.
 */
export async function findPaidLog(
  reader: PaidLogReader,
  vault: Address,
  invoiceId: Hex,
  sinceMs: number,
  nowMs = Date.now(),
): Promise<{ txHash: Hex; record: Hex } | null> {
  return searchBack(
    reader.getBlockNumber,
    async (fromBlock, toBlock) => {
      const logs = await reader.getLogs({ address: vault, event: PAID_EVENT, args: { invoiceId }, fromBlock, toBlock });
      const log = logs.find((l) => l.transactionHash && l.args.record);
      return log ? { txHash: log.transactionHash!, record: log.args.record! } : null;
    },
    sinceMs,
    nowMs,
  );
}

/** Vaults before v4 emitted Paid without a record (v2 also without the token). */
export const PAID_BEFORE_V4 = {
  2: parseAbiItem("event Paid(uint256 indexed ruleId, bytes32 indexed invoiceId, address indexed payee, uint256 amount, uint256 periodIndex)"),
  3: parseAbiItem(
    "event Paid(uint256 indexed ruleId, bytes32 indexed invoiceId, address indexed payee, address token, uint256 amount, uint256 periodIndex)",
  ),
} as const;

/** The two chain reads findOldPaidLog needs (publicClient has both). */
export type OldPaidLogReader = {
  getBlockNumber: () => Promise<bigint>;
  getLogs: (query: {
    address: Address;
    event: (typeof PAID_BEFORE_V4)[2 | 3];
    args: { invoiceId: Hex };
    fromBlock: bigint;
    toBlock: bigint;
  }) => Promise<readonly { transactionHash: Hex | null; args: { ruleId?: bigint } }[]>;
};

/** findPaidLog for a v2 or v3 vault: the transaction and the rule it paid under. */
export async function findOldPaidLog(
  reader: OldPaidLogReader,
  vault: Address,
  version: 2 | 3,
  invoiceId: Hex,
  sinceMs: number,
  nowMs = Date.now(),
): Promise<{ txHash: Hex; ruleId: number } | null> {
  return searchBack(
    reader.getBlockNumber,
    async (fromBlock, toBlock) => {
      const logs = await reader.getLogs({ address: vault, event: PAID_BEFORE_V4[version], args: { invoiceId }, fromBlock, toBlock });
      const log = logs.find((l) => l.transactionHash && l.args.ruleId !== undefined);
      return log ? { txHash: log.transactionHash!, ruleId: Number(log.args.ruleId) } : null;
    },
    sinceMs,
    nowMs,
  );
}

export const payeeActiveAt = (vault: Address, payee: Address) =>
  read(vault, "payeeActiveAt", [payee]) as Promise<bigint>;
