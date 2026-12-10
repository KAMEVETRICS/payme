// One-time Walrus/Morse setup. Safe to re-run: each step is skipped once done.
//   1. No MORSE_PRIVATE_KEY in .env  -> generate one, append it to .env, print the Sui address.
//   2. Print SUI and WAL balances (SUI pays gas, WAL pays Walrus storage).
//   3. Funded -> create the publication if missing (IDs appended to .env), then any missing collection:
//      "invoices" (Seal-encrypted invoice files) and "records" (public decision and payment records).
// Usage: npm run walrus:setup
import { appendFileSync, readFileSync } from "node:fs";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { createPublication, createCollection, RpcPublicationReader, toPublicationId, toPublisherCapId } from "@arcadiasystems/morse-sdk";
import { morseClients, suiTxUrl, walrusBalances } from "../src/walrus.ts";

const ENV = ".env";

function addEnv(name: string, value: string) {
  const text = readFileSync(ENV, "utf8");
  appendFileSync(ENV, `${text.endsWith("\n") ? "" : "\n"}${name}=${value}\n`);
  process.env[name] = value;
}

if (!process.env.MORSE_PRIVATE_KEY) {
  const kp = Ed25519Keypair.generate();
  addEnv("MORSE_PRIVATE_KEY", kp.getSecretKey());
  console.log("Generated a new Sui key and saved it to .env (MORSE_PRIVATE_KEY).");
}

const { config, client, adapter } = morseClients();
const { address, sui, wal } = await walrusBalances();
console.log("Sui address:", address);
console.log(`SUI: ${Number(sui) / 1e9}  WAL: ${Number(wal) / 1e9}`);

if (sui === 0n || wal === 0n) {
  console.log(
    "\nFund this address on Sui testnet, then re-run:\n" +
      "  SUI: https://faucet.sui.io/?address=" + address + "\n" +
      "  WAL: swap some testnet SUI for WAL at https://stake-wal.wal.app (or send WAL from another wallet)",
  );
  process.exit(sui === 0n ? 2 : 3);
}

if (!process.env.MORSE_PUBLICATION_ID || !process.env.MORSE_PUBLISHER_CAP_ID) {
  const pub = await createPublication(adapter, config, { name: "Payme", slug: `payme-${Date.now()}` });
  addEnv("MORSE_PUBLICATION_ID", String(pub.publicationId));
  addEnv("MORSE_PUBLISHER_CAP_ID", String(pub.publisherCapId));
  console.log("Publication created:", pub.publicationId, suiTxUrl(pub.digest));
} else {
  console.log("Publication:", process.env.MORSE_PUBLICATION_ID);
}

const publicationId = toPublicationId(process.env.MORSE_PUBLICATION_ID!);
const publisherCapId = toPublisherCapId(process.env.MORSE_PUBLISHER_CAP_ID!);
const existing = new Set(
  (await RpcPublicationReader.fromMorseConfig(config, client).getPublication(publicationId)).collections.map((c) => c.name),
);
for (const name of ["invoices", "records"]) {
  if (existing.has(name)) {
    console.log(`Collection '${name}' exists.`);
    continue;
  }
  const col = await createCollection(adapter, config, { publicationId, publisherCapId, name, storageMode: "blob" });
  console.log(`Collection '${name}' created:`, suiTxUrl(col.digest));
}
