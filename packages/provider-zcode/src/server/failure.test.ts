import { assert, describe, it } from "@effect/vitest";
import * as EffectAcpErrors from "effect-acp/errors";

import { zcodePromptFailure, zcodeRequiresSignIn } from "./failure.ts";

const failed = (errorMessage: string, data?: unknown, code = -32603) =>
  new EffectAcpErrors.AcpRequestError({ code, errorMessage, data });

const EXHAUSTED = "Z.ai Coding Plan usage limit reached. Wait for the plan to reset.";
const SIGN_IN =
  "Sign in to the Z.ai Individual Coding Plan with OAuth in ZCode Desktop. No API key or other provider will be used.";
const RESET = "2030-01-01T00:00:00.000Z";

describe("ZCode failures", () => {
  it.each([
    ["before a reply, on ACP v2", failed(EXHAUSTED, { type: "zcode_prompt_failed" })],
    ["before a reply, on ACP v1", failed("Internal error", { details: EXHAUSTED })],
    [
      "in the middle of a reply",
      failed("The turn failed.", { type: "zcode_turn_failed", providerCode: "1308" }),
    ],
  ])("reports a used-up plan %s, with its reset", (_when, cause) => {
    const failure = zcodePromptFailure(cause, RESET);
    assert.equal(failure.class, "usage_limit");
    assert.equal(failure.resetAt, RESET);
    assert.isFalse(zcodeRequiresSignIn(cause));
  });

  it.each([
    ["an installed adapter on ACP v2", failed(SIGN_IN, { type: "zcode_prompt_failed" })],
    ["an installed adapter on ACP v1", failed("Internal error", { details: SIGN_IN })],
    [
      "an extracted adapter",
      failed(
        "Sign in to the Z.ai plan first. Install ZCode Desktop, sign in and choose the plan.",
        undefined,
        -32000,
      ),
    ],
  ])("asks for the sign-in when %s has none", (_who, cause) => {
    assert.isTrue(zcodeRequiresSignIn(cause));
    assert.equal(zcodePromptFailure(cause).class, "permission_error");
  });

  it("keeps ZCode's own words for everything else", () => {
    const failure = zcodePromptFailure(failed("The model is overloaded."), RESET);
    assert.equal(failure.class, "provider_error");
    assert.equal(failure.message, "The model is overloaded.");
    assert.isUndefined(failure.resetAt);
  });
});
