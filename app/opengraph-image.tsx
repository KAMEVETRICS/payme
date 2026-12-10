// The card shown when a Payme link is shared (X, Discord, Slack, the submission form).
// Built once at build time, in Geist, the font next/og ships with.
import { ImageResponse } from "next/og";
import { SITE_URL } from "../src/web/site.ts";
import { CARD_ALT } from "./share-card";

export const alt = CARD_ALT;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="21" fill="#2c65ff"/><path d="M22 18v32" stroke="#fff" stroke-width="7" stroke-linecap="round"/><circle cx="33" cy="28.5" r="10.5" fill="none" stroke="#fff" stroke-width="7"/><circle cx="49" cy="49" r="4.5" fill="#b9ceff"/></svg>';
const markSrc = `data:image/svg+xml;base64,${Buffer.from(MARK).toString("base64")}`;

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#f6f8fc", padding: "64px 80px", color: "#181c26" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <img src={markSrc} width={64} height={64} alt="" />
          <div style={{ display: "flex", fontSize: 44, letterSpacing: -2 }}>
            Payme<span style={{ color: "#2c65ff" }}>.</span>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 22, letterSpacing: 3, color: "#1f55e6" }}>
            <div style={{ width: 10, height: 10, borderRadius: 5, background: "#2c65ff" }} />
            YOUR PAYABLES AGENT
          </div>
          <div style={{ display: "flex", fontSize: 76, lineHeight: 1.06, letterSpacing: -3.5, marginTop: 20, maxWidth: 1000 }}>
            Supplier invoices, handled by your rules.
          </div>
          <div style={{ display: "flex", fontSize: 28, lineHeight: 1.45, color: "#4a5263", marginTop: 24, maxWidth: 1040 }}>
            Payme reads invoices, checks your signed rules and pays eligible bills on Arc. Every payment carries its record on Walrus.
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 22, color: "#5f6b80" }}>
          <div style={{ display: "flex" }}>Arc · Walrus · Circle Wallets · testnet</div>
          <div style={{ display: "flex" }}>{new URL(SITE_URL).host}</div>
        </div>
      </div>
    ),
    size,
  );
}
