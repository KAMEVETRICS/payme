import type { MetadataRoute } from "next";
import { SITE_URL } from "../src/web/site.ts";

// Public pages may be crawled; the signed-in workspace and the API may not.
// (The demo stays crawlable so crawlers can see its own noindex tag.)
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/dashboard", "/onboarding"] },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
