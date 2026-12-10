import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { Payment } from "../../src/agent/pay.ts";
import { paymentProblem } from "../../src/web/words.ts";

const failed = (circleTxId: string, error: string, circleState = "ERROR"): Payment => ({ status: "failed", circleTxId, circleState, error });

describe("paymentProblem: why a payment did not go out, in a phrase", () => {
  it("says the record could not be stored when Walrus failed before anything was sent", () => {
    const words = "its record could not be stored on Walrus, so it was not sent";
    assert.equal(paymentProblem(failed("", "Walrus call failed: fetch failed")), words);
    assert.equal(paymentProblem(failed("", "Walrus didn't finish within 60 s")), words);
  });

  it("keeps Circle's own failure as it was", () => {
    assert.equal(paymentProblem(failed("circle-tx-1", "insufficient gas", "FAILED")), "it could not be sent (insufficient gas)");
  });

  it("says Circle is still confirming a payment it hasn't finished, instead of calling it a failure", () => {
    const pending: Payment = { status: "failed", circleTxId: "circle-5", circleState: "SENT", error: "" };
    assert.match(paymentProblem(pending) ?? "", /still confirming/);
    assert.doesNotMatch(paymentProblem(pending) ?? "", /could not be sent/);
  });

  it("explains a refusal by the vault", () => {
    assert.equal(paymentProblem({ status: "refused", reason: "OverBudget", reasonArgs: [] }), "it is over what is left on the rule");
  });
});
