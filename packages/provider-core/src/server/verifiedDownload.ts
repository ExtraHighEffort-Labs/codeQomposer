// oxlint-disable effecttsgo/node-builtin-import -- Effect has no incremental digest.
import { cliArchiveTarCommand } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as NodeCrypto from "node:crypto";

import { ProviderInstallationError } from "./installation.ts";
import {
  describeCertificateFailure,
  describeFailureCause,
  describeFailureCode,
  runInstallCommand,
  systemEnvironment,
} from "./managedInstallationCommand.ts";
import {
  describeHttpStatus,
  describeInterruptedDownload,
  readDownloadProxy,
  withDownloadProxy,
} from "./managedInstallationNetwork.ts";

const PROGRESS_INTERVAL_MS = 250;
const MAX_ARCHIVE_ENTRIES = 50_000;

const failure = (operation: string, detail: string, cause?: unknown) =>
  new ProviderInstallationError({ operation, detail, ...(cause === undefined ? {} : { cause }) });

export interface VerifiedDownload {
  readonly displayName: string;
  /** HTTPS, or HTTP on this machine. */
  readonly url: string;
  /** Lowercase or uppercase hex. */
  readonly sha256: string;
  readonly destination: string;
  readonly maxBytes: number;
  /** The exact size, when the release records one. */
  readonly bytes?: number;
  /** For the whole transfer. Defaults to 45 minutes. */
  readonly timeout?: Duration.Input;
  /** How long the server may send nothing. Defaults to one minute. */
  readonly idleTimeout?: Duration.Input;
  /** At most every 250 ms, and once at the end. */
  readonly onProgress?: (downloadedBytes: number) => Effect.Effect<void>;
}

function isAllowedUrl(value: string): boolean {
  const url = URL.parse(value);
  return (
    url?.protocol === "https:" ||
    (url?.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
  );
}

/** Streams a pinned file to `destination` and returns its size. A failed file is never left there. */
export const downloadVerified = Effect.fn("verifiedDownload.download")(function* (
  input: VerifiedDownload,
) {
  const http = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const { displayName } = input;
  if (!isAllowedUrl(input.url)) {
    return yield* failure("download", `The ${displayName} download address is not secure.`);
  }
  const proxy = yield* readDownloadProxy();
  const hash = NodeCrypto.createHash("sha256");
  const maxBytes = input.bytes ?? input.maxBytes;
  let downloadedBytes = 0;
  let reportedAt = yield* Clock.currentTimeMillis;
  const stalled = () =>
    failure(
      "download",
      `The ${displayName} download stopped responding. Check your internet connection, then try again.`,
    );
  const transfer = Effect.gen(function* () {
    const response = yield* http.execute(HttpClientRequest.get(input.url)).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeoutOrElse({
        duration: input.idleTimeout ?? "1 minute",
        orElse: () => Effect.fail(stalled()),
      }),
    );
    yield* response.stream.pipe(
      Stream.timeoutOrElse({
        duration: input.idleTimeout ?? "1 minute",
        orElse: () => Stream.fail(stalled()),
      }),
      Stream.tap(
        // Per chunk, so it shares the download's span.
        Effect.fnUntraced(function* (chunk) {
          downloadedBytes += chunk.byteLength;
          if (downloadedBytes > maxBytes) {
            return yield* failure(
              "download",
              `The ${displayName} download is larger than its published size, so nothing was installed.`,
            );
          }
          hash.update(chunk);
          const now = yield* Clock.currentTimeMillis;
          if (now - reportedAt >= PROGRESS_INTERVAL_MS) {
            reportedAt = now;
            yield* input.onProgress?.(downloadedBytes) ?? Effect.void;
          }
        }),
      ),
      Stream.run(fs.sink(input.destination, { flag: "wx", mode: 0o600 })),
    );
  }).pipe(
    (requests) => withDownloadProxy(requests, proxy),
    Effect.timeoutOrElse({
      duration: input.timeout ?? "45 minutes",
      orElse: () =>
        Effect.fail(failure("download", `The ${displayName} download took too long. Try again.`)),
    }),
    Effect.catchTags({
      HttpClientError: (cause) =>
        Effect.fail(
          failure(
            "download",
            cause.reason._tag === "StatusCodeError"
              ? describeHttpStatus(displayName, cause.reason.response.status)
              : (describeCertificateFailure(cause, displayName) ??
                  describeInterruptedDownload(displayName, proxy, cause)),
            cause,
          ),
        ),
      PlatformError: (cause) =>
        Effect.fail(
          failure(
            "download",
            describeFailureCause(cause, displayName, platform) ??
              `Could not save the ${displayName} download. Check disk space and folder access, then try again.`,
            cause,
          ),
        ),
    }),
  );
  const check = Effect.gen(function* () {
    if (input.bytes !== undefined && downloadedBytes !== input.bytes) {
      return yield* failure(
        "download",
        `The ${displayName} download was cut short, so nothing was installed. Try again.`,
      );
    }
    if (hash.digest("hex") !== input.sha256.toLowerCase()) {
      return yield* failure(
        "download",
        `The ${displayName} download did not match its published SHA-256 checksum, so nothing was installed. Try again. If it keeps happening, a proxy or antivirus may be changing downloads.`,
      );
    }
    yield* input.onProgress?.(downloadedBytes) ?? Effect.void;
    return downloadedBytes;
  });
  return yield* transfer.pipe(
    Effect.andThen(check),
    Effect.onError(() => fs.remove(input.destination, { force: true }).pipe(Effect.ignore)),
  );
});

export interface ArchiveExtraction {
  readonly displayName: string;
  readonly archive: string;
  readonly format: "zip" | "tar.gz";
  /** An existing directory. */
  readonly destination: string;
  /** Leading folders to drop, such as an archive's single top folder. */
  readonly stripComponents?: number;
  /** Accepts symbolic links whose targets stay inside `destination`. Hard links never are. */
  readonly allowRelativeLinks?: boolean;
  readonly maxEntries?: number;
}

const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/iu;

const isSafePart = (part: string, platform: NodeJS.Platform) =>
  part !== "" &&
  part !== "." &&
  part !== ".." &&
  !part.includes(":") &&
  (platform !== "win32" || (!/[. ]$/u.test(part) && !WINDOWS_DEVICE_NAME.test(part)));

/**
 * Whether every listed entry stays inside the extraction folder. `names` and `details` are the
 * lines of `tar -t` and `tar -tv`, which list the same entries in the same order. Tar escapes
 * unusual characters with a backslash, so those entries are refused too.
 */
export function isSafeArchiveListing(input: {
  readonly names: ReadonlyArray<string>;
  readonly details: ReadonlyArray<string>;
  readonly platform: NodeJS.Platform;
  readonly stripComponents: number;
  readonly allowRelativeLinks: boolean;
}): boolean {
  const { names, details, platform, stripComponents } = input;
  if (names.length === 0 || names.length !== details.length) return false;
  const links = new Set<string>();
  const paths: Array<ReadonlyArray<string>> = [];
  for (const [index, name] of names.entries()) {
    const parts = name.replace(/\/$/u, "").split("/");
    if (name.includes("\\") || !parts.every((part) => isSafePart(part, platform))) return false;
    const kept = parts.slice(stripComponents).map((part) => part.toLowerCase());
    paths.push(kept);
    const detail = details[index] ?? "";
    if (detail.startsWith("-") || detail.startsWith("d")) {
      if (detail.includes(` ${name} link to `)) return false;
      continue;
    }
    if (!detail.startsWith("l") || !input.allowRelativeLinks) return false;
    const marker = ` ${name} -> `;
    const start = detail.indexOf(marker);
    if (start < 0) return false;
    const target = detail.slice(start + marker.length).split("/");
    // Only leading `..` parts can be judged from the listing: later ones could follow another link.
    const up = target.findIndex((part) => part !== "..");
    const down = up < 0 ? [] : target.slice(up);
    if ((up < 0 ? target.length : up) > kept.length - 1) return false;
    if (target.join("/").includes("\\") || !down.every((part) => isSafePart(part, platform))) {
      return false;
    }
    links.add(kept.join("/"));
  }
  return paths.every((parts) =>
    parts.every((_, index) => index === 0 || !links.has(parts.slice(0, index).join("/"))),
  );
}

/** Lists an archive, refuses anything that could write outside `destination`, then unpacks it. */
export const extractArchive = Effect.fn("verifiedDownload.extract")(function* (
  input: ArchiveExtraction,
) {
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const path = yield* Path.Path;
  const { displayName } = input;
  if (input.format === "zip" && platform !== "win32" && platform !== "darwin") {
    return yield* failure("extract", `${displayName} cannot be unpacked on this system.`);
  }
  const env = systemEnvironment(environment, platform);
  const compression = input.format === "tar.gz" ? ["-z"] : [];
  // Windows' tar reads its arguments in the system code page, so a folder named outside it, such as
  // a user's own name, cannot be an argument. The working folder has no such limit.
  const archive = path.relative(input.destination, input.archive).split(path.sep).join("/");
  const tar = (args: ReadonlyArray<string>) =>
    runInstallCommand({
      operation: "extract",
      // Bare `tar` on Windows can be Git's, which reads `C:\...` as a remote host.
      command: cliArchiveTarCommand(platform, environment),
      args,
      cwd: input.destination,
      env,
      timeout: "15 minutes",
      failure: `Could not unpack ${displayName}. Check disk space and folder access, then try again.`,
      timeoutFailure: `Unpacking ${displayName} took too long. Try again.`,
      describeFailure: (tail) =>
        /no space left/iu.test(tail)
          ? describeFailureCode("ENOSPC", displayName, platform)
          : /permission denied|access is denied/iu.test(tail)
            ? describeFailureCode("EACCES", displayName, platform)
            : undefined,
    });
  const list = (flags: string) =>
    tar([flags, ...compression, "-f", archive]).pipe(
      Effect.map(({ stdout }) => stdout.split(/\r?\n/u).filter((line) => line !== "")),
    );
  const names = yield* list("-t");
  const details = yield* list("-tv");
  const stripComponents = input.stripComponents ?? 0;
  if (
    names.length > (input.maxEntries ?? MAX_ARCHIVE_ENTRIES) ||
    !isSafeArchiveListing({
      names,
      details,
      platform,
      stripComponents,
      allowRelativeLinks: input.allowRelativeLinks === true,
    })
  ) {
    return yield* failure(
      "extract",
      `The ${displayName} archive contains unsafe entries, so nothing was installed.`,
    );
  }
  yield* tar([
    "-x",
    ...compression,
    "-f",
    archive,
    "--no-same-owner",
    ...(stripComponents > 0 ? [`--strip-components=${stripComponents}`] : []),
  ]);
});
