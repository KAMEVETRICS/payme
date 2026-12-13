import type { Metadata } from "next";
import { PlainPage } from "../plain-page";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "What Payme keeps about you and your business, who else handles it, and what becomes public on Arc and Walrus.",
};

const GITHUB = "https://github.com/KAMEVETRICS/payme";

export default function Privacy() {
  return (
    <PlainPage className="legal">
      <p className="eyebrow">PRIVACY</p>
      <h1>Privacy policy</h1>
      <p className="legal-updated">Updated 13 December 2026</p>
      <p className="plain-lead">
        Payme is a payables agent built for the Arc + Walrus Challenge. Payments run on Arc testnet and move test tokens
        only. Public records and encrypted invoice files are stored on Walrus mainnet. Its developer runs it and can be
        reached through the project&rsquo;s <a href={GITHUB}>GitHub page</a>. This page says what Payme keeps, who else handles it, and what becomes public.
      </p>

      <h2>What Payme keeps</h2>
      <ul>
        <li>Your sign-in: the email address you sign in with and the user ID Circle gives you.</li>
        <li>Your business: its name, your wallet and vault addresses, your Payme invoice address, and your suppliers as you set them up (each one&rsquo;s name, wallet address and agreed terms).</li>
        <li>Invoices: the files you upload or your suppliers email to your Payme address, what the agent read from them, its decisions, and every approval, payment or refusal.</li>
        <li>Email sent to your Payme address: sender, recipients, subject, text and attachments, so you can read them in your workspace.</li>
        <li>Your chat with the agent: your messages and its replies.</li>
      </ul>
      <p>
        All of this lives on one server Payme rents from Amazon Web Services in the United States, for as long as your workspace
        exists. Its backups stay on that server. To track down a problem, the developer may copy it to their own computer.
      </p>

      <h2>Who else handles it</h2>
      <ul>
        <li>Circle runs sign-in and the wallets. Your email address goes to Circle, which emails you each sign-in code through Resend, an email delivery service.</li>
        <li>OpenRouter sends your invoice files and chat messages to the AI model Payme uses, at a company that hosts it. The model reads the invoices, drafts the agent&rsquo;s decisions and answers you in chat.</li>
        <li>Cloudflare carries every visit to Payme, and receives the email sent to your Payme address before Payme does.</li>
        <li>Walrus stores the public records and the encrypted invoice files, as described below.</li>
      </ul>
      <p>Payme has no advertising and no analytics, and it doesn&rsquo;t sell or share your data with anyone else. Each of these services has its own privacy policy for what it holds.</p>

      <h2>What becomes public</h2>
      <p>Read this part carefully. Records on Arc are permanent, and anyone can copy a Walrus record while it&rsquo;s stored, so treat all of this as public for good.</p>
      <ul>
        <li>Your vault, its supplier rules and its payments live on the Arc blockchain. Anyone can see your vault&rsquo;s address; each rule&rsquo;s supplier wallet, token, budget and period; and each payment&rsquo;s supplier wallet, token and amount, with the IDs of its invoice and record.</li>
        <li>Every invoice Payme reads gets a decision record on Walrus, a public storage network, and every payment gets a payment record. Anyone can read them for as long as Payme pays Walrus to store them. They hold your vault&rsquo;s address, how and when the invoice arrived, the supplier&rsquo;s wallet address, the invoice&rsquo;s dates, currency and total, the checks Payme ran, and the agent&rsquo;s decision with a reason in Payme&rsquo;s own words. They don&rsquo;t hold your business&rsquo;s name, the supplier&rsquo;s name, the invoice number, any email address, or the invoice file. Records made before 11 December 2026 also hold the supplier&rsquo;s name, the invoice number and the agent&rsquo;s own reason.</li>
        <li>The invoice file goes on Walrus too, encrypted with Seal so that only Payme can open it, to show it to you. Payme runs the key server that unlocks it. The encrypted copy is public; its contents aren&rsquo;t.</li>
      </ul>

      <h2>Cookies and browser storage</h2>
      <p>
        Payme sets one cookie, when you sign in, to keep you signed in for up to seven days. Your browser also keeps a device ID
        that Circle&rsquo;s sign-in needs and, until you close the tab, the Circle token that lets you approve and sign. Circle&rsquo;s
        sign-in and signing windows come from Circle, under its own policy. Payme can&rsquo;t work without these, which is why
        there&rsquo;s no cookie banner. It uses no tracking or advertising cookies.
      </p>

      <h2>Security</h2>
      <p>Payme is served only over HTTPS, and scripts on the page can&rsquo;t read its sign-in cookie. Invoice files on Walrus are encrypted. Only the developer can log in to the server.</p>

      <h2>Your choices</h2>
      <p>
        You can ask for a copy of what Payme keeps about you, ask for it to be corrected, or have your workspace and its files
        deleted from Payme&rsquo;s server. Records on Arc can&rsquo;t be deleted. Payme can delete its records on Walrus, but not
        copies anyone has already made. To ask, open an issue on{" "}
        <a href={GITHUB}>GitHub</a> saying you have a privacy request, without personal details, and the developer will reply
        with a private way to continue.
      </p>

      <h2>Children</h2>
      <p>Payme is for businesses and isn&rsquo;t meant for anyone under 18.</p>

      <h2>Changes</h2>
      <p>If this policy changes, the date at the top changes with it.</p>
    </PlainPage>
  );
}
