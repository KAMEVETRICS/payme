import type { Metadata } from "next";
import Link from "next/link";
import { PlainPage } from "../plain-page";

export const metadata: Metadata = {
  title: "Terms of use",
  description: "The terms for using Payme, a payables agent that runs on test networks with test tokens.",
};

export default function Terms() {
  return (
    <PlainPage className="legal">
      <p className="eyebrow">TERMS</p>
      <h1>Terms of use</h1>
      <p className="legal-updated">Updated 13 December 2026</p>
      <p className="plain-lead">
        By using Payme you agree to these terms. They&rsquo;re short because Payme is a hackathon project, not a finished product.
      </p>

      <h2>A test service</h2>
      <p>
        Payme&rsquo;s payments run on Arc testnet with test USDC and EURC, which have no real value. Payme itself pays to store
        its records and encrypted invoices on Walrus mainnet.
        Don&rsquo;t send real money, or tokens from a main network, to any Payme wallet or vault: they may be lost for good.
      </p>

      <h2>Your workspace</h2>
      <p>
        You sign in with a code that Circle emails you, so whoever controls your email can get into your workspace. Keep it
        safe. You&rsquo;re responsible for what&rsquo;s done in your workspace, including the supplier rules you sign.
      </p>

      <h2>The agent can be wrong</h2>
      <p>
        Payme&rsquo;s agent reads invoices and decides whether to pay, hold or ask you, within the rules you sign. It can misread
        an invoice or make a poor call. The vault holds it to your signed limits (each supplier&rsquo;s address, budget and
        period, and your overall caps), but within those limits it&rsquo;s your job to check what gets paid. Nothing Payme says
        is financial, legal or tax advice.
      </p>

      <h2>Public records</h2>
      <p>
        Payments and the records behind them are public, and payments on Arc can never be removed. The{" "}
        <Link href="/privacy">privacy policy</Link> explains what they contain and how long they last.
      </p>

      <h2>Fair use</h2>
      <p>
        Don&rsquo;t use Payme to break the law, to send invoices you have no right to send, to flood a business&rsquo;s invoice
        address, or to try to get into the service or anyone else&rsquo;s workspace. Payme may limit or close a workspace that
        does.
      </p>

      <h2>Other services</h2>
      <p>Payme relies on Amazon Web Services, Circle, Resend, Arc, Walrus, Sui, Cloudflare and OpenRouter. Their own terms apply to them, and Payme doesn&rsquo;t control them.</p>

      <h2>No warranty</h2>
      <p>
        Payme is provided as it is, without any warranty. It may change, break or shut down at any time. To the extent the law
        allows, its developer isn&rsquo;t liable for any loss that comes from using it.
      </p>

      <h2>Changes and contact</h2>
      <p>
        If these terms change, the date at the top changes with them. Questions go to the project&rsquo;s{" "}
        <a href="https://github.com/KAMEVETRICS/payme">GitHub page</a>.
      </p>
    </PlainPage>
  );
}
