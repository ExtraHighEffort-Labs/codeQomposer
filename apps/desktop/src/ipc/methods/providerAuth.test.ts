import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { vi } from "vite-plus/test";

const { receive, reveal } = vi.hoisted(() => ({
  receive: vi.fn<(url: string) => Promise<string>>(),
  reveal: vi.fn(() => Effect.void),
}));
vi.mock("electron", () => ({}));
vi.mock(import("../../app/CodexAuthCallback.ts"), async (original) => ({
  ...(await original()),
  receiveCodexAuthCallback: receive,
}));

import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { receiveProviderAuthCallback } from "./providerAuth.ts";

const authorizationUrl = "https://auth.openai.com/oauth/authorize?state=secret-state";
const mainWindow = { webContents: { id: 1 } };

const receiveFrom = (sender: number) =>
  receiveProviderAuthCallback.handler(authorizationUrl, { sender: { id: sender } }).pipe(
    Effect.provideService(ElectronShell.ElectronShell, {
      openExternal: () => Effect.succeed(true),
    } as unknown as ElectronShell.ElectronShell["Service"]),
    Effect.provideService(ElectronWindow.ElectronWindow, {
      currentMainOrFirst: Effect.succeedSome(mainWindow),
      reveal,
    } as unknown as ElectronWindow.ElectronWindow["Service"]),
    Effect.exit,
  );

it.effect("brings back only the window that started the sign-in", () =>
  Effect.gen(function* () {
    reveal.mockClear();
    receive.mockResolvedValue("http://localhost:1455/auth/callback?code=c&state=secret-state");
    assert.isTrue(Exit.isSuccess(yield* receiveFrom(2)));
    assert.strictEqual(reveal.mock.calls.length, 0);
    assert.isTrue(Exit.isSuccess(yield* receiveFrom(1)));
    assert.deepEqual(reveal.mock.calls, [[mainWindow]]);
  }),
);

it.effect("keeps the listener's reason and drops anything that could carry the request", () =>
  Effect.gen(function* () {
    reveal.mockClear();
    const failure = (reason: string) => {
      receive.mockRejectedValueOnce(new Error(reason));
      return Effect.map(receiveFrom(1), (exit) =>
        Exit.isFailure(exit) ? String(exit.cause) : "succeeded",
      );
    };
    const cancelled = yield* failure("Sign-in cancelled on this computer.");
    assert.include(cancelled, "Sign-in cancelled on this computer.");
    const busy = yield* failure(
      "The ChatGPT callback port is in use on this computer. Close the other sign-in and try again, or paste the redirect URL in codeQomposer.",
    );
    assert.include(busy, "port is in use");
    const leaked = yield* failure(`Unexpected reply for ${authorizationUrl}`);
    assert.include(leaked, "Could not receive ChatGPT sign-in on this computer.");
    assert.notInclude(leaked, "secret-state");
    assert.strictEqual(reveal.mock.calls.length, 0);
  }),
);
