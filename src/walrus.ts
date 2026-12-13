// Payme's storage on Walrus, through Morse (a storage kit for Walrus on Sui).
//
// One Morse publication, two collections:
//   invoices  the invoice files, encrypted with Seal. Only holders of Payme's publisher
//             capability can decrypt them: the Seal key servers check that on Sui before they
//             release a key. Payme's server decrypts for the signed-in owner.
//   records   public JSON: the agent's decisions and the record behind every payment.
//             A payment's record ID (its Walrus blob ID) is passed to the vault's pay(),
//             which refuses to pay without one and emits it in Paid.
//
// All of it is on Walrus mainnet with WALRUS_NETWORK=mainnet, else on testnet. Each network has
// its own publication, and files stored before a switch are still read where they are. One Sui
// key can cover both networks (same address on each, separate balances), or mainnet can be paid
// for by a wallet of its own.
//
// Env (written by `npm run walrus:setup`; each environment has its own key and publication):
//   MORSE_PRIVATE_KEY       suiprivkey1... key that pays Sui gas and Walrus storage (WAL)
//   MORSE_PUBLICATION_ID    the publication
//   MORSE_PUBLISHER_CAP_ID  the server's write (and decrypt) capability
//   MORSE_EPOCHS            Walrus epochs bought per testnet upload (an epoch is 1 day; default 35)
// Only with WALRUS_NETWORK=mainnet:
//   MORSE_MAINNET_PUBLICATION_ID, MORSE_MAINNET_PUBLISHER_CAP_ID  (`npm run walrus:setup -- mainnet`)
//   SEAL_MAINNET_KEY_SERVER    Payme's own Seal key server on Sui (`npm run seal:register`, see sealServers)
//   MORSE_MAINNET_PRIVATE_KEY  optional: the wallet that pays on mainnet and holds the mainnet
//                           capability; without it, MORSE_PRIVATE_KEY does both networks
//   MORSE_MAINNET_EPOCHS    epochs bought per mainnet upload (14 days each; default and most 53)
import { randomBytes } from "node:crypto";
import { SessionKey, type KeyServerConfig } from "@mysten/seal";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { normalizeStructTag } from "@mysten/sui/utils";
import {
  addEncryptedEntryFromBytes,
  addEntryFromBytes,
  buildPublisherSealId,
  DefaultSealAdapter,
  DefaultWalrusWriteAdapter,
  HttpAggregatorReadAdapter,
  KeypairAdapter,
  morseConfig,
  RpcPublicationReader,
  toPublicationId,
  toPublisherCapId,
  type AddEntryFromBytesResult,
} from "@arcadiasystems/morse-sdk";
import { blobUrl, networkOf, walrusNetwork, type WalrusNetwork } from "./walrus-ids.ts";
import { writeOnce } from "./walrus-once.ts";
import { queued } from "./walrus-queue.ts";
import { fetchBlob } from "./walrus-read.ts";
import { retryTransient, withChargeMarked } from "./walrus-retry.ts";

// Blobs are written through Walrus's upload relay, not straight to the storage nodes. Checked
// 2026-12-10: 26 of the 99 testnet nodes couldn't be reached from Node's fetch (expired or
// self-signed TLS certificates, hostnames that no longer resolve, nodes down), so direct
// writes never reached the two-thirds quorum. The relay writes to the nodes from its side.
// On testnet its tip is a fixed 105 MIST per blob; the cap makes a sudden price rise fail loudly.
// Mainnet's tip is 40 MIST per KiB of encoded size, about 2.6 million MIST for a record.
const UPLOAD_RELAY = {
  testnet: { host: "https://upload-relay.testnet.walrus.space", sendTip: { max: 10_000 } },
  mainnet: { host: "https://upload-relay.mainnet.walrus.space", sendTip: { max: 5_000_000 } },
} as const;

// WAL's coin type on each network. Matched in full: anyone can send a coin that is also called WAL.
const WAL_COIN = {
  testnet: "0x8270feb7375eee355e64fdb69c50abb6b5f9393a722883c1cf45f8e26048810a::wal::WAL",
  mainnet: "0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL",
} as const;

// Each network's publication, in .env under these names.
const PUBLICATION_ENV = {
  testnet: { publication: "MORSE_PUBLICATION_ID", cap: "MORSE_PUBLISHER_CAP_ID" },
  mainnet: { publication: "MORSE_MAINNET_PUBLICATION_ID", cap: "MORSE_MAINNET_PUBLISHER_CAP_ID" },
} as const;
export const INVOICES = "invoices";
export const RECORDS = "records";

/** Where something Payme stored on Walrus lives. */
export type StoredRef = {
  blobId: string; // Walrus content ID (43-char URL-safe base64); a record's blobId is what goes on chain
  blobObjectId: string; // Sui object that certifies the blob
  entryId: number; // Morse entry in its collection
  suiTx: string; // Sui transaction that certified the blob and added the entry
  url: string; // public read link (for encrypted invoices this serves ciphertext)
  network?: WalrusNetwork; // absent on refs saved before December 12, 2026: see networkOf
};

/** Whether the network Payme writes to is set up: a key, a publication and its capability. */
export function walrusConfigured(): boolean {
  const network = walrusNetwork();
  const names = PUBLICATION_ENV[network];
  return Boolean(configuredKey(network) && process.env[names.publication] && process.env[names.cap]);
}

type Clients = ReturnType<typeof makeClients>;
const clients: Partial<Record<WalrusNetwork, Clients>> = {};

function makeClients(privateKey: string, network: WalrusNetwork) {
  const config = morseConfig({ network });
  const client = new SuiGrpcClient({ network, baseUrl: config.rpcUrl });
  const keypair = Ed25519Keypair.fromSecretKey(privateKey);
  return {
    config,
    client,
    keypair,
    adapter: KeypairAdapter.fromSecretKey(privateKey, client),
    walrus: DefaultWalrusWriteAdapter.fromConfig({ network, suiClient: client, uploadRelay: UPLOAD_RELAY[network] }, keypair),
    reader: RpcPublicationReader.fromMorseConfig(config, client),
    aggregator: HttpAggregatorReadAdapter.fromMorseConfig(config, client, { fetch: (url, init) => fetchBlob(url, init) }),
  };
}

const configuredKey = (network: WalrusNetwork) =>
  (network === "mainnet" && process.env.MORSE_MAINNET_PRIVATE_KEY) || process.env.MORSE_PRIVATE_KEY;

/** The Sui key that signs and pays on one network. It must hold that network's publisher capability. */
export function signingKey(network: WalrusNetwork): string {
  const key = configuredKey(network);
  if (!key) throw new Error("MORSE_PRIVATE_KEY is not set (run `npm run walrus:setup`)");
  return key;
}

/** Sui/Morse clients for this environment's key on one network, created once. */
export function morseClients(network: WalrusNetwork): Clients {
  return (clients[network] ??= makeClients(signingKey(network), network));
}

/**
 * The Seal key servers that lock and unlock invoices on one network. On testnet: Morse's
 * default, two open ones that Mysten runs. Mainnet has no open ones (each operator approves
 * its customers), so Payme runs Mysten's key server itself, for Morse's package only (the
 * steps are at the top of scripts/seal-register.ts).
 *
 * An invoice can only be unlocked by the server it was locked with. Pointing
 * SEAL_MAINNET_KEY_SERVER at another one, or losing this one's seed, leaves the invoices
 * already on mainnet unreadable there; the server's own copies still open.
 */
export function sealServers(network: WalrusNetwork): { serverConfigs?: KeyServerConfig[] } {
  if (network === "testnet") return {};
  const objectId = process.env.SEAL_MAINNET_KEY_SERVER;
  if (!objectId) throw new Error("SEAL_MAINNET_KEY_SERVER is not set, so invoices can't be encrypted on mainnet (run `npm run seal:register`)");
  return { serverConfigs: [{ objectId, weight: 1 }] };
}

const sealAdapters: Partial<Record<WalrusNetwork, DefaultSealAdapter>> = {};
function seal(network: WalrusNetwork): DefaultSealAdapter {
  const { config, client } = morseClients(network);
  return (sealAdapters[network] ??= DefaultSealAdapter.fromMorseConfig(config, sealServers(network), client));
}

function publication(network: WalrusNetwork) {
  const names = PUBLICATION_ENV[network];
  const id = process.env[names.publication];
  const cap = process.env[names.cap];
  if (!id || !cap) {
    throw new Error(`The Morse publication on Walrus ${network} is not set up (run \`npm run walrus:setup${network === "mainnet" ? " -- mainnet" : ""}\`)`);
  }
  return { publicationId: toPublicationId(id), publisherCapId: toPublisherCapId(cap) };
}

// Morse only accepts deletable blobs (entry::EBlobNotDeletable). Deleting a record can't change
// it: the blob ID on chain is its content hash, so a deleted record shows as missing on /verify.
const upload = (network: WalrusNetwork) => ({
  epochs: Number(network === "mainnet" ? process.env.MORSE_MAINNET_EPOCHS || 53 : process.env.MORSE_EPOCHS || 35),
  deletable: true,
});
// Entry names only need to be readable and unique; the suffix keeps retries from colliding.
const entryName = (name: string) => `${name}-${Date.now().toString(36)}`.slice(0, 120);

function toRef(entry: AddEntryFromBytesResult, network: WalrusNetwork): StoredRef {
  const blobId = String(entry.blobId);
  return { blobId, blobObjectId: String(entry.blobObjectId), entryId: entry.entryId, suiTx: entry.digest, url: blobUrl(blobId, network), network };
}

/**
 * Store a public JSON record. Its blobId is what a payment carries on chain. With a `key`,
 * a record already stored under that key is returned instead, even one whose write finished
 * after an earlier caller had given up on it.
 */
export function storePublic(name: string, doc: object, key?: string): Promise<StoredRef> {
  const bytes = new TextEncoder().encode(JSON.stringify(doc, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  const network = walrusNetwork();
  const write = () =>
    retryTransient(() =>
      withChargeMarked(async (onProgress) => {
        const { config, adapter, walrus } = morseClients(network);
        const entry = await addEntryFromBytes(adapter, config, {
          walrus,
          ...publication(network),
          collectionName: RECORDS,
          name: entryName(name),
          bytes,
          contentType: "application/json",
          upload: upload(network),
          onProgress,
        });
        return toRef(entry, network);
      }),
    );
  return queued(() => (key ? writeOnce(key, write) : write()));
}

/** Store a file encrypted with Seal (publisher policy): readable only through Payme's capability. */
export function storeEncrypted(name: string, bytes: Uint8Array, contentType: string): Promise<StoredRef & { sealId: string }> {
  const network = walrusNetwork();
  return queued(
    () =>
      retryTransient(() =>
        withChargeMarked(async (onProgress) => {
          const { config, adapter, walrus } = morseClients(network);
          const pub = publication(network);
          const sealId = buildPublisherSealId(pub.publicationId, new Uint8Array(randomBytes(16)));
          const entry = await addEncryptedEntryFromBytes(adapter, config, {
            walrus,
            seal: seal(network),
            ...pub,
            collectionName: INVOICES,
            name: entryName(name),
            plaintext: bytes,
            contentType,
            sealId,
            upload: upload(network),
            onProgress,
          });
          return { ...toRef(entry, network), sealId: Buffer.from(sealId).toString("hex") };
        }),
      ),
    120_000, // encryption adds a round to the Seal key servers
  );
}

const sessions: Partial<Record<WalrusNetwork, { key: SessionKey; until: number }>> = {};

async function sessionKey(network: WalrusNetwork): Promise<SessionKey> {
  const open = sessions[network];
  if (open && open.until > Date.now()) return open.key;
  const { config, client, keypair } = morseClients(network);
  const key = await SessionKey.create({
    address: keypair.toSuiAddress(),
    packageId: config.originalPackageId ?? config.packageId,
    ttlMin: 10,
    signer: keypair,
    suiClient: client,
  });
  sessions[network] = { key, until: Date.now() + 8 * 60_000 }; // renew before the 10-minute expiry
  return key;
}

/** Decrypt an invoice stored with storeEncrypted, from the network it was stored on. */
export function readEncrypted(ref: { entryId: number; network?: WalrusNetwork }): Promise<Uint8Array> {
  const network = networkOf(ref);
  return retryTransient(async () => {
    const { reader, aggregator } = morseClients(network);
    const pub = publication(network);
    const entry = await reader.getEntry(pub.publicationId, INVOICES, ref.entryId);
    const revision = entry.revisions[entry.draftHead ?? entry.revisions.length - 1];
    if (!revision?.sealId) throw new Error(`Invoice entry ${ref.entryId} is not encrypted`);
    const ciphertext = await aggregator.readBlobRef(revision.blobRef);
    return seal(network).decrypt(ciphertext, { sessionKey: await sessionKey(network), sealId: revision.sealId, publisherCapId: pub.publisherCapId });
  });
}

/** SUI (gas) and WAL (storage) held by this environment's key on one network, in base units (9 decimals). */
export async function walrusBalances(network: WalrusNetwork): Promise<{ address: string; sui: bigint; wal: bigint }> {
  const { client, keypair } = morseClients(network);
  const address = keypair.toSuiAddress();
  const { balances } = await client.core.listBalances({ owner: address });
  const held = (coinType: string) => {
    const wanted = normalizeStructTag(coinType);
    return balances.filter((b) => normalizeStructTag(b.coinType) === wanted).reduce((t, b) => t + BigInt(b.balance), 0n);
  };
  return { address, sui: held("0x2::sui::SUI"), wal: held(WAL_COIN[network]) };
}
