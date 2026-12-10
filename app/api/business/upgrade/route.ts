// Move a business from an older vault (v2: USDC only; v3: no Walrus records) to a v4 vault,
// where every payment carries the Walrus record that justifies it. The old vault is emptied
// first: while it holds anything, this returns one Circle challenge per token for the owner to
// confirm, and the business stays where it is. Called again once the old vault is empty, it has
// Payme's agent create the new vault, owned by the same wallet, with the old vault's USDC cap.
// Rules do not carry over: the owner signs each supplier again. Before it moves, any invoice
// the old vault paid without Payme seeing it confirmed is recorded as paid (see vault-move.ts).
import { randomUUID } from "node:crypto";
import { erc20Abi, type Address } from "viem";
import { EURC, USDC, publicClient } from "../../../../src/arc.ts";
import { findOldPaidLog, isInvoicePaid, type OldPaidLogReader } from "../../../../src/agent/vault.ts";
import { decisionsFor } from "../../../../src/web/activity.ts";
import { userWallets } from "../../../../src/web/circle-user.ts";
import { HttpError, limit, requireBusiness, route } from "../../../../src/web/http.ts";
import { createVaultFor } from "../../../../src/web/platform.ts";
import { addResolution, resolutionsFor } from "../../../../src/web/resolutions.ts";
import { needsNewVault, saveBusiness } from "../../../../src/web/store.ts";
import { moveVaultStep, oldVaultAbi, stillOpen } from "../../../../src/web/vault-move.ts";

export const POST = route(async (req) => {
  const { userToken } = (await req.json()) as { userToken?: string };
  const { session, business } = await requireBusiness(userToken);
  // A move takes two calls (empty the old vault, then move), and a closed Circle window starts it again.
  limit(`upgrade:${session.uid}`, 10, 60 * 60 * 1000, "vault moves");
  if (!needsNewVault(business)) throw new HttpError(409, "Your vault is already up to date.");

  return moveVaultStep(business, {
    async readOld(old, version) {
      const balanceOf = (token: Address) => publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [old] });
      const [cap, usdc, eurc] = await Promise.all([
        version === 2
          ? publicClient.readContract({ address: old, abi: oldVaultAbi[2], functionName: "cap" })
          : publicClient.readContract({ address: old, abi: oldVaultAbi[3], functionName: "capOf", args: [USDC] }),
        balanceOf(USDC),
        version === 2 ? Promise.resolve(0n) : balanceOf(EURC),
      ]);
      return { cap, USDC: usdc, EURC: eurc };
    },
    async challenge(call) {
      const { data } = await userWallets().createUserTransactionContractExecutionChallenge({
        userToken: userToken!,
        walletId: business.ownerWalletId,
        contractAddress: business.vault,
        callData: call.callData,
        fee: { type: "level", config: { feeLevel: "MEDIUM" } },
        idempotencyKey: randomUUID(),
      });
      return data?.challengeId ?? null;
    },
    createVault: createVaultFor,
    save: saveBusiness,
    waiting: () => stillOpen(decisionsFor(business.vault), resolutionsFor(business.vault)),
    invoicePaid: isInvoicePaid,
    findPaid: (vault, version, invoiceId, sinceMs) =>
      findOldPaidLog(publicClient as unknown as OldPaidLogReader, vault, version, invoiceId, sinceMs),
    record: addResolution,
  });
});
