import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type ProviderAuthState,
  ProviderInstanceId,
  type ProviderSetupError,
} from "@t3tools/contracts";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { makeZCodeAuth, ZCODE_SIGN_IN_METHOD } from "./auth.ts";
import { readZCodeDoctor } from "./doctor.ts";
import { doctorReport } from "./fakeZCode.testkit.ts";

const OWNER = "owner";
const signedIn = readZCodeDoctor(doctorReport("signedIn"));
const signedOut = readZCodeDoctor(doctorReport("signedOut"));

const makeHarness = Effect.fn("test.makeHarness")(function* (
  first: typeof signedIn,
  shownSignedIn = false,
) {
  const check = yield* Ref.make(first);
  const log: Array<string> = [];
  const auth: ProviderAuthController = yield* makeZCodeAuth({
    instanceId: ProviderInstanceId.make("zcode"),
    credentialKey: "zcode:test",
    check: Ref.get(check),
    openDesktop: Effect.sync(() => void log.push("opened")),
    shownSignedIn: Effect.succeed(shownSignedIn),
    refresh: Effect.map(Ref.get(check), ({ type }) => ({ signedIn: type === "signedIn" })),
  });
  const openChat = auth.withAccess!(
    Effect.addFinalizer(() => Effect.sync(() => void log.push("chat closed"))),
  );
  const start = auth.start(
    OWNER,
    Effect.sync(() => void log.push("chats stopped")),
    ZCODE_SIGN_IN_METHOD.id,
  );
  const reach = (phase: ProviderAuthState["phase"]) =>
    auth.subscribe(OWNER).pipe(
      Stream.filter((state) => state.phase === phase),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  return { auth, check, log, openChat, reach, start };
});

const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

describe("signing in to ZCode", () => {
  it.effect("opens ZCode Desktop once and goes on when the sign-in shows up", () =>
    Effect.gen(function* () {
      const { check, log, reach, start } = yield* makeHarness(signedOut);
      yield* start;
      const waiting = yield* reach("waiting");
      assert.include(waiting.message, "choose Individual Coding Plan");
      assert.isNull(waiting.interaction);
      yield* TestClock.adjust("1 minute");
      yield* Ref.set(check, signedIn);
      yield* TestClock.adjust("5 seconds");
      yield* reach("succeeded");
      assert.deepEqual(log, ["chats stopped", "opened"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("leaves the chats and ZCode Desktop alone when it is signed in already", () =>
    Effect.gen(function* () {
      const noticed = yield* makeHarness(signedIn);
      yield* noticed.openChat;
      assert.equal((yield* noticed.start).phase, "succeeded");
      assert.deepEqual(noticed.log, []);

      const change = yield* makeHarness(signedIn, true);
      yield* change.openChat;
      assert.include((yield* Effect.flip(change.start)).detail, "change it in ZCode Desktop");
      assert.deepEqual(change.log, []);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("leaves the chats alone when the sign-in cannot be checked", () =>
    Effect.gen(function* () {
      const { log, openChat, start } = yield* makeHarness({ type: "failed", message: "Updating" });
      yield* openChat;
      assert.equal((yield* Effect.flip(start)).detail, "Updating");
      assert.deepEqual(log, []);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("gives up after 10 minutes and says what to look at", () =>
    Effect.gen(function* () {
      const { reach, start } = yield* makeHarness(signedOut);
      yield* start;
      yield* reach("waiting");
      yield* TestClock.adjust("10 minutes");
      assert.include((yield* reach("failed")).message, "not an API key");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("can be cancelled and never signs the user out", () =>
    Effect.gen(function* () {
      const { auth, log, reach, start } = yield* makeHarness(signedOut);
      const { flowId } = yield* start;
      yield* reach("waiting");
      yield* auth.cancel(OWNER, flowId!);
      yield* reach("cancelled");
      const refused: ProviderSetupError = yield* auth
        .logout(Effect.sync(() => void log.push("chats stopped again")))
        .pipe(Effect.flip);
      assert.include(refused.detail, "sign out there");
      assert.deepEqual(log, ["chats stopped", "opened"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
