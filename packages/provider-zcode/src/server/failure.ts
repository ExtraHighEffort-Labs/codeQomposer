import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as EffectAcpErrors from "effect-acp/errors";

import { isZCodeSignInText } from "./doctor.ts";

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);
/** Marks codeQomposer's own refusal to open a chat, so it need not be told by its words. */
export const ZCODE_SIGN_IN_REQUIRED = "zcode_sign_in_required";
const decodeFailureData = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.optionalKey(Schema.String),
    details: Schema.optionalKey(Schema.String),
    providerCode: Schema.optionalKey(Schema.String),
    retryAfterMs: Schema.optionalKey(Schema.Number),
  }),
);

/** ACP v1 hides the adapter's sentence behind "Internal error"; v2 sends it as the message. */
function adapterFailure(cause: unknown) {
  if (!isAcpRequestError(cause)) return undefined;
  const data = Option.getOrUndefined(decodeFailureData(cause.data));
  return { ...data, text: data?.details ?? cause.errorMessage, code: cause.code };
}

/** Z.ai's codes for a used-up plan, which arrive when the limit is hit in the middle of a reply. */
const PLAN_LIMIT_CODES = new Set([
  "1308",
  "1310",
  "1313",
  "1316",
  "1317",
  "1318",
  "1319",
  "1320",
  "1321",
]);
const PLAN_LIMIT_TEXT = /Coding Plan usage limit reached|\[13(?:08|10|13|16|17|18|19|20|21)\]/iu;

export function zcodeRequiresSignIn(cause: unknown): boolean {
  const failure = adapterFailure(cause);
  return (
    failure !== undefined &&
    (failure.type === ZCODE_SIGN_IN_REQUIRED ||
      isZCodeSignInText(failure.text) ||
      // An extracted adapter answers every session with this while ZCode Desktop is signed out.
      (failure.code === -32000 && /Install ZCode Desktop, sign in/iu.test(failure.text)))
  );
}

/**
 * The adapter has few error codes, so its fixed sentences decide. `planResetsAt` is when the used-up
 * plan window starts over, known only once the user allowed codeQomposer to read the allowance.
 */
export function zcodePromptFailure(cause: unknown, planResetsAt?: string) {
  const failure = adapterFailure(cause);
  if (failure === undefined) return makeProviderFailure({ cause, class: "provider_error" });
  const { text, providerCode, retryAfterMs } = failure;
  const code = providerCode ?? String(failure.code);
  if (PLAN_LIMIT_TEXT.test(text) || PLAN_LIMIT_CODES.has(code)) {
    const resetAt =
      retryAfterMs === undefined
        ? planResetsAt
        : DateTime.formatIso(DateTime.add(DateTime.nowUnsafe(), { milliseconds: retryAfterMs }));
    return makeProviderFailure({
      cause,
      code,
      class: "usage_limit",
      message:
        "Your Z.ai Coding Plan limit is reached, and ZCode never switches to a paid key. Wait until the plan resets, or continue with another provider.",
      ...(resetAt === undefined ? {} : { resetAt }),
    });
  }
  if (zcodeRequiresSignIn(cause)) {
    return makeProviderFailure({
      cause,
      code,
      class: "permission_error",
      message:
        "ZCode is not signed in. Sign in to Z.ai in ZCode Desktop, choose Individual Coding Plan, then send the message again.",
    });
  }
  return makeProviderFailure({ cause, code, class: "provider_error", message: text });
}
