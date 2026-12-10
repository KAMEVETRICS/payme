import type { Metadata } from "next";
import { SITE_URL } from "../src/web/site.ts";
import { shareCard } from "./share-card";
import "./globals.css";

const description = "Payme reads supplier invoices, checks your signed rules, and pays eligible bills in USDC or EURC on Arc. You decide the exceptions.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "Payme | Your payables agent", template: "%s | Payme" },
  description,
  applicationName: "Payme",
  ...shareCard("Payme | Your payables agent", description),
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
