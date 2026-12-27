import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ZCODE_ADAPTER_REPOSITORY, zcodeAdapterAsset } from "./release.ts";

/** What `--doctor` of the adapter 0.1.4 printed for a real ZCode Desktop 4.2.0 and 4.2.1. */
export const doctorReport = (
  state: "signedIn" | "signedOut" | "limited",
): { readonly code: number; readonly stdout: string; readonly stderr: string } => {
  const limited = state === "limited";
  const version = limited ? "4.2.1" : "4.2.0";
  return {
    code: state === "signedOut" ? 1 : 0,
    stdout: [
      `ZCode Desktop ${version} · Node v24.16.0`,
      `Runtime · installed ${version}`,
      limited
        ? "No verified runtime has been retained for this channel."
        : "No copy has been retained yet.",
      "Z.ai Individual Coding Plan only · account:zai-individual-coding-plan",
      "Models · GLM-5.4, GLM-5.3, GLM-5.3-Flash",
      limited
        ? "ACP runtime controls · unavailable on this Desktop build"
        : "ACP runtime controls · verified",
      "New sessions start in build mode. API-key fallback and alternate providers are disabled.",
      ...(state === "signedOut" ? [] : ["Z.ai OAuth login found in ZCode Desktop."]),
    ].join("\n"),
    stderr:
      state === "signedOut"
        ? "ZCode ACP · Sign in to the Z.ai Individual Coding Plan with OAuth in ZCode Desktop. No API key or other provider will be used."
        : "",
  };
};

const select = (
  configId: string,
  name: string,
  currentValue: string,
  values: ReadonlyArray<string>,
) => ({
  configId,
  name,
  type: "select",
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});
const ACP_RESULTS = {
  v2: {
    protocolVersion: 2,
    info: { name: "zcode-acp", version: "0.1.4" },
    capabilities: {
      session: {
        list: {},
        prompt: { image: {} },
        additionalDirectories: {},
        title: {},
        delete: {},
        fork: {},
      },
    },
  },
  session: {
    sessionId: "probe-session",
    configOptions: [
      { ...select("model", "Model", "GLM-5.4", ["GLM-5.4", "GLM-5.3"]), category: "model" },
      select("mode", "Mode", "default", ["default", "plan"]),
      select("permissions", "Permissions", "build", ["build", "edit", "guarded", "yolo"]),
      select("thought", "Thought", "max", ["low", "high", "max"]),
      select("context", "Context", "auto", ["auto", "standard", "lean"]),
      select("toolLoading", "Tool loading", "auto", ["auto", "on-demand", "direct"]),
      { configId: "teamwork", name: "Agent teamwork", type: "boolean", currentValue: false },
      select("routing", "Model routing", "manual", [
        "manual",
        "quality",
        "balanced",
        "economy",
        "adaptive",
      ]),
      select("workerMode", "Worker execution", "background", ["background", "wait", "auto"]),
      select("maxWorkers", "Concurrent workers", "unlimited", [
        "unlimited",
        "1",
        "2",
        "3",
        "4",
        "6",
        "8",
      ]),
      select("background", "Background results", "quiet", ["quiet", "notify"]),
      select("workerModel", "Worker model", "profile", [
        "profile",
        "parent",
        "GLM-5.4",
        "GLM-5.3",
        "GLM-5.3-Flash",
      ]),
      select("autoCompact", "Proactive compaction", "off", ["off", "70", "80", "90"]),
    ],
  },
  commands: ["budget", "isolation", "compact", "model"].map((name) => ({
    name,
    description: `The adapter's words for ${name}`,
  })),
  sessions: [
    { sessionId: "sess_ours", cwd: "/work", title: "<t3_code_instructions>" },
    { sessionId: "sess_other", cwd: "/work", title: "From ZCode Desktop" },
  ],
  usage: {
    glm: {
      kind: "success",
      level: "max",
      items: [{ key: "credit_5h", usedPercent: 42 }],
    },
  },
};

/** Stands in for zcode-acp.exe and writes down everything it is asked. */
const FAKE_ADAPTER = `
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [folder, ...args] = process.argv.slice(2);
const note = (entry) => appendFileSync(folder + "/asked.jsonl", JSON.stringify(entry) + "\\n");
const state = JSON.parse(readFileSync(folder + "/state.json", "utf8"));
note({ asked: args[0] ?? "acp", variables: Object.keys(process.env) });
if (args[0] === "--version") console.log("0.1.4");
if (args[0] === "--doctor") {
  process.stdout.write(state.doctor.stdout);
  process.stderr.write(state.doctor.stderr);
  process.exitCode = state.doctor.code;
}
if (args.length === 0) {
  const send = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    note({ asked: method });
    if (method === "initialize") {
      send({ id, result: params.protocolVersion === 2 ? state.acp.v2 : { protocolVersion: 1 } });
    } else if (method === "session/new") {
      const update = {
        sessionUpdate: "available_commands_update",
        availableCommands: state.acp.commands,
      };
      send({ method: "session/update", params: { sessionId: "probe-session", update } });
      send({ id, result: state.acp.session });
    } else if (method === "session/list") send({ id, result: { sessions: state.acp.sessions } });
    else if (method === "account/usage_stats") send({ id, result: state.acp.usage });
    else if (id !== undefined) send({ id, result: {} });
  });
}
`;

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeAsked = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      asked: Schema.String,
      variables: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
);

/** A Windows home folder with, at first, neither the adapter nor ZCode Desktop. */
export const makeZCodeHome = Effect.fn("test.makeZCodeHome")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "cq-zcode-" });
  const localAppData = path.join(home, "AppData", "Local");
  const desktop = path.join(localAppData, "Programs", "ZCode");
  const write = Effect.fnUntraced(function* (file: string, text: string) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, text);
  });
  yield* write(path.join(home, "adapter.mjs"), FAKE_ADAPTER);
  return {
    home,
    desktop,
    localAppData,
    programFiles: path.join(home, "Program Files"),
    write,
    setDoctor: (doctor: ReturnType<typeof doctorReport>) =>
      write(path.join(home, "state.json"), encodeJson({ doctor, acp: ACP_RESULTS })),
    /** What the adapter's own Setup leaves behind. */
    addChannel: Effect.gen(function* () {
      const channel = path.join(home, ".zcode-acp", "installs", "stable");
      const version = "0.1.4-0123456789abcdef";
      yield* write(path.join(channel, "current.json"), encodeJson({ current: version }));
      yield* write(path.join(channel, "zcode-acp.exe"), "exe");
      yield* write(path.join(channel, "launch.mjs"), "launch");
      yield* write(path.join(channel, version, "dist", "cli.js"), "cli");
      return path.join(channel, "zcode-acp.exe");
    }),
    addDesktop: Effect.gen(function* () {
      yield* write(path.join(desktop, "ZCode.exe"), "exe");
      yield* write(path.join(desktop, "resources", "glm", "zcode.cjs"), "runtime");
      yield* write(
        path.join(desktop, "resources", "config", "provider", "zcode-builtin.json"),
        "{}",
      );
    }),
    asked: fs.readFileString(path.join(home, "asked.jsonl")).pipe(
      Effect.orElseSucceed(() => ""),
      Effect.map((text) =>
        text
          .split("\n")
          .filter(Boolean)
          .map((line) => decodeAsked(line)),
      ),
    ),
  };
});
export type ZCodeHome = Effect.Success<ReturnType<typeof makeZCodeHome>>;

/** A program that prints `stdout` and ends well once `done` is over. */
export const finishedProcess = (stdout = "", done: Effect.Effect<void> = Effect.void) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.as(done, ChildProcessSpawner.ExitCode(0)),
    exitStatus: Effect.as(done, { _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.encodeText(Stream.make(stdout)),
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

const RELEASE_SHA256 = "a".repeat(64);
/** What GitHub and the checksum files say about these releases of the adapter. */
export const adapterReleases =
  (...versions: ReadonlyArray<string>) =>
  (url: string) =>
    url.endsWith(".sha256")
      ? RELEASE_SHA256
      : encodeJson(
          versions.map((version) => {
            const folder = `https://github.com/${ZCODE_ADAPTER_REPOSITORY}/releases/download/v${version}`;
            const name = zcodeAdapterAsset(version);
            return {
              tag_name: `v${version}`,
              draft: false,
              prerelease: false,
              assets: [name, `${name}.sha256`].map((file) => ({
                name: file,
                size: 12,
                digest: `sha256:${RELEASE_SHA256}`,
                browser_download_url: `${folder}/${file}`,
              })),
            };
          }),
        );

interface World {
  readonly home: ZCodeHome;
  /** Where Windows remembers a ZCode Desktop. */
  readonly desktopFolders?: ReadonlyArray<string>;
  readonly platform?: NodeJS.Platform;
  readonly variables?: Readonly<Record<string, string>>;
  /** Every program other than the adapter. None may start unless a test expects it. */
  readonly run?: (
    command: ChildProcess.StandardCommand,
  ) => Effect.Effect<ChildProcessSpawner.ChildProcessHandle>;
  readonly download?: (url: string) => string;
}

/** The server's services on a computer of our own making: nothing real starts or is reached. */
export const zcodeWorld = ({
  home,
  platform = "win32",
  variables = {},
  desktopFolders = [],
  run = (command) => Effect.die(`Unexpected program: ${command.command}`),
  download = (url) => {
    throw new Error(`Unexpected request: ${url}`);
  },
}: World) =>
  TestProviderHost.layer({
    runBackgroundWork: false,
    settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
  }).pipe(
    Layer.provideMerge(IdAllocator.layer),
    Layer.provideMerge(McpProviderSessions.layer),
    Layer.provideMerge(ProviderLatestVersions.layer),
    Layer.provideMerge(
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
    Layer.provideMerge(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() =>
            HttpClientResponse.fromWeb(request, new Response(download(request.url))),
          ),
        ),
      ),
    ),
    Layer.provideMerge(
      Layer.effect(
        ChildProcessSpawner.ChildProcessSpawner,
        Effect.map(ChildProcessSpawner.ChildProcessSpawner, (real) =>
          ChildProcessSpawner.make((command) => {
            if (command._tag !== "StandardCommand") return Effect.die("Unexpected pipe");
            if (command.args.some((arg) => String(arg).includes("InstallLocation"))) {
              return Effect.succeed(finishedProcess(Base64.encode(desktopFolders.join("\n"))));
            }
            return command.command.endsWith("zcode-acp.exe")
              ? real.spawn(
                  ChildProcess.make(
                    process.execPath,
                    [`${home.home}/adapter.mjs`, home.home, ...command.args],
                    { ...command.options, cwd: home.home },
                  ),
                )
              : run(command);
          }),
        ),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, platform),
        Layer.succeed(HostProcess.Architecture, "x64"),
        Layer.succeed(HostProcess.HomeDirectory, home.home),
        Layer.succeed(HostProcess.Environment, {
          ...process.env,
          USERPROFILE: home.home,
          LOCALAPPDATA: home.localAppData,
          ProgramFiles: home.programFiles,
          ProgramW6432: home.programFiles,
          ...variables,
        }),
      ),
    ),
  );
