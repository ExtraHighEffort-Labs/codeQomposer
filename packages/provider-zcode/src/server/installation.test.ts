import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";

import { doctorReport, finishedProcess, makeZCodeHome, zcodeWorld } from "./fakeZCode.testkit.ts";
import { makeZCodeInstallation, type ZCodeInstallation } from "./installation.ts";

const PUBLISHER = "北京智谱华章科技股份有限公司";
const INSTALLER = "installer";
const signedBy = (status: string, ...name: ReadonlyArray<string>) =>
  Base64.encode([status, ...name].join("\r\n"));
const VALID = signedBy("Valid", "C=CN", `O=${PUBLISHER}`, `CN=${PUBLISHER}`);

interface Setup {
  readonly signature?: string;
  readonly channel?: false;
  /** What is on the computer already. */
  readonly before?: (
    home: Effect.Success<ReturnType<typeof makeZCodeHome>>,
  ) => Effect.Effect<void, PlatformError.PlatformError>;
  readonly desktopFolders?: (
    home: Effect.Success<ReturnType<typeof makeZCodeHome>>,
  ) => ReadonlyArray<string>;
  /** Holds Z.ai's installer after it wrote its files. */
  readonly installer?: Effect.Effect<void>;
}

const makeWorld = Effect.fn("test.makeWorld")(function* (setup: Setup = {}) {
  const home = yield* makeZCodeHome();
  yield* home.setDoctor(doctorReport("signedOut"));
  if (setup.channel !== false) yield* home.addChannel;
  yield* setup.before?.(home) ?? Effect.void;
  const started: Array<string> = [];
  const downloads: Array<string> = [];
  const world = zcodeWorld({
    home,
    desktopFolders: setup.desktopFolders?.(home) ?? [],
    download: (url) => {
      downloads.push(url);
      return INSTALLER;
    },
    run: (command) =>
      Effect.gen(function* () {
        const program = command.command.split(/[\\/]/u).at(-1)!;
        started.push([program, ...(program === "powershell.exe" ? [] : command.args)].join(" "));
        if (program === "powershell.exe") return finishedProcess(setup.signature ?? VALID);
        yield* home.addDesktop.pipe(Effect.orDie);
        return finishedProcess("", setup.installer);
      }),
  });
  const installation = yield* Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    const sha256 = Hex.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(INSTALLER)),
    );
    return yield* makeZCodeInstallation({
      desktop: {
        version: "4.2.0",
        url: "https://example.test/ZCode-Setup.exe",
        sha256,
        bytes: INSTALLER.length,
        publisher: PUBLISHER,
      },
    });
  }).pipe(Effect.provide(world));
  return { home, installation, started, downloads };
});

const settled = (installation: ZCodeInstallation["Service"]) =>
  installation.changes.pipe(
    Stream.filter(({ phase }) => ["succeeded", "failed", "cancelled"].includes(phase)),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
const install = Effect.fn("test.install")(function* (installation: ZCodeInstallation["Service"]) {
  yield* installation.start;
  return yield* settled(installation);
});

// The install locks are real files with their own timers, so these run on the wall clock.
describe("ZCode installation", () => {
  it.live("runs Z.ai's installer only after its signature, beside the user's own adapter", () =>
    Effect.gen(function* () {
      const { home, installation, started } = yield* makeWorld();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const state = yield* install(installation);
      assert.equal(state.phase, "succeeded", state.message ?? undefined);
      assert.deepEqual(started, ["powershell.exe", "ZCode-Setup.exe /S /currentuser"]);
      const { components } = yield* installation.resolve();
      assert.deepEqual(
        [components.adapter.source, components.desktop.source],
        ["external", "external"],
      );
      assert.equal(components.adapter.path, path.join(home.home, ".zcode-acp/installs/stable"));
      assert.isFalse(yield* fs.exists(path.join(installation.directory, "a")));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live.each([
    { what: "changed after signing", signature: signedBy("HashMismatch", `O=${PUBLISHER}`) },
    { what: "unsigned", signature: signedBy("NotSigned", "") },
    {
      what: "signed by someone else",
      signature: signedBy("Valid", "O=Someone Else", `CN=${PUBLISHER}`),
    },
    {
      what: "signed with two names",
      signature: signedBy("Valid", `O=${PUBLISHER}`, "O=Someone Else"),
    },
    { what: "signed in a way Windows cannot read", signature: "not base64" },
  ])("does not run an installer that is $what", ({ signature }) =>
    Effect.gen(function* () {
      const { installation, started } = yield* makeWorld({ signature });
      const state = yield* install(installation);
      assert.equal(state.phase, "failed");
      assert.include(state.message, "not signed by Z.ai, so it was not run");
      assert.deepEqual(started, ["powershell.exe"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("never replaces a ZCode Desktop that is there, complete or not", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const complete = yield* makeWorld({ before: (home) => home.addDesktop });
      assert.equal((yield* install(complete.installation)).phase, "succeeded");
      assert.deepEqual([...complete.started, ...complete.downloads], []);

      const partial = yield* makeWorld({
        before: (home) => home.write(path.join(home.desktop, "ZCode.exe"), "exe"),
      });
      const state = yield* install(partial.installation);
      assert.equal(state.phase, "failed");
      assert.include(state.message, "codeQomposer never replaces it");
      assert.deepEqual([...partial.started, ...partial.downloads], []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // Its installer replaces the copy that Windows remembers, also with an older version.
  it.live.each<{ what: string; setup: Setup }>([
    {
      what: "in a folder of the user's choice",
      setup: { desktopFolders: () => ["D:\\Apps\\ZCode"] },
    },
    {
      what: "for all users",
      setup: { before: (home) => home.write(`${home.programFiles}/ZCode/ZCode.exe`, "exe") },
    },
  ])("does not install over a ZCode Desktop $what", ({ setup }) =>
    Effect.gen(function* () {
      const { installation, started, downloads } = yield* makeWorld(setup);
      const state = yield* install(installation);
      assert.equal(state.phase, "failed");
      assert.include(state.message, "never moves or replaces it");
      assert.deepEqual([...started, ...downloads], []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("installs again where a removed ZCode Desktop was", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { installation } = yield* makeWorld({
        desktopFolders: (home) => [`${home.desktop}${path.sep}`],
      });
      assert.equal((yield* install(installation)).phase, "succeeded");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  // Ending Z.ai's installer halfway would leave a ZCode Desktop that does not start.
  it.live("lets a running installer finish before it cancels", () =>
    Effect.gen(function* () {
      const running = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const ended = yield* Deferred.make<Exit.Exit<void>>();
      const { installation } = yield* makeWorld({
        installer: Deferred.succeed(running, undefined).pipe(
          Effect.andThen(Deferred.await(finish)),
          Effect.onExit((exit) => Deferred.succeed(ended, exit)),
        ),
      });
      const { operationId } = yield* installation.start;
      yield* Deferred.await(running);
      const cancelling = yield* Effect.forkChild(installation.cancel(operationId!));
      yield* Effect.yieldNow;
      assert.isFalse(yield* Deferred.isDone(ended));
      yield* Deferred.succeed(finish, undefined);
      assert.isTrue(Exit.isSuccess(yield* Deferred.await(ended)));
      assert.equal((yield* Fiber.join(cancelling)).phase, "cancelled");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
