// Payme's storage on Walrus, through Morse (a storage kit for Walrus on Sui).
//
// One Morse publication, two collections:
//   invoices  the invoice files, encrypted with Seal. Only holders of Payme's publisher
//             capability can decrypt them; Payme's server decrypts for the signed-in owner.
//   records   public JSON: the agent's decisions and the record behind every payment.
//             A payment's record ID (its Walrus blob ID) is passed to the vault's pay(),
//             which refuses to pay without one and emits it in Paid.
//
// Env (written by `npm run walrus:setup`; each environment has its own key and publication):
//   MORSE_PRIVATE_KEY       suiprivkey1... key that pays Sui gas and Walrus storage (WAL)
//   MORSE_PUBLICATION_ID    the publication
//   MORSE_PUBLISHER_CAP_ID  the server's write (and decrypt) capability
//   MORSE_EPOCHS            Walrus epochs bought per upload (testnet epoch = 1 day; default 35)
import { randomBytes } from "node:crypto";
import { SessionKey } from "@mysten/seal";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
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
import { blobUrl } from "./walrus-ids.ts";
import { writeOnce } from "./walrus-once.ts";
import { queued } from "./walrus-queue.ts";
import { retryTransient, withChargeMarked } from "./walrus-retry.ts";

export const WALRUS_NETWORK = "testnet" as const;
// Blobs are written through Walrus's upload relay, not straight to the storage nodes. Checked
// 2026-12-10: 26 of the 99 testnet nodes couldn't be reached from Node's fetch (expired or
// self-signed TLS certificates, hostnames that no longer resolve, nodes down), so direct
// writes never reached the two-thirds quorum. The relay writes to the nodes from its side.
// Its tip is a fixed 105 MIST per blob; the cap makes a sudden price rise fail loudly.
const UPLOAD_RELAY = { host: "https://upload-relay.testnet.walrus.space", sendTip: { max: 10_000 } };
export const INVOICES = "invoices";
export const RECORDS = "records";

/** Where something Payme stored on Walrus lives. */
export type StoredRef = {
  blobId: string; // Walrus content ID (43-char URL-safe base64); a record's blobId is what goes on chain
  blobObjectId: string; // Sui object that certifies the blob
  entryId: number; // Morse entry in its collection
  suiTx: string; // Sui transaction that certified the blob and added the entry
  url: string; // public read link (for encrypted invoices this serves ciphertext)
};

export { blobUrl, suiTxUrl, WALRUS_AGGREGATOR } from "./walrus-ids.ts";

export function walrusConfigured(): boolean {
  return Boolean(process.env.MORSE_PRIVATE_KEY && process.env.MORSE_PUBLICATION_ID && process.env.MORSE_PUBLISHER_CAP_ID);
}

type Clients = ReturnType<typeof makeClients>;
let clients: Clients | null = null;

function makeClients(privateKey: string) {
  const config = morseConfig({ network: WALRUS_NETWORK });
  const client = new SuiGrpcClient({ network: WALRUS_NETWORK, baseUrl: config.rpcUrl });
  const keypair = Ed25519Keypair.fromSecretKey(privateKey);
  return {
    config,
    client,
    keypair,
    adapter: KeypairAdapter.fromSecretKey(privateKey, client),
    walrus: DefaultWalrusWriteAdapter.fromConfig({ network: WALRUS_NETWORK, suiClient: client, uploadRelay: UPLOAD_RELAY }, keypair),
    seal: DefaultSealAdapter.fromMorseConfig(config, {}, client),
    reader: RpcPublicationReader.fromMorseConfig(config, client),
    aggregator: HttpAggregatorReadAdapter.fromMorseConfig(config, client),
  };
}

/** Sui/Morse clients for this environment's key, created once. */
export function morseClients(): Clients {
  const key = process.env.MORSE_PRIVATE_KEY;
  if (!key) throw new Error("MORSE_PRIVATE_KEY is not set (run `npm run walrus:setup`)");
  return (clients ??= makeClients(key));
}

function publication() {
  const id = process.env.MORSE_PUBLICATION_ID;
  const cap = process.env.MORSE_PUBLISHER_CAP_ID;
  if (!id || !cap) throw new Error("Morse publication is not set up (run `npm run walrus:setup`)");
  return { publicationId: toPublicationId(id), publisherCapId: toPublisherCapId(cap) };
}

// Morse only accepts deletable blobs (entry::EBlobNotDeletable). Deleting a record can't change
// it: the blob ID on chain is its content hash, so a deleted record shows as missing on /verify.
const upload = () => ({ epochs: Number(process.env.MORSE_EPOCHS || 35), deletable: true });
// Entry names only need to be readable and unique; the suffix keeps retries from colliding.
const entryName = (name: string) => `${name}-${Date.now().toString(36)}`.slice(0, 120);

function toRef(entry: AddEntryFromBytesResult): StoredRef {
  const blobId = String(entry.blobId);
  return { blobId, blobObjectId: String(entry.blobObjectId), entryId: entry.entryId, suiTx: entry.digest, url: blobUrl(blobId) };
}

/**
 * Store a public JSON record. Its blobId is what a payment carries on chain. With a `key`,
 * a record already stored under that key is returned instead, even one whose write finished
 * after an earlier caller had given up on it.
 */
export function storePublic(name: string, doc: object, key?: string): Promise<StoredRef> {
  const bytes = new TextEncoder().encode(JSON.stringify(doc, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  const write = () =>
    retryTransient(() =>
      withChargeMarked(async (onProgress) => {
        const { config, adapter, walrus } = morseClients();
        const entry = await addEntryFromBytes(adapter, config, {
          walrus,
          ...publication(),
          collectionName: RECORDS,
          name: entryName(name),
          bytes,
          contentType: "application/json",
          upload: upload(),
          onProgress,
        });
        return toRef(entry);
      }),
    );
  return queued(() => (key ? writeOnce(key, write) : write()));
}

/** Store a file encrypted with Seal (publisher policy): readable only through Payme's capability. */
export function storeEncrypted(name: string, bytes: Uint8Array, contentType: string): Promise<StoredRef & { sealId: string }> {
  return queued(
    () =>
      retryTransient(() =>
        withChargeMarked(async (onProgress) => {
          const { config, adapter, walrus, seal } = morseClients();
          const pub = publication();
          const sealId = buildPublisherSealId(pub.publicationId, new Uint8Array(randomBytes(16)));
          const entry = await addEncryptedEntryFromBytes(adapter, config, {
            walrus,
            seal,
            ...pub,
            collectionName: INVOICES,
            name: entryName(name),
            plaintext: bytes,
            contentType,
            sealId,
            upload: upload(),
            onProgress,
          });
          return { ...toRef(entry), sealId: Buffer.from(sealId).toString("hex") };
        }),
      ),
    120_000, // encryption adds a round to the Seal key servers
  );
}

let session: { key: SessionKey; until: number } | null = null;

async function sessionKey(): Promise<SessionKey> {
  if (session && session.until > Date.now()) return session.key;
  const { config, client, keypair } = morseClients();
  const key = await SessionKey.create({
    address: keypair.toSuiAddress(),
    packageId: config.originalPackageId ?? config.packageId,
    ttlMin: 10,
    signer: keypair,
    suiClient: client,
  });
  session = { key, until: Date.now() + 8 * 60_000 }; // renew before the 10-minute expiry
  return key;
}

/** Decrypt an invoice stored with storeEncrypted. */
export function readEncrypted(ref: { entryId: number }): Promise<Uint8Array> {
  return retryTransient(async () => {
    const { reader, aggregator, seal } = morseClients();
    const pub = publication();
    const entry = await reader.getEntry(pub.publicationId, INVOICES, ref.entryId);
    const revision = entry.revisions[entry.draftHead ?? entry.revisions.length - 1];
    if (!revision?.sealId) throw new Error(`Invoice entry ${ref.entryId} is not encrypted`);
    const ciphertext = await aggregator.readBlobRef(revision.blobRef);
    return seal.decrypt(ciphertext, { sessionKey: await sessionKey(), sealId: revision.sealId, publisherCapId: pub.publisherCapId });
  });
}

/** SUI (gas) and WAL (storage) held by this environment's key, in base units (9 decimals). */
export async function walrusBalances(): Promise<{ address: string; sui: bigint; wal: bigint }> {
  const { client, keypair } = morseClients();
  const address = keypair.toSuiAddress();
  const { balances } = await client.core.listBalances({ owner: address });
  const sum = (suffix: string) => balances.filter((b) => b.coinType.endsWith(suffix)).reduce((t, b) => t + BigInt(b.balance), 0n);
  return { address, sui: sum("::sui::SUI"), wal: sum("::wal::WAL") };
}
