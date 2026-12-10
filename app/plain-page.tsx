import Link from "next/link";
import type { ReactNode } from "react";
import { Brand } from "./ui";

/** One white card with the brand on top and the site's links below: not found, privacy, terms. */
export function PlainPage({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <main className={className ? `plain-page ${className}` : "plain-page"}>
      <Link href="/" className="plain-home" aria-label="Payme home"><Brand /></Link>
      {children}
      <footer className="plain-footer">
        <Link href="/">Home</Link>
        <Link href="/demo">Demo</Link>
        <Link href="/verify">Verify a payment</Link>
        <Link href="/privacy">Privacy</Link>
        <Link href="/terms">Terms</Link>
      </footer>
    </main>
  );
}
