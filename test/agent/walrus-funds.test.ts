import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { walrusFundsProblem } from "../../src/web/ops.ts";

const SUI = 1_000_000_000n; // SUI and WAL both have 9 decimals

describe("walrusFundsProblem: when to warn about the Walrus key", () => {
  it("enough SUI and WAL: no warning", () => {
    assert.equal(walrusFundsProblem("testnet", { sui: SUI, wal: SUI }), null);
  });
  it("below 0.2 SUI: warns about gas", () => {
    assert.match(walrusFundsProblem("testnet", { sui: (SUI * 19n) / 100n, wal: SUI })!, /0\.19 SUI/);
  });
  it("below 0.1 WAL: warns about storage", () => {
    assert.match(walrusFundsProblem("testnet", { sui: SUI, wal: (SUI * 5n) / 100n })!, /0\.05 WAL/);
  });
  it("exactly at the limits: no warning", () => {
    assert.equal(walrusFundsProblem("testnet", { sui: (SUI * 2n) / 10n, wal: SUI / 10n }), null);
  });
  it("mainnet warns with about ten paid invoices' storage left: each one costs about 1.2 WAL", () => {
    assert.match(walrusFundsProblem("mainnet", { sui: SUI, wal: 11n * SUI })!, /mainnet.*11 WAL/);
    assert.equal(walrusFundsProblem("mainnet", { sui: SUI, wal: 12n * SUI }), null);
  });
});
