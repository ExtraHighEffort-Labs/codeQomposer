// oxlint-disable effecttsgo/node-builtin-import -- node:http delivers the address once, with no proxy, redirect or logging.
import * as NodeHttp from "node:http";

import { type ProviderInstanceId, ProviderSetupError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const CALLBACK_PATH = "/oauth/callback";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);
const WRONG_ADDRESS =
  "This address does not belong to the current sign-in. Copy the full address of the page the browser ended on.";

const one = (url: URL, name: string) => {
  const values = url.searchParams.getAll(name);
  return values.length === 1 && values[0] ? values[0] : undefined;
};

/** The callback a sign-in page announces, or undefined where DeepSeek keeps it to itself. */
function announcedCallback(signInUrl: string) {
  const page = new URL(signInUrl);
  const redirect = one(page, "redirect_uri");
  return {
    redirect: redirect !== undefined && URL.canParse(redirect) ? new URL(redirect) : undefined,
    state: one(page, "state"),
  };
}

/**
 * Checks the address the browser ended on when it runs on another device. It must be Harness's
 * own callback on this computer and match what the sign-in page announced. Harness compares the
 * one-time `state` itself and refuses any other sign-in's.
 */
export const validateCallback = Effect.fn("DeepSeekHarness.validateCallback")(function* (
  instanceId: ProviderInstanceId,
  signInUrl: string,
  address: string,
) {
  const invalid = (detail: string) =>
    new ProviderSetupError({ instanceId, operation: "complete", detail });
  const text = address.trim();
  if (text.length > 16_384) return yield* invalid("This address is too long.");
  if (!URL.canParse(text)) {
    return yield* invalid("Paste the full address, starting with http://127.0.0.1.");
  }
  const callback = new URL(text);
  const expected = announcedCallback(signInUrl);
  const port = Number(callback.port);
  if (
    callback.protocol !== "http:" ||
    !LOOPBACK_HOSTS.has(callback.hostname) ||
    // Harness lets the system pick the port, which is never a reserved one.
    !(port >= 1024) ||
    callback.pathname !== CALLBACK_PATH ||
    callback.username !== "" ||
    callback.password !== "" ||
    callback.hash !== "" ||
    (expected.redirect !== undefined &&
      (callback.port !== expected.redirect.port ||
        callback.pathname !== expected.redirect.pathname))
  ) {
    return yield* invalid(WRONG_ADDRESS);
  }
  const state = one(callback, "state");
  if (state === undefined || (expected.state !== undefined && state !== expected.state)) {
    return yield* invalid(WRONG_ADDRESS);
  }
  if (one(callback, "code") === undefined || callback.searchParams.has("error")) {
    return yield* invalid("DeepSeek did not approve this sign-in. Start again.");
  }
  // Harness listens on IPv4 and only answers its own address.
  callback.hostname = "127.0.0.1";
  return callback;
});

/** The status Harness answers with. The page it would redirect to is never fetched. */
const requestCallback = (callback: URL) =>
  Effect.callback<number | undefined>((resume) => {
    const request = NodeHttp.request(
      {
        hostname: callback.hostname,
        port: callback.port,
        path: `${callback.pathname}${callback.search}`,
        method: "GET",
        agent: false,
      },
      (response) => {
        response.once("error", () => undefined);
        response.resume();
        resume(Effect.succeed(response.statusCode));
      },
    );
    request.once("error", () => resume(Effect.undefined));
    request.end();
    return Effect.sync(() => request.destroy());
  });

/**
 * Hands a checked address to Harness on this computer. Harness refuses a wrong or used one at
 * once. It answers the right one when it has saved the sign-in, which the sign-in itself also
 * waits for, so no answer yet is no failure.
 */
export const deliverCallback = Effect.fn("DeepSeekHarness.deliverCallback")(function* (
  instanceId: ProviderInstanceId,
  callback: URL,
) {
  const answer = yield* requestCallback(callback).pipe(Effect.timeoutOption("10 seconds"));
  if (Option.isNone(answer) || (answer.value && answer.value >= 200 && answer.value < 400)) return;
  return yield* new ProviderSetupError({
    instanceId,
    operation: "complete",
    detail:
      answer.value === 410
        ? "This address was already used, or the sign-in page expired. Start sign-in again."
        : WRONG_ADDRESS,
  });
});
