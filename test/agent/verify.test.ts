import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, type Address, type Hex } from "viem";
import { USDC } from "../../src/arc.ts";
import { classifyPaidLogs, compareRecord, deployedVaults, pastedTx, shownDecision, type PaidFacts } from "../../src/web/verify.ts";

const vault: Address = getAddress("0x00000000000000000000000000000000000000aa");
const stranger: Address = getAddress("0x00000000000000000000000000000000000000cc");
const payee: Address = getAddress("0x00000000000000000000000000000000000000bb");
const invoiceId: Hex = `0x${"cd".repeat(32)}`;
const record: Hex = "0x000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

const v4 = parseAbi(["event Paid(uint256 indexed ruleId, bytes32 indexed invoiceId, address indexed payee, address token, uint256 amount, uint256 periodIndex, bytes32 record)"]);
const v3 = parseAbi(["event Paid(uint256 indexed ruleId, bytes32 indexed invoiceId, address indexed payee, address token, uint256 amount, uint256 periodIndex)"]);

function v4Log(address: Address) {
  return {
    address,
    topics: encodeEventTopics({ abi: v4, eventName: "Paid", args: { ruleId: 2n, invoiceId, payee } }) as [Hex, ...Hex[]],
    data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }], [USDC, 2_000_000n, 0n, record]),
  };
}
function v3Log(address: Address) {
  return {
    address,
    topics: encodeEventTopics({ abi: v3, eventName: "Paid", args: { ruleId: 2n, invoiceId, payee } }) as [Hex, ...Hex[]],
    data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "uint256" }], [USDC, 2_000_000n, 0n]),
  };
}
const otherLog = { address: vault, topics: [`0x${"11".repeat(32)}`] as [Hex], data: "0x" as Hex };

const chain: PaidFacts = { vault, ruleId: 2, invoiceId, payee, token: USDC, amount: 2_000_000n, periodIndex: 0n, record };
const matching = { vault: vault.toLowerCase(), ruleId: 2, invoiceId, payee: payee.toLowerCase(), token: USDC, amount: "2000000" };

describe("classifyPaidLogs: is this transaction a Payme payment with a record?", () => {
  const trusted = new Set([vault.toLowerCase()]);
  const agent: Address = getAddress("0x00000000000000000000000000000000000000ad");
  const byAgent = { from: agent, agents: new Set([agent.toLowerCase()]) };

  it("no Paid event at all: not found", () => {
    assert.deepEqual(classifyPaidLogs([otherLog], trusted, byAgent), { kind: "not-found" });
    assert.deepEqual(classifyPaidLogs([], trusted, byAgent), { kind: "not-found" });
  });

  it("a Paid event from a contract Payme didn't create: not a Payme payment", () => {
    assert.deepEqual(classifyPaidLogs([v4Log(stranger)], trusted, byAgent), { kind: "not-payme" });
    assert.deepEqual(classifyPaidLogs([v3Log(stranger)], trusted, byAgent), { kind: "not-payme" });
  });

  it("a Payme vault's payment from before records existed", () => {
    assert.deepEqual(classifyPaidLogs([v3Log(vault)], trusted, byAgent), { kind: "before-records" });
  });

  it("a v4 payment from a Payme vault that Payme's agent didn't send: not vouched for", () => {
    // The vault's owner can make any address its agent and pay with a record they wrote.
    assert.deepEqual(classifyPaidLogs([v4Log(vault)], trusted, { ...byAgent, from: stranger }), { kind: "not-agent" });
  });

  it("a v4 payment from a Payme vault yields the on-chain facts, record included", () => {
    assert.deepEqual(classifyPaidLogs([otherLog, v4Log(vault)], trusted, byAgent), { kind: "payment", chain });
  });
});

describe("compareRecord: does the Walrus record describe this payment?", () => {
  it("every field agrees (addresses compared without case)", () => {
    assert.deepEqual(compareRecord(chain, matching), { vault: true, payee: true, token: true, amount: true, invoiceId: true });
  });

  it("an amount off by one base unit is a mismatch", () => {
    assert.equal(compareRecord(chain, { ...matching, amount: "2000001" }).amount, false);
  });

  it("a record from another vault is a mismatch even if the rest agrees", () => {
    assert.equal(compareRecord(chain, { ...matching, vault: stranger }).vault, false);
  });

  it("a record that is missing fields or isn't an object matches nothing", () => {
    const none = { vault: false, payee: false, token: false, amount: false, invoiceId: false };
    assert.deepEqual(compareRecord(chain, {}), none);
    assert.deepEqual(compareRecord(chain, null), none);
    assert.deepEqual(compareRecord(chain, "not json"), none);
    assert.deepEqual(compareRecord(chain, { ...matching, amount: 2_000_000 }).amount, false);
  });
});

describe("pastedTx: the hash typed into /verify's form", () => {
  it("takes the first when the query repeats tx (?tx=a&tx=b), instead of crashing the page", () => {
    assert.equal(pastedTx(["  0xaa ", "0xbb"]), "0xaa");
  });

  it("trims a single value, and has nothing for an empty or missing one", () => {
    assert.equal(pastedTx(" 0xaa\n"), "0xaa");
    assert.equal(pastedTx("   "), "");
    assert.equal(pastedTx(undefined), "");
    assert.equal(pastedTx([]), "");
  });
});

describe("deployedVaults: the vaults a deployment record vouches for", () => {
  // A redeploy lists only the vault it just created. Earlier ones move to previousVaults, and
  // their payments are still Payme's.
  it("includes the vaults earlier deployments created, with their agents", () => {
    const record = {
      vaults: [{ address: "0x00000000000000000000000000000000000000a4", agent: "0x00000000000000000000000000000000000000e4" }],
      previousVaults: [{ address: "0x00000000000000000000000000000000000000a3", agent: "0x00000000000000000000000000000000000000e3" }],
    };
    assert.deepEqual(
      deployedVaults(record).map((v) => v.address),
      ["0x00000000000000000000000000000000000000a4", "0x00000000000000000000000000000000000000a3"],
    );
    assert.deepEqual(deployedVaults(record).map((v) => v.agent), ["0x00000000000000000000000000000000000000e4", "0x00000000000000000000000000000000000000e3"]);
  });

  it("copes with a record that has neither list", () => {
    assert.deepEqual(deployedVaults({}), []);
  });
});

describe("shownDecision: what /verify shows of a decision record", () => {
  // A record written before supplier names and invoice numbers were kept private.
  const old = {
    schema: "payme.decision/1",
    invoice: { supplierName: "Adebayo Fabrics Ltd", invoiceNumber: "INV-1001", dueDate: "2026-12-12", currency: "USD", total: "1.20" },
    supplier: "Adebayo Fabrics",
    checks: [
      { id: "supplier", ok: true, detail: "Matched Adebayo Fabrics by address." },
      { id: "notPaid", ok: true, detail: "Not paid before." },
    ],
    decision: { action: "pay", reason: "Paying Adebayo Fabrics Ltd 1.20 USDC for invoice INV-1001 under the agreed weekly fabric terms.", holdUntil: null },
  };

  it("shows no supplier name or invoice number, even from an older record", () => {
    const shown = shownDecision(old)!;
    assert.doesNotMatch(JSON.stringify(shown), /Adebayo|INV-1001|fabric/i);
    assert.equal(shown.heading, "Invoice for 1.20 USD, due 2026-12-12");
    assert.equal(shown.reason, "Every check passed, so Payme pays it now.");
    assert.deepEqual(shown.checks, [
      { ok: true, detail: "Matched the supplier by address." },
      { ok: true, detail: "Not paid before." },
    ]);
  });

  it("shows a current record's reason as written", () => {
    const current = { ...old, schema: "payme.decision/2", decision: { action: "hold", reason: "Every check passed. Payme holds it until 2026-12-30 and pays it then.", holdUntil: "2026-12-30" } };
    assert.equal(shownDecision(current)!.reason, current.decision.reason);
  });

  it("has nothing to show without a record", () => assert.equal(shownDecision(null), null));
});
