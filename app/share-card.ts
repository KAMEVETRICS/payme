// The card shown for shared links; its image is app/opengraph-image.tsx. Next replaces a
// layout's openGraph/twitter fields wholesale when a page sets its own, image included, so
// pages that want their own title build all of it here.
export const CARD_ALT =
  "Payme: supplier invoices, handled by your rules. It pays eligible bills in USDC or EURC on Arc, and every payment carries a public record on Walrus.";

export function shareCard(title: string, description: string) {
  return {
    openGraph: { type: "website" as const, siteName: "Payme", title, description, images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: CARD_ALT }] },
    twitter: { card: "summary_large_image" as const, title, description, images: [{ url: "/twitter-image", alt: CARD_ALT }] },
  };
}
