// The invoice behind a decision, decrypted from Walrus for the signed-in owner of that business
// only. PDFs and images open in the browser; anything else downloads, so a file sent by a
// stranger never runs as a page on our site.
import { businessHistory } from "../../../../src/web/business-history.ts";
import { originalInvoice } from "../../../../src/web/invoice-original.ts";
import { getSession } from "../../../../src/web/session.ts";
import { getBusiness } from "../../../../src/web/store.ts";

const INLINE = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp"]);

export async function GET(req: Request) {
  const session = await getSession();
  if (!session) return new Response("Please sign in.", { status: 401 });
  const business = getBusiness(session.uid);
  if (!business) return new Response("Not found.", { status: 404 });
  const receiptId = new URL(req.url).searchParams.get("receiptId") ?? "";
  const found = await originalInvoice(businessHistory(business).decisions, receiptId);
  if (!found) return new Response("Not found.", { status: 404 });
  const inline = INLINE.has(found.contentType);
  const name = found.name.replace(/[^\w.\- ]/g, "_");
  return new Response(Buffer.from(found.bytes), {
    headers: {
      "Content-Type": inline ? found.contentType : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name}"`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      "Cache-Control": "private, no-store",
      "X-Invoice-Source": found.source, // walrus (decrypted) or local
    },
  });
}
