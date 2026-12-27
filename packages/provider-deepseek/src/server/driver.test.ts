import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type {
  ProviderDriverCreateInput,
  ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";

import { DeepSeekHarnessSettings } from "../settings.ts";
import { DeepSeekHarnessDriver } from "./driver.ts";
import { DeepSeekHarnessInstallation } from "./installation.ts";
import { HARNESS_VERSION, NODE_VERSION, PINNED_ADAPTER } from "./release.ts";

const INSTANCE = ProviderInstanceId.make("deepseek-test");
const ACCOUNT = { label: "DeepSeek account", active: true };
const KEY = { label: "DeepSeek API key", active: true };
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.String,
      params: Schema.Unknown,
      apiKey: Schema.Boolean,
      allowsApiKey: Schema.Boolean,
      home: Schema.String,
    }),
  ),
);

const harnessPackage = (version: string) => ({
  "package.json": encodeJson({ name: "@deepseek-ai/dsh", version }),
  ...Object.fromEntries(
    ["dsh-app-boot", "dsh-sdk-protocol", "dsh-session-store", "dsh-credentials-local"].map(
      (name) => [`node_modules/@deepseek-ai/${name}/package.json`, "{}"],
    ),
  ),
});

const writeFiles = Effect.fn("test.writeFiles")(function* (
  root: string,
  files: Readonly<Record<string, string>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(root, name);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, contents);
  }
});

/** A finished managed install, whose adapter is the stand-in and whose Node.js is this one. */
const installStandIn = Effect.fn("test.installStandIn")(function* (harnessVersion: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { paths } = yield* ProviderHost.ProviderHost;
  const windows = (yield* HostProcess.Platform) === "win32";
  const nodeFile = windows ? "node.exe" : "bin/node";
  const root = path.join(paths.baseDir, "tools", "cq-deepseek");
  const adapterFolder = "a/stand-in/node_modules/deepseek-harness-acp";
  const files = {
    [`n/stand-in/${windows ? "" : "lib/"}node_modules/npm/bin/npm-cli.js`]: "//",
    "n/stand-in/.cq-install.json": encodeJson({ id: "node", version: NODE_VERSION }),
    "h/stand-in/node_modules/@deepseek-ai/dsh/package.json": "{}",
    "h/stand-in/node_modules/@deepseek-ai/dsh-app-boot/package.json": "{}",
    "h/stand-in/node_modules/@deepseek-ai/dsh-sdk-protocol/package.json": "{}",
    "h/stand-in/.cq-install.json": encodeJson({
      id: "harness",
      version: harnessVersion,
      fingerprint: "1",
    }),
    [`${adapterFolder}/package.json`]: '{"type":"module"}',
    [`${adapterFolder}/src/cli.js`]: `import ${encodeJson(new URL("./fixtures/replayAgent.ts", import.meta.url).href)};\n`,
    "a/stand-in/node_modules/@agentclientprotocol/sdk/package.json": "{}",
    "a/stand-in/.cq-install.json": encodeJson({ id: "adapter", version: PINNED_ADAPTER.version }),
    "active.json": encodeJson({
      schema: 1,
      components: {
        node: { version: NODE_VERSION, directory: "n/stand-in" },
        harness: { version: harnessVersion, directory: "h/stand-in", fingerprint: "1" },
        adapter: { version: PINNED_ADAPTER.version, directory: "a/stand-in" },
      },
    }),
  };
  yield* writeFiles(root, files);
  const executable = yield* HostProcess.ExecutablePath;
  const node = path.join(root, "n", "stand-in", nodeFile);
  yield* fs.makeDirectory(path.dirname(node), { recursive: true });
  yield* fs.link(executable, node).pipe(Effect.catch(() => fs.copyFile(executable, node)));
});

/** The real driver on a stand-in adapter process, which replays frames of the real one. */
const setUp = Effect.fn("test.setUp")(function* (
  input: {
    readonly accounts?: ReadonlyArray<object>;
    readonly settings?: Partial<DeepSeekHarnessSettings>;
    readonly environment?: NodeJS.ProcessEnv;
    readonly harnessVersion?: string;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cq-deepseek-" });
  const work = yield* fs.realPath(directory);
  const setAccounts = (accounts: ReadonlyArray<object>) =>
    fs.writeFileString(
      path.join(work, "status.json"),
      encodeJson({
        state: accounts.some((account) => "active" in account && account.active === true)
          ? "authenticated"
          : "unauthenticated",
        accounts,
      }),
    );
  yield* setAccounts(input.accounts ?? []);
  yield* installStandIn(input.harnessVersion ?? HARNESS_VERSION);
  const host = yield* HostProcess.Environment;
  const instance = yield* DeepSeekHarnessDriver.create({
    instanceId: INSTANCE,
    displayName: undefined,
    environment: [],
    enabled: true,
    config: {
      ...DeepSeekHarnessDriver.defaultConfig(),
      homePath: path.join(work, "home"),
      ...input.settings,
    },
  } satisfies ProviderDriverCreateInput<DeepSeekHarnessSettings>).pipe(
    Effect.provideService(HostProcess.Environment, {
      ...host,
      ...input.environment,
      REPLAY_AGENT_DIR: work,
    }),
  );
  const requests = fs.readFileString(path.join(work, "requests.ndjson")).pipe(
    Effect.map((contents) =>
      contents
        .trim()
        .split("\n")
        .map((line) => decodeRequest(line)),
    ),
    Effect.orElseSucceed(() => []),
  );
  const open = Effect.fn("test.open")(function* (
    name: string,
    options: Partial<AdapterHarness.OpenHarnessOptions> = {},
  ) {
    const harness = yield* AdapterHarness.open(instance.orchestrationAdapter, {
      threadId: ThreadId.make(name),
      providerSessionId: ProviderSessionId.make(`session-${name}`),
      modelSelection: { instanceId: INSTANCE, model: "default" },
      cwd: work,
      ...options,
    });
    return { harness, thread: yield* harness.ensureThread() };
  });
  /** Runs one turn and closes the conversation, which ends its process. */
  const converse = Effect.fn("test.converse")(function* (
    name: string,
    options: Partial<AdapterHarness.OpenHarnessOptions> = {},
    turnOptions: AdapterHarness.StartTurnOptions = {},
  ) {
    const { thread } = yield* open(name, options);
    const { turn } = yield* thread.turn("replay meter", turnOptions);
    return { providerThread: thread.currentProviderThread(), input: turn.input };
  }, Effect.scoped);
  return { instance, requests, setAccounts, open, converse, work, fs, path };
});

// Scope each driver inside the host layer so its background probe and sessions stop before cleanup.
const layerTest = DeepSeekHarnessInstallation.layerFromHost.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ProviderLatestVersions.layer,
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }))),
        ),
      ),
      // Hides a Harness that this computer has installed.
      Layer.effect(
        HostProcess.Environment,
        Effect.map(HostProcess.Environment, (environment) =>
          Object.fromEntries(
            Object.entries(environment).filter(([name]) => !/^(?:PATH|APPDATA)$/iu.test(name)),
          ),
        ),
      ),
    ),
  ),
  Layer.provideMerge(AdapterHarness.testLayer()),
);

const phase = (instance: ProviderInstance, ...phases: ReadonlyArray<string>) =>
  instance.auth!.subscribe("client").pipe(
    Stream.filter((state) => phases.includes(state.phase)),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

describe("DeepSeekHarnessDriver billing", () => {
  const cases = [
    {
      name: "nothing",
      accounts: [],
      expected: { status: "unauthenticated", message: /^Not signed in/u },
    },
    {
      name: "only a saved API key",
      accounts: [KEY],
      expected: {
        status: "unauthenticated",
        type: "apiKey",
        message: /Found a DeepSeek API key/u,
      },
    },
    {
      name: "only a key in the environment, with the adapter's own opt-in",
      accounts: [],
      environment: { DEEPSEEK_API_KEY: "synthetic", DSH_ACP_ALLOW_API_KEY: "1" },
      expected: {
        status: "unauthenticated",
        type: "apiKey",
        message: /Found a DeepSeek API key/u,
      },
    },
    {
      name: "an account beside a key",
      accounts: [ACCOUNT, { ...KEY, active: false }],
      environment: { DEEPSEEK_API_KEY: "synthetic" },
      expected: { status: "authenticated", type: "account" },
    },
    {
      name: "a key the user allowed",
      accounts: [KEY],
      settings: { allowApiKeyBilling: true },
      expected: { status: "authenticated", type: "apiKey" },
    },
    {
      name: "a route the adapter does not name as expected",
      accounts: [{ label: "Something new", active: true }],
      expected: { status: "unknown", message: /Could not read the DeepSeek sign-in/u },
    },
  ] as const;

  it.live.each(cases)("with $name", ({ accounts, expected, ...input }) =>
    Effect.gen(function* () {
      const { instance, requests, open } = yield* setUp({ accounts, ...input });
      const snapshot = yield* instance.snapshot.refresh;
      const allowed = expected.status === "authenticated";
      assert.equal(snapshot.auth.status, expected.status);
      assert.equal(snapshot.auth.type, "type" in expected ? expected.type : undefined);
      assert.equal(snapshot.status === "ready", allowed);
      if ("message" in expected) assert.match(snapshot.message ?? "", expected.message);

      const opened = yield* Effect.exit(open("billing"));
      assert.equal(Exit.isSuccess(opened), allowed);
      if (Exit.isFailure(opened)) {
        assert.include(String(encodeJson(opened.cause)), '"requiresSignIn":true');
      }
      const seen = yield* requests;
      assert.notInclude(
        seen.map((request) => request.method),
        "session/prompt",
      );
      assert.equal(
        seen.some((request) => request.method === "session/new"),
        allowed,
      );
      const allowsKey = "settings" in input;
      assert.isTrue(seen.every((request) => request.allowsApiKey === allowsKey));
      assert.isTrue(seen.every((request) => allowsKey || !request.apiKey));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("DeepSeekHarnessDriver paid key", () => {
  it.live("uses it for automatic messages only after a person agreed to it", () =>
    Effect.gen(function* () {
      const { converse, open, requests, setAccounts } = yield* setUp({
        accounts: [ACCOUNT],
        settings: { allowApiKeyBilling: true },
      });
      const fullAccess = { runtimeMode: "full-access" } as const;
      const promptsSent = requests.pipe(
        Effect.map((seen) => seen.filter(({ method }) => method === "session/prompt").length),
      );
      const { providerThread } = yield* converse("paid", fullAccess);
      const nativeThreadId = providerThread.nativeThreadRef!.nativeId!;
      yield* setAccounts([KEY]);
      const { harness, thread } = yield* open("paid", {
        ...fullAccess,
        initialNativeThreadId: nativeThreadId,
      });
      const failureOf = (terminal: AdapterHarness.TurnTerminalEvent) =>
        terminal.status === "failed" ? (terminal.failure?.message ?? "") : terminal.status;

      for (const _attempt of [1, 2]) {
        const { terminal } = yield* thread.turn("replay meter");
        assert.match(failureOf(terminal), /only a person can choose that/u);
      }
      const { input } = (yield* thread.turn("replay meter")).turn;
      const write = Effect.fn("test.write")(function* (ordinal: number) {
        yield* harness.session.startTurn({
          ...input,
          runId: RunId.make(`run-${ordinal}`),
          runOrdinal: ordinal,
          providerTurnOrdinal: ordinal,
          attemptId: RunAttemptId.make(`attempt-${ordinal}`),
          message: { ...input.message, messageId: MessageId.make(`message-${ordinal}`) },
          sentByPerson: true,
        });
        yield* harness.awaitMatchingEvent(
          (event) => event.type === "turn.terminal" && event.runOrdinal === ordinal,
        );
        return failureOf(harness.terminals().at(-1)!);
      });
      assert.match(yield* write(11), /send the message again yourself/u);
      assert.equal(yield* promptsSent, 1);
      assert.equal(yield* write(12), "completed");
      assert.equal((yield* thread.turn("replay meter")).terminal.status, "completed");
      assert.equal(yield* promptsSent, 3);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("DeepSeekHarnessDriver sign-in", () => {
  it.live("takes the last page's address from another device, then signs out", () =>
    Effect.gen(function* () {
      const { instance, fs, path, work } = yield* setUp();
      const auth = instance.auth!;
      yield* auth.start("client", Effect.void);
      const waiting = yield* phase(instance, "waiting", "failed");
      const interaction = waiting.interaction;
      assert.isTrue(interaction?.type === "browser" && interaction.acceptsCallback === true);
      const address = yield* fs.readFileString(path.join(work, "callback.txt"));
      const complete = (callbackUrl: string) =>
        auth.complete("client", { flowId: waiting.flowId ?? "", callbackUrl });
      const refused = yield* Effect.flip(complete(address.replace(/state=.*/u, "state=other")));
      assert.match(refused.detail, /does not belong to the current sign-in/u);

      yield* complete(address);
      assert.equal((yield* phase(instance, "succeeded", "failed")).phase, "succeeded");
      const ready = yield* instance.snapshot.getSnapshot;
      assert.equal(ready.status, "ready");

      const signedOut = yield* auth.logout(Effect.void);
      assert.match(signedOut.message ?? "", /Other apps/u);
      assert.equal((yield* instance.snapshot.getSnapshot).auth.status, "unauthenticated");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("DeepSeekHarnessDriver setup", () => {
  it.live.each([
    { name: "a managed Harness older than the pinned one", managed: "0.3.0-rc.3", update: true },
    { name: "a compatible global Harness", global: "0.3.0-rc.2", update: false },
    { name: "a compatible Harness folder of the user", folder: "0.3.0-rc.2", update: false },
  ])("offers an update only when it changes something: $name", (example) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const windows = (yield* HostProcess.Platform) === "win32";
      const own = yield* fs.makeTempDirectoryScoped({ prefix: "cq-harness-" });
      const bin = windows ? own : path.join(own, "bin");
      const folder = path.join(own, windows ? "" : "lib", "node_modules", "@deepseek-ai", "dsh");
      const version = example.global ?? example.folder;
      if (version !== undefined) {
        yield* writeFiles(folder, { ...harnessPackage(version), "cli.js": "//" });
      }
      if (example.global !== undefined && !windows) {
        yield* fs.makeDirectory(bin);
        yield* fs.symlink(path.join(folder, "cli.js"), path.join(bin, "dsh"));
      }
      const { instance } = yield* setUp({
        ...(example.managed === undefined ? {} : { harnessVersion: example.managed }),
        ...(example.folder === undefined ? {} : { settings: { harnessPath: folder } }),
      });
      const host = yield* HostProcess.Environment;
      const { snapshot, state } = yield* Effect.all({
        snapshot: instance.snapshot.refresh,
        state: instance.installation!.state,
      }).pipe(
        Effect.provideService(HostProcess.Environment, {
          ...host,
          ...(example.global === undefined ? {} : { PATH: bin }),
        }),
      );
      assert.equal(
        snapshot.version,
        `${PINNED_ADAPTER.version} (Harness ${version ?? example.managed})`,
      );
      assert.equal(snapshot.versionAdvisory?.status, example.update ? "behind_latest" : "current");
      if (example.global === undefined) {
        assert.equal(state.installedVersion, snapshot.version);
        assert.equal(state.version !== state.installedVersion, example.update);
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("says why a computer cannot run it, and offers no install", () =>
    Effect.gen(function* () {
      const { instance } = yield* setUp();
      assert.isUndefined(instance.installation);
      for (const snapshot of [
        yield* instance.snapshot.getSnapshot,
        yield* instance.snapshot.refresh,
      ]) {
        assert.equal(snapshot.availability, "unavailable");
        assert.match(snapshot.unavailableReason ?? "", /not available for this computer/u);
        assert.isFalse(snapshot.setup?.canInstall);
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(
        layerTest.pipe(
          Layer.provideMerge(Layer.succeed(HostProcess.Architecture, "riscv64" as const)),
        ),
      ),
    ),
  );
});

describe("DeepSeekHarnessDriver conversations", () => {
  it.live.each([
    { reopened: "default" as const, turn: "default" as const },
    { reopened: "plan" as const, turn: "default" as const },
    { reopened: "default" as const, turn: "plan" as const },
  ])("reopens a planned conversation in $reopened and runs a $turn turn", ({ reopened, turn }) =>
    Effect.gen(function* () {
      const { converse, fs, path, work } = yield* setUp({ accounts: [ACCOUNT] });
      const savedMode = fs
        .readFileString(path.join(work, "options.json"))
        .pipe(
          Effect.map((saved) => /"configId":"mode".*?"currentValue":"(\w+)"/u.exec(saved)?.[1]),
        );
      const { providerThread } = yield* converse("planned", { interactionMode: "plan" });
      assert.equal(yield* savedMode, "plan");
      yield* converse(
        "planned",
        {
          interactionMode: reopened,
          runtimeMode: "full-access",
          initialNativeThreadId: providerThread.nativeThreadRef!.nativeId!,
        },
        { runtimePolicy: { interactionMode: turn } },
      );
      assert.equal(yield* savedMode, turn);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("keeps a conversation that another app has open, and continues it afterwards", () =>
    Effect.gen(function* () {
      const { converse, open, fs, path, work } = yield* setUp({ accounts: [ACCOUNT] });
      const known = yield* converse("shared");
      const elsewhere = path.join(work, "open-elsewhere");
      yield* fs.writeFileString(elsewhere, "");
      const { harness } = yield* open("shared", {
        initialNativeThreadId: known.providerThread.nativeThreadRef!.nativeId!,
      });
      const resume = harness.session.resumeThread({
        providerThread: known.providerThread,
        threadId: harness.defaultThreadId,
      });
      const refused = yield* Effect.flip(resume);
      assert.equal(refused._tag, "ProviderAdapterThreadInUseError");
      assert.match(refused.message, /Close it there, then send your message again/u);

      const notStarted = yield* Effect.flip(
        harness.session.startTurn({ ...known.input, providerThread: known.providerThread }),
      );
      assert.isTrue(
        notStarted._tag === "ProviderAdapterTurnStartError" && notStarted.refusedBeforePrompt,
      );
      // The server takes a failed session/resume anywhere in the cause for a lost conversation.
      assert.notInclude(String(encodeJson(notStarted)), "session/resume");

      yield* fs.remove(elsewhere);
      const resumed = yield* resume;
      assert.equal(
        resumed.nativeThreadRef?.nativeId,
        known.input.providerThread.nativeThreadRef?.nativeId,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("explains once why Windows stops commands in this folder", () =>
    Effect.gen(function* () {
      const { open } = yield* setUp({ accounts: [ACCOUNT] });
      const { harness, thread } = yield* open("sandbox", { runtimeMode: "auto-accept-edits" });
      yield* thread.turn("replay shell");
      yield* thread.turn("replay shell");
      const notices = harness
        .eventsOf("turn_item.updated")
        .flatMap(({ turnItem }) => (turnItem.type === "system_notice" ? [turnItem.message] : []));
      assert.equal(notices.length, 1);
      assert.match(notices[0]!, /changed no files.*Supervised.*Full access.*icacls "/su);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("replays a turn, an edit, a steer, a teammate and a compaction", () =>
    Effect.gen(function* () {
      const { instance, open, requests } = yield* setUp({ accounts: [ACCOUNT] });
      yield* instance.snapshot.refresh;
      const { harness, thread } = yield* open("replay");
      const plain = yield* thread.turn("replay meter");
      assert.equal(plain.terminal.status, "completed");
      assert.include(harness.assistantText(plain.turn), "Answer meter");
      assert.include(harness.providerTurns().at(-1)?.turnTokenUsage, {
        inputTokens: 112,
        outputTokens: 16,
      });

      const edit = yield* thread.turn("replay edit");
      const change = harness.turnItems(edit.turn).find((item) => item.type === "file_change");
      assert.equal(change?.status, "completed");
      assert.include(change?.type === "file_change" ? change.diffStr : "", "+orchard-922");

      const steered = yield* thread.startTurn("replay steer");
      yield* harness.awaitMatchingEvent(
        (event) => event.type === "message.updated" && event.message.text.includes("steer-window"),
      );
      yield* steered.steer("steered text");
      assert.equal((yield* steered.awaitTerminal()).status, "completed");
      assert.include(harness.assistantText(steered), "Answer steered text");
      assert.match(harness.providerTurns().at(-1)?.nativeTurnRef?.nativeId ?? "", /^steer-/u);

      yield* thread.turn("replay teammate");
      assert.deepEqual(
        harness
          .subagents()
          .map((subagent) => [subagent.status, subagent.prompt])
          .at(-1),
        ["completed", "team-fixture-report"],
      );

      const compacted = yield* thread.compact();
      yield* compacted.awaitTerminal();
      assert.isTrue(harness.turnItems(compacted).some((item) => item.type === "compaction"));
      yield* harness.assertCanonicalInvariants();
      const presets = (yield* requests).filter(
        (request) => request.method === "session/set_config_option",
      );
      assert.include(encodeJson(presets[0]?.params), "read-only");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("forks from an earlier message in the source's own process", () =>
    Effect.gen(function* () {
      const { instance, open, requests } = yield* setUp({ accounts: [ACCOUNT] });
      yield* instance.snapshot.refresh;
      const source = yield* open("source");
      yield* source.thread.turn("replay meter");
      yield* source.thread.turn("replay edit");
      const turns = source.harness.providerTurns();
      const target = yield* open("target");
      const forked = yield* target.harness.session.forkThread({
        sourceProviderThread: source.thread.currentProviderThread(),
        sourceProviderTurns: turns,
        providerTurnId: turns[0]!.id,
        targetThreadId: ThreadId.make("target"),
      });
      const fork = (yield* requests).find((request) => request.method === "session/fork");
      assert.include(encodeJson(fork?.params), turns[0]!.nativeTurnRef!.nativeId!);
      assert.notEqual(
        forked.nativeThreadRef?.nativeId,
        source.thread.currentProviderThread().nativeThreadRef?.nativeId,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
