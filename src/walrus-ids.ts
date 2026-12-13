// Walrus blob IDs are 32 bytes, written as URL-safe base64 without padding (43 characters).
// The vault stores the same 32 bytes as a bytes32 in every payment, so these two functions
// are how Payme writes a record's ID on chain and how anyone reads it back.
import type { Hex } from "viem";

const BLOB_ID = /^[A-Za-z0-9_-]{43}$/;

export type WalrusNetwork = "testnet" | "mainnet";

/**
 * Where Payme stores new files: the public records and the encrypted invoices. Testnet unless
 * WALRUS_NETWORK says mainnet, where storage costs real WAL. What was stored before a switch
 * stays where it is: a record is looked up on both networks (fetchRecord in web/verify.ts),
 * an invoice on the one its ref names (networkOf).
 */
export function walrusNetwork(): WalrusNetwork {
  const value = process.env.WALRUS_NETWORK || "testnet";
  if (value !== "testnet" && value !== "mainnet") {
    throw new Error(`WALRUS_NETWORK must be testnet or mainnet, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** The network a stored file is on. Refs saved before December 12, 2026 don't say: testnet. */
export const networkOf = (ref: { network?: WalrusNetwork }): WalrusNetwork => ref.network ?? "testnet";

export const blobUrl = (blobId: string, network: WalrusNetwork) => `https://aggregator.walrus-${network}.walrus.space/v1/blobs/${blobId}`;
/** Walruscan shows a blob's Sui object and the transaction that certified it. */
export const walruscanUrl = (blobId: string, network: WalrusNetwork) => `https://walruscan.com/${network}/blob/${blobId}`;
export const suiTxUrl = (digest: string, network: WalrusNetwork) => `https://suiscan.xyz/${network}/tx/${digest}`;

export function bytes32FromBlobId(blobId: string): Hex {
  const bytes = BLOB_ID.test(blobId) ? Buffer.from(blobId, "base64url") : null;
  // 43 characters carry 258 bits; the last two must be zero for this to be exactly 32 bytes.
  if (!bytes || bytes.length !== 32 || bytes.toString("base64url") !== blobId) {
    throw new Error(`Not a Walrus blob ID: ${JSON.stringify(blobId)}`);
  }
  return `0x${bytes.toString("hex")}`;
}

export function blobIdFromBytes32(value: Hex): string {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`A Walrus record ID is 32 bytes, got ${value}`);
  if (/^0x0{64}$/.test(value)) throw new Error("This payment has no record (zero ID)");
  return Buffer.from(value.slice(2), "hex").toString("base64url");
}
