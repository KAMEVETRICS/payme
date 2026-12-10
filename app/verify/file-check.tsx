"use client";
// Hash a file in the browser and compare it with the fingerprint in the payment's record.
// The file never leaves the device.
import { useState } from "react";

export function FileCheck({ expected }: { expected: string }) {
  const [result, setResult] = useState<{ ok: boolean; name: string } | null>(null);

  async function check(file: File | undefined) {
    if (!file) return;
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    setResult({ ok: hex === expected.toLowerCase(), name: file.name });
  }

  return (
    <div className="file-check">
      <label>
        Have the invoice? Check it here (it stays on your device):{" "}
        <input type="file" onChange={(e) => check(e.target.files?.[0])} />
      </label>
      {result && (
        <p className={result.ok ? "ok" : "bad"} role="status">
          {result.ok ? `${result.name} is the invoice this payment was for.` : `${result.name} is not the invoice this payment was for.`}
        </p>
      )}
    </div>
  );
}
