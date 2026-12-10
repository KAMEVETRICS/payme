// Circle transaction states, without the Circle SDK, so plain-language code can use them too.
import type { Payment } from "./agent/pay.ts";

const FINAL_STATES = new Set(["COMPLETE", "FAILED", "CANCELLED", "DENIED"]);

/** Whether a Circle transaction in this state is done changing. */
export const isFinalCircleState = (state: string) => FINAL_STATES.has(state);

/** A payment attempt Circle accepted but hadn't finished when the attempt stopped waiting: it may still go through. */
export function stillConfirming(p: Payment | null | undefined): boolean {
  return p?.status === "failed" && !!p.circleTxId && p.circleState !== "ERROR" && !isFinalCircleState(p.circleState);
}
