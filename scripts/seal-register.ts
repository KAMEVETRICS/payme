// Registers Payme's own Seal key server on Sui mainnet, so invoices can be locked and unlocked
// there (sealServers in src/walrus.ts says why Payme runs one). Costs about 0.01 SUI.
//   1. Run Mysten's key-server once with a new seed and no clients: it prints its public keys.
//      https://seal-docs.wal.app/KeyServerOps, "Permissioned mode"
//   2. npm run seal:register -- <url> <public key with index 0>
//      The mainnet wallet signs and owns the registration, and can change the URL later. The
//      key server's object ID is saved to .env as SEAL_MAINNET_KEY_SERVER.
//   3. Put that ID in the key server's config with Morse's package as the only one allowed,
//      and start it for good.
import { appendFileSync, readFileSync } from "node:fs";
import { Transaction } from "@mysten/sui/transactions";
import { morseClients } from "../src/walrus.ts";
import { suiTxUrl } from "../src/walrus-ids.ts";

const ENV = ".env";
const SEAL_PACKAGE = "0x931739224160073d8e391c9aa6e7ade9818e9814b4907066b7efa058636c4e45"; // mainnet, from Seal's operator guide
const BONEH_FRANKLIN_BLS12381 = 0; // the only key type Seal has

const [url, publicKey] = process.argv.slice(2);
if (!URL.canParse(url ?? "") || !/^0x[0-9a-f]{192}$/.test(publicKey ?? "")) {
  throw new Error("Usage: npm run seal:register -- <url the app reaches the key server at> <its public key: 0x and 192 hex digits>");
}
// A second registration would strand the invoices locked with the first one.
if (process.env.SEAL_MAINNET_KEY_SERVER) throw new Error("SEAL_MAINNET_KEY_SERVER is already set in .env");

const { adapter, config } = morseClients("mainnet");
const tx = new Transaction();
tx.moveCall({
  target: `${SEAL_PACKAGE}::key_server::create_and_transfer_v2_independent_server`,
  arguments: [
    tx.pure.string("Payme"),
    tx.pure.string(url),
    tx.pure.u8(BONEH_FRANKLIN_BLS12381),
    tx.pure.vector("u8", [...Buffer.from(publicKey.slice(2), "hex")]),
  ],
});
const receipt = await adapter.signAndExecuteTransaction(tx);
const server = receipt.createdObjects.find((o) => o.objectType.endsWith("::key_server::KeyServer"));
if (!server) throw new Error(`The transaction went through but created no key server: ${suiTxUrl(receipt.digest, "mainnet")}`);

const text = readFileSync(ENV, "utf8");
appendFileSync(ENV, `${text.endsWith("\n") ? "" : "\n"}SEAL_MAINNET_KEY_SERVER=${server.objectId}\n`);
console.log("Key server registered:", server.objectId, suiTxUrl(receipt.digest, "mainnet"));
console.log("Allow this package in its config:", config.originalPackageId ?? config.packageId);
