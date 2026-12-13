import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { DAILY_UPLOADS, saveUpload } from "../../src/web/uploads.ts";

const NOW = Date.parse("2026-12-13T12:00:00Z");
const HOUR = 60 * 60_000;

/** Work in a temporary Payme folder for one test. */
function folder(t: TestContext) {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "payme-uploads-"));
  process.chdir(root);
  t.after(() => {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  });
}
const saved = (ownerId: string) => readdirSync(`data/uploads/${ownerId}`).length;
const upload = (ownerId: string, now: number, text = "an invoice") => saveUpload(ownerId, ".txt", Buffer.from(text), now);

/** Use up a business's uploads, a minute apart from `from`. */
function useUp(ownerId: string, from: number) {
  for (let i = 0; i < DAILY_UPLOADS; i++) assert.ok(upload(ownerId, from + i * 60_000), `upload ${i + 1} is saved`);
}

// Each upload costs a model call and Walrus storage, and anyone who signs in can send them.
describe("the daily limit on uploaded invoices", () => {
  it("is 20 a day", () => assert.equal(DAILY_UPLOADS, 20));

  it("saves uploads up to the limit, then saves no more that day", (t) => {
    folder(t);
    useUp("owner-a", NOW);
    assert.equal(upload("owner-a", NOW + HOUR), null);
    assert.equal(upload("owner-a", NOW + 23 * HOUR), null);
    assert.equal(saved("owner-a"), DAILY_UPLOADS);
  });

  it("makes room again as uploads pass a day old", (t) => {
    folder(t);
    useUp("owner-a", NOW);
    assert.ok(upload("owner-a", NOW + 24 * HOUR), "the first upload is a day old, so one fits");
    assert.equal(upload("owner-a", NOW + 24 * HOUR), null, "the second isn't yet");
  });

  it("is each business's own", (t) => {
    folder(t);
    useUp("owner-a", NOW);
    assert.ok(upload("owner-b", NOW + HOUR));
  });

  it("doesn't count emailed invoices, which are saved in the same folder and have their own limit", (t) => {
    folder(t);
    mkdirSync("data/uploads/owner-a", { recursive: true });
    for (let i = 0; i < DAILY_UPLOADS; i++) writeFileSync(`data/uploads/owner-a/${NOW + i}-0123456789abcdef01234567.pdf`, "emailed");
    assert.ok(upload("owner-a", NOW + HOUR));
  });

  it("keeps uploads that arrive in the same millisecond apart, and counts each", (t) => {
    folder(t);
    const paths = Array.from({ length: DAILY_UPLOADS + 5 }, (_, i) => upload("owner-a", NOW, `invoice ${i}`)).filter((p) => p !== null);
    assert.equal(paths.length, DAILY_UPLOADS);
    assert.deepEqual(paths.map((p) => readFileSync(p, "utf8")), Array.from({ length: DAILY_UPLOADS }, (_, i) => `invoice ${i}`));
  });
});
