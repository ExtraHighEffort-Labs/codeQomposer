import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { ProviderInstallationError } from "./installation.ts";

const OUTPUT_TAIL_LENGTH = 6_000;
const MAX_STDOUT_LENGTH = 16 * 1024 * 1024;

const SYSTEM_ENV_KEYS = new Set([
  "SYSTEMROOT",
  "WINDIR",
  "SYSTEMDRIVE",
  "COMSPEC",
  "PATHEXT",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TZ",
]);

/** The host variables a child needs to run at all, without the user's keys, options or home. */
export function systemEnvironment(
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const host = stripAppImageRuntimeEnv(environment);
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(host)) {
    if (value !== undefined && SYSTEM_ENV_KEYS.has(key.toUpperCase())) result[key] = value;
  }
  if (platform === "win32") {
    const root = host["SystemRoot"] ?? host["windir"] ?? "C:\\Windows";
    result["Path"] = `${root}\\System32;${root}`;
  } else {
    result["PATH"] = host["PATH"] || "/usr/bin:/bin:/usr/sbin:/sbin";
  }
  return result;
}

/** Removes credentials from command output before it is kept for diagnostics. */
const redactOutput = (text: string) =>
  text
    .replace(/(\b[a-z][a-z\d+.-]*:\/\/)[^\s/@]+@/giu, "$1[redacted]@")
    .replace(/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/giu, "$1")
    .replace(
      /((?:_auth|authorization|token|password|secret|api[_-]?key)\w*["']?\s*[=:]\s*)\S+/giu,
      "$1[redacted]",
    );

/** Kept as the cause of a failed step, so logs show why without the user seeing raw output. */
class InstallCommandFailure extends Schema.TaggedError<InstallCommandFailure>()(
  "InstallCommandFailure",
  { exitCode: Schema.Number, outputTail: Schema.String },
) {
  override get message(): string {
    return `The command exited with code ${this.exitCode}.\n${this.outputTail}`;
  }
}

const errorCode = (cause: unknown): string | undefined => {
  for (let current = cause, depth = 0; depth < 6; depth++) {
    if (typeof current !== "object" || current === null) return undefined;
    if ("code" in current && typeof current.code === "string") return current.code;
    if ("reason" in current && typeof current.reason === "object") current = current.reason;
    else if ("cause" in current) current = current.cause;
    else return undefined;
  }
  return undefined;
};

const CERTIFICATE_CODE =
  /SELF_SIGNED_CERT|UNABLE_TO_(?:VERIFY_LEAF_SIGNATURE|GET_ISSUER_CERT)|CERT_(?:HAS_EXPIRED|UNTRUSTED|NOT_YET_VALID)|DEPTH_ZERO/u;
const DISK_FULL_CODE = /\b(?:ENOSPC|EDQUOT)\b/u;
const LOCKED_CODE = /\b(?:EPERM|EBUSY|EACCES|ENOTEMPTY)\b/u;

const certificateFailure = (displayName: string) =>
  `The ${displayName} download was stopped because this network's certificate is not trusted. If your company inspects traffic, set NODE_EXTRA_CA_CERTS to its certificate file, restart codeQomposer and try again.`;

export const describeCertificateFailure = (cause: unknown, displayName: string) =>
  CERTIFICATE_CODE.test(errorCode(cause) ?? "") ? certificateFailure(displayName) : undefined;

/** Specific text for a failure whose error codes appear in `text`, or undefined if none do. */
export function describeFailureCode(
  text: string,
  displayName: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (DISK_FULL_CODE.test(text)) {
    return `There is not enough disk space for ${displayName}. Free some space, then try again.`;
  }
  if (CERTIFICATE_CODE.test(text)) return certificateFailure(displayName);
  if (LOCKED_CODE.test(text)) {
    return platform === "win32"
      ? `Windows blocked access to the ${displayName} files. Antivirus or another program may be using them. Wait a moment, then try again.`
      : `codeQomposer is not allowed to write the ${displayName} files. Check the folder's permissions, then try again.`;
  }
  if (/\bEROFS\b/u.test(text)) {
    return `The codeQomposer folder is read-only, so ${displayName} cannot be installed there.`;
  }
  if (/\bENAMETOOLONG\b/u.test(text)) {
    return `The codeQomposer folder path is too long for ${displayName}. Move codeQomposer's data folder to a shorter path, then try again.`;
  }
  return undefined;
}

export const describeFailureCause = (
  cause: unknown,
  displayName: string,
  platform: NodeJS.Platform,
) => describeFailureCode(errorCode(cause) ?? "", displayName, platform);

export const isLockedFileError = (error: PlatformError.PlatformError) =>
  ["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"].includes(errorCode(error) ?? "");

export interface InstallCommand {
  readonly operation: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  /** The child's whole environment. Nothing is inherited. */
  readonly env: NodeJS.ProcessEnv;
  readonly timeout: Duration.Input;
  /** What the user reads when the command fails, unless `describeFailure` knows better. */
  readonly failure: string;
  readonly timeoutFailure: string;
  readonly describeFailure?: (outputTail: string, exitCode: number) => string | undefined;
  /** Each line of stderr as it arrives, before redaction. */
  readonly onErrorLine?: (line: string) => Effect.Effect<void>;
}

export interface InstallCommandResult {
  readonly stdout: string;
  /** The redacted end of stdout and stderr together. */
  readonly outputTail: string;
}

/** Runs one executable without a shell. Interrupting it stops the whole process tree. */
export const runInstallCommand = Effect.fn("providerInstallation.runCommand")(
  function* (input: InstallCommand) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    let tail = "";
    const keep = (text: string) => {
      tail = (tail + text).slice(-OUTPUT_TAIL_LENGTH);
    };
    const failed = (cause: unknown, detail = input.failure) =>
      new ProviderInstallationError({ operation: input.operation, detail, cause });
    const child = yield* spawner
      .spawn(
        ChildProcess.make(input.command, input.args, {
          ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
          env: input.env,
          extendEnv: false,
          shell: false,
          stdin: "ignore",
          forceKillAfter: "3 seconds",
        }),
      )
      .pipe(Effect.mapError((cause) => failed(cause)));
    let stdout = "";
    const readStdout = child.stdout.pipe(
      Stream.decodeText(),
      Stream.runForEach((text) =>
        Effect.suspend(() => {
          keep(text);
          stdout += text;
          return stdout.length > MAX_STDOUT_LENGTH ? Effect.fail(failed(undefined)) : Effect.void;
        }),
      ),
    );
    const readStderr = child.stderr.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => {
        keep(`${line}\n`);
        return input.onErrorLine?.(line) ?? Effect.void;
      }),
    );
    const [, , exitCode] = yield* Effect.all([readStdout, readStderr, child.exitCode], {
      concurrency: "unbounded",
    }).pipe(Effect.catchTags({ PlatformError: (cause) => Effect.fail(failed(cause)) }));
    const outputTail = redactOutput(tail).trim();
    if (exitCode !== 0) {
      return yield* failed(
        new InstallCommandFailure({ exitCode, outputTail }),
        input.describeFailure?.(outputTail, exitCode) ?? input.failure,
      );
    }
    return { stdout, outputTail } satisfies InstallCommandResult;
  },
  Effect.scoped,
  (effect, input) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: input.timeout,
        orElse: () =>
          Effect.fail(
            new ProviderInstallationError({
              operation: input.operation,
              detail: input.timeoutFailure,
            }),
          ),
      }),
    ),
);
