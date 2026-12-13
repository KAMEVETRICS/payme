// Invoices uploaded on the dashboard: where they are saved, and how many a business can send in a day.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";

// Each upload costs a model call and, paid or not, storage on Walrus for the invoice and the
// decision, and anyone who signs in can send them.
export const DAILY_UPLOADS = 20;
const DAY_MS = 24 * 60 * 60_000;

/**
 * Save an uploaded invoice and return its path, or null if the business has used up its uploads
 * for the day. The saved files are the count, so a restart doesn't reset it; and checking and
 * saving happen in one step, so uploads sent together can't all pass the check first.
 */
export function saveUpload(ownerId: string, ext: string, content: Buffer, now = Date.now()): string | null {
  const dir = `data/uploads/${ownerId}`;
  mkdirSync(dir, { recursive: true });
  // Uploads are <time>.<ext>. Emailed invoices, saved here as <time>-<id>.<ext>, have their own limit.
  const times = readdirSync(dir).flatMap((name) => /^(\d+)\.\w+$/.exec(name)?.[1] ?? []).map(Number);
  if (times.filter((time) => now - time < DAY_MS).length >= DAILY_UPLOADS) return null;
  let time = now;
  while (times.includes(time)) time++;
  const path = `${dir}/${time}${ext}`;
  writeFileSync(path, content);
  return path;
}
