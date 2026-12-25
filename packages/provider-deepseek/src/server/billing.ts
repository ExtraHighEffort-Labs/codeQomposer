import type { AuthStatusResponse } from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";
import * as Schema from "effect/Schema";

/** The adapter's fixed labels. The active one is the route that a prompt would be billed to. */
const ACCOUNT_LABEL = "DeepSeek account";
const API_KEY_LABEL = "DeepSeek API key";

type DeepSeekBilling =
  | { readonly route: "account" }
  | { readonly route: "apiKey" }
  | { readonly route: "none"; readonly reason: "signedOut" | "keyFound" | "unknown" };

/**
 * Whether a conversation may start, and who pays. The account is the only route unless the user
 * allowed API keys, and a route the adapter does not name exactly is never guessed.
 */
export function deepSeekBilling(
  status: AuthStatusResponse,
  options: { readonly allowApiKeyBilling: boolean; readonly environmentApiKey: boolean },
): DeepSeekBilling {
  if (status.state === "unknown") return { route: "none", reason: "unknown" };
  const accounts = status.accounts ?? [];
  const active = accounts.find((account) => account.active === true);
  const hasKey =
    options.environmentApiKey || accounts.some((account) => account.label === API_KEY_LABEL);
  if (active?.label === ACCOUNT_LABEL) return { route: "account" };
  if (active?.label === API_KEY_LABEL) {
    return options.allowApiKeyBilling ? { route: "apiKey" } : { route: "none", reason: "keyFound" };
  }
  if (active !== undefined || status.state !== "unauthenticated") {
    return { route: "none", reason: "unknown" };
  }
  return {
    route: "none",
    reason: hasKey && !options.allowApiKeyBilling ? "keyFound" : "signedOut",
  };
}

export const BILLING_MESSAGES = {
  signedOut: "Not signed in. Sign in with your DeepSeek account to start.",
  keyFound:
    'Found a DeepSeek API key, which DeepSeek charges for every request, so it is not used. Sign in with your DeepSeek account, or turn on "Allow API key billing" in this provider\'s settings.',
  unknown:
    "Could not confirm which DeepSeek account would be billed, so nothing was sent. Check the provider in Settings, then try again.",
  changed:
    "The DeepSeek sign-in changed, so this message was not sent. Send it again to continue with your DeepSeek account.",
  changedToKey:
    "Your DeepSeek account is signed out, so this message was not sent. Sign in again to keep using it, or send the message again yourself to use your DeepSeek API key until you sign in, also in your other DeepSeek conversations. DeepSeek charges for every request.",
  keyNeedsPerson:
    "The DeepSeek account is signed out, so this message was not sent. Sign in again to continue. DeepSeek charges for every request on an API key, so only a person can choose that, by writing a message in this conversation. Agents and automations cannot, so they should not send this again.",
  oldAdapter:
    "This copy of the DeepSeek Harness adapter is too old to say which account would be billed. Update it, or clear its path in this provider's settings.",
} as const;

export const AUTH_REQUIRED = -32000;

const STATUS_METHOD = "auth/status";

/** The adapter's own code for "sign in first", so the app offers sign-in for these too. */
export const billingRefusal = (message: string) =>
  new EffectAcpErrors.AcpRequestError({
    code: AUTH_REQUIRED,
    errorMessage: message,
    method: STATUS_METHOD,
  });

export const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

export const isSignInError = (cause: unknown): boolean =>
  isAcpRequestError(cause) && cause.code === AUTH_REQUIRED;

/** The adapter itself refused. Unlike a refusal from here, that can leave its process unusable. */
export const isAdapterSignInError = (cause: unknown): boolean =>
  isAcpRequestError(cause) && cause.code === AUTH_REQUIRED && cause.method !== STATUS_METHOD;
