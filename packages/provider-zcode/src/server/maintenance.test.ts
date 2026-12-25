import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { adapterReleases, makeZCodeHome, zcodeWorld } from "./fakeZCode.testkit.ts";
import { makeZCodeInstallation } from "./installation.ts";
import { resolveZCodeMaintenance } from "./maintenance.ts";

const resolveFor = Effect.fn("test.resolveFor")(function* (
  versions: ReadonlyArray<string>,
  isCustomPath = false,
) {
  const home = yield* makeZCodeHome();
  const executable = yield* home.addChannel;
  yield* home.addDesktop;
  return yield* Effect.gen(function* () {
    const installation = yield* makeZCodeInstallation();
    const { components } = yield* installation.resolve();
    const capabilities = yield* resolveZCodeMaintenance({
      installation,
      adapter: components.adapter,
      executable,
      isCustomPath,
    });
    const latest = yield* capabilities.lookupLatestVersion ?? Effect.succeed(null);
    return { capabilities, executable, latest };
  }).pipe(
    Effect.provide(
      zcodeWorld({
        home,
        download: adapterReleases(...versions),
      }),
    ),
  );
});

describe("updating the user's own ZCode adapter", () => {
  // codeQomposer's automatic updates take every update action that a provider offers.
  it.live("is offered as its own command, and only for a version that fits", () =>
    Effect.gen(function* () {
      const { capabilities, executable, latest } = yield* resolveFor(["0.1.4", "0.1.9"]);
      assert.equal(latest, "0.1.9");
      assert.isNull(capabilities.update);
      assert.isUndefined(capabilities.managedUpdate);
      assert.include(capabilities.manualCommand, executable);
      assert.include(capabilities.manualCommand, "--update");
      // Its updater takes the newest release, whatever it is.
      assert.isNull((yield* resolveFor(["0.1.9", "0.2.0"])).latest);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("is left to the user when they set the path", () =>
    Effect.gen(function* () {
      const { capabilities } = yield* resolveFor(["0.1.9"], true);
      assert.isNull(capabilities.update);
      assert.isUndefined(capabilities.managedUpdate);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
