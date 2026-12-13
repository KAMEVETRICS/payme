// Upload an invoice; the agent reads it, decides, and pays if the rules allow.
import { extname } from "node:path";
import { after } from "next/server";
import type { Decision } from "../../../src/agent/checks.ts";
import { processInvoice } from "../../../src/agent/process.ts";
import { HttpError, limit, requireBusiness, route } from "../../../src/web/http.ts";
import { settleWithin } from "../../../src/web/settle-within.ts";
import { DAILY_UPLOADS, saveUpload } from "../../../src/web/uploads.ts";

const ALLOWED = new Set([".pdf", ".png", ".jpg", ".jpeg", ".webp", ".txt"]);
const MAX_BYTES = 10 * 1024 * 1024;
// Reading, deciding, storing the invoice and records on Walrus and paying can pass the tunnel's
// 100 s limit; answer before then and finish afterwards.
const ANSWER_WITHIN_MS = 80_000;

export const POST = route(async (req) => {
  // Check the size before reading the body into memory.
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES + 64 * 1024) throw new HttpError(413, "That file is over 10 MB.");
  const { session, business } = await requireBusiness();
  // Turn away a flood before reading the files; saveUpload keeps the daily limit.
  limit(`upload:${session.uid}`, 60, 60 * 60 * 1000, "uploads");
  const form = await req.formData();
  const file = form.get("invoice");
  if (!(file instanceof File)) throw new HttpError(400, "Choose an invoice file.");
  const ext = extname(file.name).toLowerCase();
  if (!ALLOWED.has(ext)) throw new HttpError(400, "Upload a PDF, an image, or a text file.");
  if (file.size > MAX_BYTES) throw new HttpError(400, "That file is over 10 MB.");

  const path = saveUpload(session.uid, ext, Buffer.from(await file.arrayBuffer()));
  if (!path) throw new HttpError(429, `Payme reads up to ${DAILY_UPLOADS} uploaded invoices a day for each business, and today's are used up. Please try again tomorrow.`);

  let decision: Decision | null = null;
  const work = processInvoice(path, business, { onDecided: (d) => (decision = d) });
  const outcome = await settleWithin(work, ANSWER_WITHIN_MS);
  if (outcome.done) return { decision: outcome.value.decision, payment: outcome.value.payment };
  after(() => work.then(() => undefined, (err) => console.error(`Processing ${path} failed after the upload was answered:`, err)));
  return { decision, pending: true };
});
