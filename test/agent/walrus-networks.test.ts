// Everything Payme stores on Walrus goes to one network, and what was stored before a move stays
// where it was. These tests pin which network is written to, which key servers lock invoices
// there, and that older files are still found.
import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { blobUrl, networkOf, suiTxUrl, walrusNetwork, walruscanUrl } from "../../src/walrus-ids.ts";
import { sealServers, signingKey, walrusConfigured } from "../../src/walrus.ts";
import { fetchRecord } from "../../src/web/verify.ts";

const ID = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

/** Runs each test with only these settings, then puts the environment back. */
function withEnv(names: readonly string[]) {
  const before = names.map((n) => process.env[n]);
  beforeEach(() => names.forEach((n) => delete process.env[n]));
  afterEach(() => {
    names.forEach((n, i) => {
      if (before[i] === undefined) delete process.env[n];
      else process.env[n] = before[i];
    });
  });
}

describe("walrusNetwork: where new files are written", () => {
  withEnv(["WALRUS_NETWORK"]);

  it("is testnet unless mainnet is chosen, so real WAL is never spent by default", () => {
    assert.equal(walrusNetwork(), "testnet");
    process.env.WALRUS_NETWORK = "";
    assert.equal(walrusNetwork(), "testnet");
    process.env.WALRUS_NETWORK = "mainnet";
    assert.equal(walrusNetwork(), "mainnet");
  });

  it("refuses a misspelt network instead of quietly using testnet", () => {
    process.env.WALRUS_NETWORK = "main-net";
    assert.throws(() => walrusNetwork(), /WALRUS_NETWORK/);
  });
});

describe("networkOf: where a stored file is", () => {
  it("is what the ref says, and testnet for refs saved before they said", () => {
    assert.equal(networkOf({ network: "mainnet" }), "mainnet");
    assert.equal(networkOf({ network: "testnet" }), "testnet");
    assert.equal(networkOf({}), "testnet");
  });
});

describe("walrusConfigured: the network being written to must be set up", () => {
  withEnv(["WALRUS_NETWORK", "MORSE_PRIVATE_KEY", "MORSE_PUBLICATION_ID", "MORSE_PUBLISHER_CAP_ID", "MORSE_MAINNET_PRIVATE_KEY", "MORSE_MAINNET_PUBLICATION_ID", "MORSE_MAINNET_PUBLISHER_CAP_ID"]);

  it("a testnet publication doesn't count on mainnet", () => {
    Object.assign(process.env, { MORSE_PRIVATE_KEY: "k", MORSE_PUBLICATION_ID: "0x1", MORSE_PUBLISHER_CAP_ID: "0x2" });
    assert.equal(walrusConfigured(), true);
    process.env.WALRUS_NETWORK = "mainnet";
    assert.equal(walrusConfigured(), false);
  });
  it("mainnet works with a wallet of its own and nothing set up on testnet", () => {
    Object.assign(process.env, { WALRUS_NETWORK: "mainnet", MORSE_MAINNET_PRIVATE_KEY: "k", MORSE_MAINNET_PUBLICATION_ID: "0x1", MORSE_MAINNET_PUBLISHER_CAP_ID: "0x2" });
    assert.equal(walrusConfigured(), true);
  });
  it("no key: not set up", () => {
    Object.assign(process.env, { MORSE_PUBLICATION_ID: "0x1", MORSE_PUBLISHER_CAP_ID: "0x2" });
    assert.equal(walrusConfigured(), false);
  });
});

describe("sealServers: who locks and unlocks invoices on each network", () => {
  withEnv(["SEAL_MAINNET_KEY_SERVER"]);

  it("mainnet uses Payme's own key server", () => {
    process.env.SEAL_MAINNET_KEY_SERVER = "0xabc";
    assert.deepEqual(sealServers("mainnet"), { serverConfigs: [{ objectId: "0xabc", weight: 1 }] });
  });
  it("mainnet without one fails before anything is stored, never falling back to testnet's", () => {
    assert.throws(() => sealServers("mainnet"), /SEAL_MAINNET_KEY_SERVER/);
  });
  it("testnet keeps Morse's default servers, so invoices locked there still open", () => {
    process.env.SEAL_MAINNET_KEY_SERVER = "0xabc";
    assert.deepEqual(sealServers("testnet"), {});
  });
});

describe("Walrus links point at the network that holds the blob", () => {
  it("mainnet", () => {
    assert.equal(blobUrl(ID, "mainnet"), `https://aggregator.walrus-mainnet.walrus.space/v1/blobs/${ID}`);
    assert.equal(walruscanUrl(ID, "mainnet"), `https://walruscan.com/mainnet/blob/${ID}`);
    assert.equal(suiTxUrl("abc", "mainnet"), "https://suiscan.xyz/mainnet/tx/abc");
  });
  it("testnet", () => {
    assert.equal(blobUrl(ID, "testnet"), `https://aggregator.walrus-testnet.walrus.space/v1/blobs/${ID}`);
    assert.equal(walruscanUrl(ID, "testnet"), `https://walruscan.com/testnet/blob/${ID}`);
  });
});

describe("fetchRecord: finds a record on whichever network holds it", () => {
  const doc = { schema: "payme.payment/1" };
  const heldBy = (...networks: string[]) => async (url: string) => (networks.some((n) => url.includes(`walrus-${n}.`)) ? doc : null);

  it("a record on mainnet", async () => {
    assert.deepEqual(await fetchRecord(ID, heldBy("mainnet")), { doc, network: "mainnet" });
  });
  it("a record from before the move, on testnet only", async () => {
    assert.deepEqual(await fetchRecord(ID, heldBy("testnet")), { doc, network: "testnet" });
  });
  it("on neither network: null", async () => {
    assert.equal(await fetchRecord(ID, heldBy()), null);
  });
  it("on both: mainnet, whose copy lasts, even when testnet answers first", async () => {
    const read = async (url: string) => {
      if (url.includes("walrus-mainnet.")) await delay(20);
      return doc;
    };
    assert.deepEqual(await fetchRecord(ID, read), { doc, network: "mainnet" });
  });
  it("doesn't wait long for a mainnet that isn't answering", async () => {
    const read = (url: string) => (url.includes("walrus-mainnet.") ? new Promise<null>(() => {}) : Promise.resolve(doc));
    assert.deepEqual(await fetchRecord(ID, read, 10), { doc, network: "testnet" });
  });
});

describe("signingKey: which Sui wallet pays on each network", () => {
  withEnv(["MORSE_PRIVATE_KEY", "MORSE_MAINNET_PRIVATE_KEY"]);

  it("mainnet can have a wallet of its own, and testnet never uses it", () => {
    process.env.MORSE_PRIVATE_KEY = "testnet-key";
    process.env.MORSE_MAINNET_PRIVATE_KEY = "mainnet-key";
    assert.equal(signingKey("mainnet"), "mainnet-key");
    assert.equal(signingKey("testnet"), "testnet-key");
  });
  it("one wallet covers both networks when mainnet has none of its own", () => {
    process.env.MORSE_PRIVATE_KEY = "testnet-key";
    process.env.MORSE_MAINNET_PRIVATE_KEY = "";
    assert.equal(signingKey("mainnet"), "testnet-key");
  });
  it("testnet doesn't fall back to the mainnet wallet", () => {
    process.env.MORSE_PRIVATE_KEY = "";
    process.env.MORSE_MAINNET_PRIVATE_KEY = "mainnet-key";
    assert.throws(() => signingKey("testnet"), /MORSE_PRIVATE_KEY/);
  });
});
