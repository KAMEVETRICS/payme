"use client";
// Move from an older vault to a v4 vault, where every payment carries its Walrus record.
import { useState } from "react";
import { api, clearAuth, createSdk, loadAuth, runChallenge } from "../circle-client";

export function Upgrade({ appId, suppliers, leftBehind }: { appId: string; suppliers: string[]; leftBehind: string[] }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  async function move() {
    const auth = loadAuth();
    if (!auth) return setMessage({ text: "Please sign in again.", error: true });
    setBusy(true);
    setMessage({ text: "Checking your old vault…" });
    try {
      // The old vault is emptied before the move: the server moves the business only once
      // it holds nothing, so stopping halfway leaves everything where it was.
      for (let round = 0; ; round++) {
        const result = await api<
          | { step: "withdraw"; withdrawals: { challengeId: string; amount: string; token: string | null }[] }
          | { step: "moved"; vault: string }
        >("/api/business/upgrade", { userToken: auth.userToken });
        if (result.step === "moved") break;
        if (round > 0) throw new Error("Your old vault still shows money in it. Wait a minute, then try again.");
        for (const w of result.withdrawals) {
          setMessage({ text: `First, confirm in the Circle window to take the ${w.amount} ${w.token ?? ""} left in your old vault back to your wallet…` });
          await runChallenge(await createSdk(appId), auth, w.challengeId);
          setMessage({ text: "Waiting for Arc to confirm the withdrawal…" });
          await api("/api/vault/move/confirm", { userToken: auth.userToken, challengeId: w.challengeId });
        }
        setMessage({ text: "Creating your new vault…" });
      }
      window.location.reload();
    } catch (err) {
      if (/sign in again/i.test((err as Error).message)) clearAuth();
      setBusy(false);
      setMessage({ text: (err as Error).message, error: true });
    }
  }

  return (
    <div className="card warning-card">
      <strong>Move to your new vault</strong>
      <p style={{ fontSize: 14 }}>
        Payme&apos;s new vaults refuse any payment that doesn&apos;t point to its record on Walrus, so anyone can check
        why each payment was made, while your invoices stay encrypted. Payme will create a new vault, owned by your wallet
        as before, and stop using the old one. Anything left in the old vault (USDC or EURC) first goes back to your wallet;
        once the new vault is ready, add it there.
        {suppliers.length > 0 && ` After the move, approve your suppliers again (${suppliers.join(", ")}): rules don't carry over.`}
        {leftBehind.length > 0 &&
          ` Invoices still waiting here don't move with you (${leftBehind.join(", ")}). When you move, Payme checks the old vault and marks any it already paid as paid. Send the rest again once your suppliers are approved on the new vault.`}
      </p>
      <button type="button" disabled={busy} onClick={move}>{busy ? "Working…" : "Move to a new vault"}</button>
      {message && <p className={message.error ? "error" : "muted"} style={{ marginTop: 8, marginBottom: 0 }}>{message.text}</p>}
    </div>
  );
}
