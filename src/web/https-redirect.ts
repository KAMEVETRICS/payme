// Visitors reach Payme only through Cloudflare, which says in CF-Visitor whether the visitor
// used http or https. Without this, http://payme... served the site unencrypted on a first
// visit (HSTS only applies once a browser has seen the site over https).
import { SITE_URL } from "./site.ts";

/** The https address to send this request to, or null to serve it as it is. */
export function httpsRedirect(url: string, headers: Headers, site: string = SITE_URL): string | null {
  const visitor = headers.get("cf-visitor");
  if (!visitor) return null; // not through Cloudflare: the scheduler, release checks, local runs
  let scheme: unknown;
  try {
    scheme = (JSON.parse(visitor) as { scheme?: unknown })?.scheme;
  } catch {
    return null;
  }
  if (scheme !== "http") return null;
  // Payme's own address, never the request's Host, so this can't send anyone elsewhere.
  const { pathname, search } = new URL(url);
  return new URL(pathname + search, site).toString();
}
