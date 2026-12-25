import {
  DEFAULT_TIMEOUT_MS,
  resolveProviderProbeTimeoutMs,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";

import { zcodeProbeEnvironment } from "./launch.ts";

/** What `zcode-acp.exe --doctor` says about this computer. It reads local files only. */
export interface ZCodeDoctorReport {
  readonly desktopVersion: string | null;
  /** `retained` is the adapter's own copy of a checked ZCode, used after ZCode Desktop updated. */
  readonly runtime: "installed" | "retained";
  readonly runtimeVersion: string | null;
  readonly runtimeNote: string | null;
  /** False for a ZCode build the adapter has not checked, which runs without worker controls. */
  readonly verified: boolean;
  /** The whole report, so anything that changed in it starts a new look at models and commands. */
  readonly text: string;
}

export type ZCodeCheck =
  | { readonly type: "signedIn" | "signedOut"; readonly report: ZCodeDoctorReport }
  /** The adapter or ZCode Desktop is missing, so there was nothing to ask. */
  | { readonly type: "notInstalled" }
  | { readonly type: "failed"; readonly message: string };

const known = (version: string | undefined) =>
  version === undefined || version === "unknown" ? null : version;

function parseReport(stdout: string): ZCodeDoctorReport | null {
  const lines = stdout.split(/\r?\n/u).map((line) => line.trim());
  const runtimeAt = lines.findIndex((line) => line.startsWith("Runtime · "));
  const runtime = /^Runtime · (installed|retained) (\S+)$/u.exec(lines[runtimeAt] ?? "");
  const controls = lines.find((line) => line.startsWith("ACP runtime controls · "));
  if (runtime === null || controls === undefined) return null;
  const note = lines[runtimeAt + 1] ?? "";
  return {
    desktopVersion: known(/^ZCode Desktop (\S+)/u.exec(lines[0] ?? "")?.[1]),
    runtime: runtime[1] === "retained" ? "retained" : "installed",
    runtimeVersion: known(runtime[2]),
    runtimeNote: note === "" || note.includes("Coding Plan only") ? null : note,
    verified: controls.endsWith("verified"),
    text: lines.join("\n"),
  };
}

const failed = (message: string): ZCodeCheck => ({ type: "failed", message });

export const isZCodeSignInText = (text: string) =>
  /Sign in to the [\w.]+ Individual Coding Plan|Coding Plan login/iu.test(text);

/** The adapter has no error codes, so its fixed sentences tell the failures apart. */
export function readZCodeDoctor(result: {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}): ZCodeCheck {
  const report = parseReport(result.stdout);
  if (report !== null && result.code === 0) return { type: "signedIn", report };
  if (report !== null && isZCodeSignInText(result.stderr)) return { type: "signedOut", report };
  // The launcher names ZCode Desktop here too, since it runs on the Node.js inside it.
  if (/Node\.js 24/iu.test(result.stderr)) {
    return failed(
      "The ZCode adapter found no Node.js to run on. If ZCode Desktop is updating, wait for it to finish, then check again. Otherwise update ZCode Desktop, or install Node.js 24 or newer for Windows x64.",
    );
  }
  // Only asked when its files are there, so they are being replaced or cannot be read.
  if (/Install ZCode Desktop/iu.test(result.stderr)) {
    return failed(
      "The ZCode adapter cannot read ZCode Desktop's files. If ZCode Desktop is updating, wait for it to finish, then check again. Otherwise repair ZCode Desktop.",
    );
  }
  if (/catalog could not be verified|subscription model is unavailable/iu.test(result.stderr)) {
    return failed(
      "ZCode Desktop's model list could not be read. Open ZCode Desktop, let it update, then check again.",
    );
  }
  if (/incomplete or damaged|Extract the complete|Reinstall ZCode ACP/iu.test(result.stderr)) {
    return failed(
      "The ZCode adapter is damaged. Reinstall it, or run its own Setup again, then check again.",
    );
  }
  if (/retained runtime|replacing its/iu.test(result.stderr)) {
    return failed("ZCode is still preparing its saved runtime. Wait a minute, then check again.");
  }
  return failed(
    "The ZCode adapter did not finish its check. Restart ZCode Desktop, then try again.",
  );
}

/** Never contacts Z.ai, starts ZCode or uses the plan. */
export const runZCodeDoctor = Effect.fn("ZCode.runDoctor")(function* (input: {
  readonly executable: string;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const timeoutMs = resolveProviderProbeTimeoutMs(
    "zcode",
    // Windows can scan the runtime again after an update, which takes the first check longer.
    DEFAULT_TIMEOUT_MS * 5,
    input.environment,
  );
  return yield* spawnAndCollect(
    input.executable,
    ChildProcess.make(input.executable, ["--doctor"], {
      env: zcodeProbeEnvironment(input.environment),
      extendEnv: false,
      shell: false,
      stdin: "ignore",
    }),
  ).pipe(
    Effect.map(readZCodeDoctor),
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.succeed(
          failed(
            `The ZCode adapter did not answer within ${timeoutMs / 1_000} seconds. Antivirus may be checking it. Wait a minute, then check again.`,
          ),
        ),
    }),
    Effect.orElseSucceed(() =>
      failed(
        "The ZCode adapter could not start. Antivirus may have blocked it. Reinstall it, or check the adapter path in the provider's settings.",
      ),
    ),
  );
});
