import type { Metadata } from "next";
import Link from "next/link";
import { PlainPage } from "./plain-page";
import { Icon } from "./ui";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <PlainPage>
      <p className="eyebrow">ERROR 404</p>
      <h1>This page doesn&rsquo;t exist.</h1>
      <p className="plain-lead">The link may be out of date, or the address may have a typo. Checking a payment? Paste its Arc transaction on the verify page.</p>
      <div className="plain-actions">
        <Link className="button-link" href="/">Go to the home page <Icon name="arrow" size={16} /></Link>
        <Link className="button-link secondary" href="/verify">Verify a payment</Link>
      </div>
    </PlainPage>
  );
}
