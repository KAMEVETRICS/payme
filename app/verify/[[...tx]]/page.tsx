// Public: verify any Payme payment from its Arc transaction. No sign-in. The page reads the
// vault's Paid event, fetches the Walrus record it points to and shows whether they agree.
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { formatUnits, type Hex } from "viem";
import { explorer, tokenSymbol } from "../../../src/arc.ts";
import { blobUrl, walrusNetwork, walruscanUrl, type WalrusNetwork } from "../../../src/walrus-ids.ts";
import { pastedTx, shownDecision, verifyPayment, type Matches, type Verification } from "../../../src/web/verify.ts";
import { shareCard } from "../../share-card";
import { Brand } from "../../ui";
import { FileCheck } from "../file-check";
import "../verify.css";

const verifyDescription = "Check any Payme payment on Arc against its public record on Walrus: who was paid, how much, and why.";
export const metadata: Metadata = {
  title: "Verify a payment",
  description: verifyDescription,
  ...shareCard("Verify a payment | Payme", verifyDescription),
};

const TX = /^0x[0-9a-fA-F]{64}$/;

const AUTHORISED: Record<string, string> = {
  agent: "Payme's agent, within a supplier rule the owner signed",
  scheduler: "Payme's scheduler, when a held invoice came due and passed its checks again",
  "owner-approval": "The business owner, who approved this invoice and signed for it",
};

export default async function VerifyPage({
  params,
  searchParams,
}: {
  params: Promise<{ tx?: string[] }>;
  searchParams: Promise<{ tx?: string | string[] }>;
}) {
  const [{ tx: path = [] }, query] = await Promise.all([params, searchParams]);
  const pasted = pastedTx(query.tx);
  if (pasted) redirect(`/verify/${encodeURIComponent(pasted)}`);
  const tx = path[0];

  return (
    <main className="verify-page">
      <header className="verify-header">
        <Link href="/" aria-label="Payme home"><Brand /></Link>
      </header>
      <section className="verify-intro">
        <p className="eyebrow">PUBLIC VERIFICATION</p>
        <h1>Check why a payment was made.</h1>
        <p className="muted">
          Every payment a Payme vault makes on Arc carries the ID of a record stored on Walrus. The vault refuses to pay without
          one. Paste an Arc transaction to fetch its record and compare it with what happened on chain.
        </p>
        <form action="/verify" method="get" className="verify-form">
          <input name="tx" placeholder="0x… Arc transaction hash" defaultValue={tx ?? ""} aria-label="Arc transaction hash" spellCheck={false} />
          <button type="submit">Verify</button>
        </form>
      </section>
      {tx && (TX.test(tx) ? <Result txHash={tx as Hex} /> : <p className="card error">That isn&apos;t an Arc transaction hash (0x followed by 64 hex characters).</p>)}
    </main>
  );
}

async function Result({ txHash }: { txHash: Hex }) {
  let v: Verification;
  try {
    v = await verifyPayment(txHash);
  } catch {
    return <p className="card error">Couldn&apos;t reach Arc testnet just now. Please try again in a moment.</p>;
  }
  const arcLink = (
    <a href={`${explorer}/tx/${txHash}`} target="_blank" rel="noreferrer">
      See the transaction on Arc
    </a>
  );
  if (v.kind !== "payment") {
    if (v.kind === "not-found") return <div className="card"><strong>No payment found.</strong><p className="muted">Arc testnet returned no successful Payme payment for this transaction. Arc&apos;s public node may not look up older transactions, so a payment from months ago can show here too. {arcLink}</p></div>;
    if (v.kind === "not-payme") return <div className="card"><strong>Not a Payme payment.</strong><p className="muted">This transaction emitted a payment event, but not from a vault Payme created, so there is nothing to verify here. {arcLink}</p></div>;
    if (v.kind === "not-agent") return <div className="card"><strong>Not sent by Payme&apos;s agent.</strong><p className="muted">This payment came from a vault Payme created, but Payme&apos;s agent didn&apos;t send it. A vault&apos;s owner can choose who may pay from it, so Payme can&apos;t vouch for this payment or the record it points to. {arcLink}</p></div>;
    return <div className="card"><strong>A Payme payment from before records existed.</strong><p className="muted">Vaults made before December 2026 didn&apos;t carry Walrus records. {arcLink}</p></div>;
  }

  const { chain, record, matches, decision } = v;
  const symbol = tokenSymbol(chain.token) ?? "tokens";
  const amount = `${formatUnits(chain.amount, 6)} ${symbol}`;
  const allMatch = matches && Object.values(matches).every(Boolean);
  const shown = shownDecision(decision);
  const checks = shown?.checks ?? [];
  const network = v.recordNetwork ?? walrusNetwork();
  const invoiceNetwork: WalrusNetwork = record?.invoiceNetwork === "mainnet" ? "mainnet" : "testnet"; // unstated before December 12, 2026: testnet

  return (
    <section className="verify-result">
      <div className={`card verdict ${!record ? "unknown" : allMatch ? "ok" : "bad"}`}>
        <span className="eyebrow">ON ARC</span>
        <h2>{amount} paid</h2>
        <p className="muted">
          To <code>{chain.payee}</code> from vault <code>{chain.vault}</code>. {arcLink}
        </p>
        <p className="verdict-line">
          {!record
            ? "The Walrus record couldn't be fetched right now (Walrus storage is rented, so old records expire). The on-chain facts above still stand."
            : allMatch
              ? `The record on Walrus ${network} describes exactly this payment.`
              : `The record on Walrus ${network} does not match this payment. See the differences below.`}
        </p>
      </div>

      {record && matches && <MatchTable matches={matches} />}

      {record && (
        <div className="card">
          <span className="eyebrow">WHY IT WAS PAID</span>
          {shown && <h3>{shown.heading}</h3>}
          <p>
            <strong>Authorised by:</strong> {AUTHORISED[String(record.authorisedBy)] ?? String(record.authorisedBy ?? "unknown")}.
          </p>
          {shown?.reason && (
            <p>
              <strong>The agent&apos;s decision ({shown.action}):</strong> {shown.reason}
            </p>
          )}
          {checks.length > 0 && (
            <ul className="verify-checks">
              {checks.map((c, i) => (
                <li key={i} className={c.ok ? "ok" : "bad"}>{c.detail}</li>
              ))}
            </ul>
          )}
          {!decision && <p className="muted">The decision record isn&apos;t available{record.decisionRecord ? " right now" : " for this payment"}.</p>}
        </div>
      )}

      {record && (
        <div className="card">
          <span className="eyebrow">THE INVOICE</span>
          <p>
            {typeof record.invoiceRef === "string"
              ? "The invoice file is stored on Walrus, encrypted. Only the business can open it."
              : "No encrypted copy of this invoice was stored on Walrus; the business has the file."}{" "}
            Its fingerprint (SHA-256) is{" "}
            <code className="wrap">{String(record.invoiceSha256 ?? "not recorded")}</code>
          </p>
          {typeof record.invoiceSha256 === "string" && <FileCheck expected={record.invoiceSha256} />}
        </div>
      )}

      <div className="card verify-links">
        <span className="eyebrow">SOURCES</span>
        <a href={`${explorer}/tx/${txHash}`} target="_blank" rel="noreferrer">Arc transaction</a>
        <a href={blobUrl(v.blobId, network)} target="_blank" rel="noreferrer">Payment record on Walrus {network}</a>
        <a href={walruscanUrl(v.blobId, network)} target="_blank" rel="noreferrer">Record&apos;s blob and Sui certification</a>
        {v.decisionUrl && <a href={v.decisionUrl} target="_blank" rel="noreferrer">Decision record on Walrus</a>}
        {typeof record?.invoiceRef === "string" && <a href={walruscanUrl(record.invoiceRef, invoiceNetwork)} target="_blank" rel="noreferrer">Encrypted invoice blob (Walrus {invoiceNetwork})</a>}
      </div>
    </section>
  );
}

function MatchTable({ matches }: { matches: Matches }) {
  const rows: [keyof Matches, string][] = [
    ["vault", "Vault"],
    ["payee", "Supplier wallet"],
    ["token", "Token"],
    ["amount", "Amount"],
    ["invoiceId", "Invoice ID"],
  ];
  return (
    <div className="card">
      <span className="eyebrow">RECORD AGAINST CHAIN</span>
      <table className="verify-matches">
        <tbody>
          {rows.map(([key, label]) => (
            <tr key={key} className={matches[key] ? "ok" : "bad"}>
              <th scope="row">{label}</th>
              <td>{matches[key] ? "Matches" : "Does not match"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
