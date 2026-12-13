// One-time Walrus/Morse setup. Safe to re-run: each step is skipped once done.
//   1. No MORSE_PRIVATE_KEY in .env  -> generate one, append it to .env, print the Sui address.
//   2. Print SUI and WAL balances (SUI pays gas, WAL pays Walrus storage).
//   3. Funded -> create the publication if missing (IDs appended to .env), then any missing collection:
//      "invoices" (Seal-encrypted invoice files) and "records" (public decision and payment records).
// Usage: npm run walrus:setup               testnet
//        npm run walrus:setup -- mainnet    mainnet, paid for with real SUI by MORSE_MAINNET_PRIVATE_KEY
//                                           if set, else by the same key. New files go there once
//                                           WALRUS_NETWORK=mainnet is set; encrypting invoices there
//                                           also needs a Seal key server (npm run seal:register).
import { appendFileSync, readFileSync } from "node:fs";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { createPublication, createCollection, RpcPublicationReader, toPublicationId, toPublisherCapId } from "@arcadiasystems/morse-sdk";
import { INVOICES, morseClients, RECORDS, walrusBalances } from "../src/walrus.ts";
import { suiTxUrl } from "../src/walrus-ids.ts";

const ENV = ".env";
const network = process.argv[2] ?? "testnet";
if (network !== "testnet" && network !== "mainnet") throw new Error(`Expected testnet or mainnet, got ${JSON.stringify(network)}`);
const PUBLICATION = network === "mainnet" ? "MORSE_MAINNET_PUBLICATION_ID" : "MORSE_PUBLICATION_ID";
const PUBLISHER_CAP = network === "mainnet" ? "MORSE_MAINNET_PUBLISHER_CAP_ID" : "MORSE_PUBLISHER_CAP_ID";
const COLLECTIONS = [INVOICES, RECORDS];

function addEnv(name: string, value: string) {
  const text = readFileSync(ENV, "utf8");
  appendFileSync(ENV, `${text.endsWith("\n") ? "" : "\n"}${name}=${value}\n`);
  process.env[name] = value;
}

if (!process.env.MORSE_PRIVATE_KEY && !(network === "mainnet" && process.env.MORSE_MAINNET_PRIVATE_KEY)) {
  const kp = Ed25519Keypair.generate();
  addEnv("MORSE_PRIVATE_KEY", kp.getSecretKey());
  console.log("Generated a new Sui key and saved it to .env (MORSE_PRIVATE_KEY).");
}

const { config, client, adapter } = morseClients(network);
const { address, sui, wal } = await walrusBalances(network);
console.log(`Sui address (${network}):`, address);
console.log(`SUI: ${Number(sui) / 1e9}  WAL: ${Number(wal) / 1e9}`);

if (sui === 0n || wal === 0n) {
  console.log(
    network === "mainnet"
      ? "\nSend this address SUI and WAL on Sui mainnet (real tokens), then re-run."
      : "\nFund this address on Sui testnet, then re-run:\n" +
      "  SUI: https://faucet.sui.io/?address=" + address + "\n" +
      "  WAL: swap some testnet SUI for WAL at https://stake-wal.wal.app (or send WAL from another wallet)",
  );
  process.exit(sui === 0n ? 2 : 3);
}

if (!process.env[PUBLICATION] || !process.env[PUBLISHER_CAP]) {
  const pub = await createPublication(adapter, config, { name: "Payme", slug: `payme-${Date.now()}` });
  addEnv(PUBLICATION, String(pub.publicationId));
  addEnv(PUBLISHER_CAP, String(pub.publisherCapId));
  console.log("Publication created:", pub.publicationId, suiTxUrl(pub.digest, network));
} else {
  console.log("Publication:", process.env[PUBLICATION]);
}

const publicationId = toPublicationId(process.env[PUBLICATION]!);
const publisherCapId = toPublisherCapId(process.env[PUBLISHER_CAP]!);
const existing = new Set(
  (await RpcPublicationReader.fromMorseConfig(config, client).getPublication(publicationId)).collections.map((c) => c.name),
);
for (const name of COLLECTIONS) {
  if (existing.has(name)) {
    console.log(`Collection '${name}' exists.`);
    continue;
  }
  const col = await createCollection(adapter, config, { publicationId, publisherCapId, name, storageMode: "blob" });
  console.log(`Collection '${name}' created:`, suiTxUrl(col.digest, network));
}
