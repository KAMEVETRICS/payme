import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { DAILY_EMAIL_INVOICES, claim, receiveEmail, reclaimStale } from "../../src/web/inbox.ts";
import { mailFor } from "../../src/web/mail.ts";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-10T12:00:00Z");

/** A queue folder with one invoice file in it, claimed `minutesAgo` ago, after `attempts` attempts. */
function queue(suffix: "json" | "working", minutesAgo: number, attempts = 0) {
  const dir = mkdtempSync(join(tmpdir(), "payme-inbox-"));
  const base = join(dir, "a1b2c3");
  writeFileSync(`${base}.${suffix}`, JSON.stringify({ id: "a1b2c3", ownerId: "owner-a", file: "data/uploads/owner-a/1.pdf", source: {}, attempts }));
  const at = new Date(NOW - minutesAgo * MINUTE);
  utimesSync(`${base}.${suffix}`, at, at);
  const attemptsIn = (s: string) => (JSON.parse(readFileSync(`${base}.${s}`, "utf8")) as { attempts: number }).attempts;
  return { dir, base, attemptsIn };
}

describe("the email queue after a runner stops mid-way (a restart, a crash)", () => {
  it("claiming an invoice records when it was claimed, not when it was queued", () => {
    const { base } = queue("json", 120);
    assert.equal(claim(base, new Date(NOW)), true);
    assert.equal(statSync(`${base}.working`).mtimeMs, NOW);
    assert.equal(claim(base, new Date(NOW)), false, "a second runner doesn't get it");
  });

  it("an invoice claimed over half an hour ago goes back in the queue, counted as an attempt", () => {
    const { dir, base, attemptsIn } = queue("working", 31);
    reclaimStale(dir, NOW);
    assert.equal(existsSync(`${base}.working`), false);
    assert.equal(attemptsIn("json"), 1);
  });

  it("one claimed recently is left alone: it may still be running", () => {
    const { dir, base } = queue("working", 5);
    reclaimStale(dir, NOW);
    assert.equal(existsSync(`${base}.working`), true);
    assert.equal(existsSync(`${base}.json`), false);
  });

  it("after its last attempt it is set aside, so an invoice that stops the runner every time can't stop it forever", () => {
    const { dir, base, attemptsIn } = queue("working", 31, 2);
    reclaimStale(dir, NOW);
    assert.equal(attemptsIn("failed"), 3);
    assert.equal(existsSync(`${base}.json`), false);
  });
});

/** A temporary Payme folder with one business, whose inbox key is KEY. */
const KEY = "k3y4owner0a1";
function business(t: TestContext) {
  const previous = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "payme-inbox-cap-"));
  process.chdir(root);
  t.after(() => {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync("data/businesses", { recursive: true });
  writeFileSync("data/businesses/owner-a.json", JSON.stringify({ ownerId: "owner-a", inboxKey: KEY, business: "Test Co" }));
}

let sent = 0;
/** An email to the business with `pdfs` invoice files attached. */
function invoiceEmail(pdfs = 1) {
  const n = ++sent;
  return {
    recipients: [],
    keys: [KEY],
    from: "supplier@example.com",
    subject: `Invoice ${n}`,
    messageId: `<invoice-${n}@example.com>`,
    text: "Please find the invoice attached.",
    spam: false,
    attachments: Array.from({ length: pdfs }, (_, i) => ({ name: `inv-${n}-${i}.pdf`, contentType: "application/pdf", content: Buffer.from(`%PDF-1.4 invoice ${n}-${i}`) })),
  };
}
const queued = () => readdirSync("data/inbox/owner-a").filter((f) => f.endsWith(".json")).length;
const outcomeOf = (subject: string) => mailFor("owner-a").find((m) => m.subject === subject)?.outcome ?? "";

// Each emailed invoice costs a model call and two Walrus writes, and anyone with the address can send them.
describe("the daily limit on emailed invoices", () => {
  it("reads up to the limit, then keeps further emails for the owner without reading them", (t) => {
    business(t);
    for (let i = 0; i < DAILY_EMAIL_INVOICES; i++) assert.deepEqual(receiveEmail(invoiceEmail()), { queued: 1 });
    const over = invoiceEmail();
    assert.deepEqual(receiveEmail(over), { ignored: "over the daily limit of emailed invoices" });
    assert.equal(queued(), DAILY_EMAIL_INVOICES);
    assert.match(outcomeOf(over.subject), new RegExp(`up to ${DAILY_EMAIL_INVOICES} emailed invoices a day`));
  });

  it("an email that would go over has as many of its invoices read as fit, and says so", (t) => {
    business(t);
    for (let i = 0; i < DAILY_EMAIL_INVOICES - 1; i++) receiveEmail(invoiceEmail());
    const three = invoiceEmail(3);
    assert.deepEqual(receiveEmail(three), { queued: 1 });
    assert.equal(queued(), DAILY_EMAIL_INVOICES);
    assert.match(outcomeOf(three.subject), /read 1 of the 3 invoice files/);
  });

  it("invoices that came in more than a day ago don't count", (t) => {
    business(t);
    for (let i = 0; i < DAILY_EMAIL_INVOICES; i++) receiveEmail(invoiceEmail());
    const yesterday = new Date(Date.now() - 25 * 60 * 60_000);
    for (const f of readdirSync("data/inbox/owner-a")) utimesSync(`data/inbox/owner-a/${f}`, yesterday, yesterday);
    assert.deepEqual(receiveEmail(invoiceEmail()), { queued: 1 });
  });
});
