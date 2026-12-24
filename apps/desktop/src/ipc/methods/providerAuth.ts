import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import {
  receiveCodexAuthCallback,
  cancelCodexAuthCallback,
  CodexAuthCallbackError,
} from "../../app/CodexAuthCallback.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

const Request = Schema.String.check(Schema.isMaxLength(16_384));

const RECEIVE_FAILED =
  "Could not receive ChatGPT sign-in on this computer. Try again or paste the redirect URL.";
// The local listener's own reasons are fixed text with no address, state or code in them.
const LISTENER_REASONS = new Set([
  "Sign-in cancelled on this computer.",
  "Sign-in expired. Try again.",
  "This sign-in is already open on this computer.",
  "Could not open your sign-in browser.",
  "The ChatGPT callback port is in use on this computer. Close the other sign-in and try again, or paste the redirect URL in codeQomposer.",
]);

/** Keeps the listener's own reason and drops anything else, which could carry the request. */
function providerAuthCallbackFailure(cause: unknown) {
  const reason = cause instanceof Error ? cause.message : null;
  return new CodexAuthCallbackError({
    detail: reason !== null && LISTENER_REASONS.has(reason) ? reason : RECEIVE_FAILED,
  });
}

export const receiveProviderAuthCallback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RECEIVE_PROVIDER_AUTH_CALLBACK_CHANNEL,
  payload: Request,
  result: Schema.String,
  handler: Effect.fn("desktop.ipc.providerAuth.receive")(function* (authorizationUrl, event) {
    const shell = yield* ElectronShell.ElectronShell;
    const windows = yield* ElectronWindow.ElectronWindow;
    const context = yield* Effect.context<ElectronShell.ElectronShell>();
    const runPromise = Effect.runPromiseWith(context);
    const callbackUrl = yield* Effect.tryPromise({
      try: (signal) =>
        receiveCodexAuthCallback(
          authorizationUrl,
          (url) => runPromise(shell.openExternal(url)),
          undefined,
          signal,
        ),
      catch: providerAuthCallbackFailure,
    });
    // Bring back the window that started this sign-in, never a different one.
    const window = yield* windows.currentMainOrFirst;
    if (
      Option.isSome(window) &&
      (event === undefined || window.value.webContents.id === event.sender.id)
    )
      yield* windows.reveal(window.value);
    return callbackUrl;
  }),
});

export const cancelProviderAuthCallback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CANCEL_PROVIDER_AUTH_CALLBACK_CHANNEL,
  payload: Request,
  result: Schema.Void,
  handler: (authorizationUrl) =>
    Effect.try({
      try: () => cancelCodexAuthCallback(authorizationUrl),
      catch: () => new CodexAuthCallbackError({ detail: "Invalid ChatGPT sign-in request." }),
    }),
});
