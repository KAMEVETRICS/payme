// Payme's public address, for links that must be absolute (social cards, sitemap, robots)
// and for sending plain-HTTP visitors to HTTPS. Set SITE_URL when it runs anywhere else.
export const SITE_URL = (process.env.SITE_URL || "https://payme.deplace.space").replace(/\/+$/, "");
