import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import {
  GitCommandError,
  SourceControlProviderError,
  SourceControlRepositoryError,
  type GitCommandFailureReason,
  type SourceControlCloneRepositoryInput,
  type SourceControlCloneRepositoryResult,
  type SourceControlCloneProtocol,
  SourceControlProviderKind,
  type SourceControlPublishHostInput,
  type SourceControlPublishHostResult,
  type SourceControlPublishRepositoryInput,
  type SourceControlPublishRepositoryResult,
  type SourceControlRepositoryCloneUrls,
  type SourceControlRepositoryInfo,
  type SourceControlRepositoryListInput,
  type SourceControlRepositoryListResult,
  type SourceControlRepositoryLookupInput,
} from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import {
  gitLfsDownloadProgressLine,
  isGitFilterProgressLine,
  parseGitCloneProgressLine,
  type GitCloneProgressLine,
} from "../project/gitCloneProgress.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import * as SourceControlProviderRegistry from "./SourceControlProviderRegistry.ts";
import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { cloneUrlForProtocol, cloneUrlProtocol } from "@t3tools/shared/cloneUrl";
const isSourceControlRepositoryError = Schema.is(SourceControlRepositoryError);
const isSourceControlProviderError = Schema.is(SourceControlProviderError);
const isGitCommandError = Schema.is(GitCommandError);

export class SourceControlRepositoryService extends Context.Service<
  SourceControlRepositoryService,
  {
    readonly lookupRepository: (
      input: SourceControlRepositoryLookupInput,
    ) => Effect.Effect<SourceControlRepositoryInfo, SourceControlRepositoryError>;
    readonly listRepositories: (
      input: SourceControlRepositoryListInput,
    ) => Effect.Effect<SourceControlRepositoryListResult, SourceControlRepositoryError>;
    readonly prepareClone: (
      input: SourceControlCloneRepositoryInput,
    ) => Effect.Effect<SourceControlPreparedClone, SourceControlRepositoryError>;
    readonly cloneRepository: (
      input: SourceControlCloneRepositoryInput,
      options?: SourceControlCloneOptions,
    ) => Effect.Effect<SourceControlCloneRepositoryResult, SourceControlRepositoryError>;
    readonly discardClone: (
      destinationPath: string,
    ) => Effect.Effect<void, SourceControlRepositoryError>;
    readonly publishRepository: (
      input: SourceControlPublishRepositoryInput,
    ) => Effect.Effect<SourceControlPublishRepositoryResult, SourceControlRepositoryError>;
    readonly publishHost: (
      input: SourceControlPublishHostInput,
    ) => Effect.Effect<SourceControlPublishHostResult, SourceControlRepositoryError>;
  }
>()("t3/sourceControl/SourceControlRepositoryService") {}

export interface SourceControlPreparedClone {
  readonly destinationPath: string;
  readonly remoteUrl: string;
  readonly cloneUrl: string;
  readonly repository: SourceControlRepositoryInfo | null;
}

export interface SourceControlCloneOptions {
  readonly onProgress?: (line: GitCloneProgressLine) => Effect.Effect<void>;
  /** Overrides the default clone budget; `null` disables the deadline. */
  readonly timeoutMs?: number | null;
}

// Older/mobile synchronous RPCs need deadlines; tracked clones use progress and Cancel instead.
const CLONE_TIMEOUT_MS = 120_000;
const CLONE_ENV = {
  // Force piped progress immediately; refuse credential prompts that would hang without a tty.
  GIT_PROGRESS_DELAY: "0",
  GIT_TERMINAL_PROMPT: "0",
  // English progress without overriding LC_CTYPE, which a global post-checkout hook inherits.
  LANGUAGE: "C",
} satisfies NodeJS.ProcessEnv;
const SSH_FALLBACK_ENV = {
  ...CLONE_ENV,
  // Refuse GUI askpass prompts during an automatic SSH fallback; ssh-agent still answers.
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
} satisfies NodeJS.ProcessEnv;
// Well inside the tracker's stall window, at about the pace git itself reports.
const LFS_DOWNLOAD_POLL_INTERVAL = Duration.seconds(2);

const providerFailureReason = (error: SourceControlProviderError) =>
  error.reason ?? SourceControlProvider.sourceControlFailureReason(error.cause);

/** Fixed text for a refusal whose provider wrote none; the host's own words can hold secrets. */
function providerFailureDetail(operation: string, error: SourceControlProviderError): string {
  const host = sourceControlDefinitions.find(error.provider)?.label ?? "The host";
  const publishing = operation === "publishRepository";
  switch (providerFailureReason(error)) {
    case "missing-tool":
      return `The ${host} command-line tool is missing on the server. Settings → Source Control says how to set it up.`;
    case "unauthenticated":
      return `${host} did not accept this server's sign-in. Sign in again in Settings → Source Control, then try again.`;
    case "forbidden":
      return publishing
        ? `This ${host} account cannot create repositories there. Check the owner and what the account or token is allowed to do, then try again.`
        : `This ${host} account does not have access. Check what the account or token is allowed to do, then try again.`;
    case "rate-limited":
      return `${host} is limiting requests from this account. Wait a few minutes, then try again.`;
    case "not-found":
      return publishing
        ? `${host} could not find that owner, or this account cannot create repositories for it. Check the owner, then try again.`
        : `${host} could not find that repository, or this account cannot see it. Check the owner and name, then try again.`;
    case "unreachable":
      return `Could not reach ${host}. Check the server's internet connection, then try again.`;
    case "invalid":
      return publishing
        ? `${host} did not accept that repository. The name may already be taken, so try another one.`
        : `${host} did not accept that request. Check the owner and name, then try again.`;
    case undefined:
      return publishing
        ? `${host} did not create the repository. Check on ${host} that the name is free and that you can create repositories there, then try again.`
        : "The source control operation could not be completed.";
  }
}

function mapRepositoryError(operation: string, provider: SourceControlProviderKind) {
  return Effect.mapError((cause: unknown) =>
    isSourceControlRepositoryError(cause)
      ? cause
      : new SourceControlRepositoryError({
          operation,
          provider,
          detail: isSourceControlProviderError(cause)
            ? (SourceControlProvider.userFacingSourceControlDetail(cause.cause) ??
              providerFailureDetail(operation, cause))
            : "The source control operation could not be completed.",
          cause,
        }),
  );
}

function toRepositoryInfo(
  provider: SourceControlProviderKind,
  urls: SourceControlRepositoryCloneUrls,
): SourceControlRepositoryInfo {
  return {
    provider,
    nameWithOwner: urls.nameWithOwner,
    url: urls.url,
    sshUrl: urls.sshUrl,
  };
}

// Redact credentials from client clone snapshots; git still receives the credentials.
function redactRemoteUrl(remoteUrl: string): string {
  try {
    const url = new URL(remoteUrl);
    // Clone URLs have no legitimate query; when one is present it is a token.
    if (url.username.length === 0 && url.password.length === 0 && url.search.length === 0) {
      return remoteUrl;
    }
    url.username = "";
    url.password = "";
    url.search = "";
    return url.toString();
  } catch {
    return remoteUrl;
  }
}

const REMOTE_LINE = /^([^\t\n]+)\t(.+) \((?:fetch|push)\)/gm;

// Userinfo can contain @; remove through the last one before the host boundary.
const URL_WITH_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]+@/gi;
// Git leaves quotes inside query tokens unescaped; consume through the closing quote.
const QUOTED_URL_QUERY = /(['"])([a-z][a-z0-9+.-]*:\/\/[^\s?]*)\?.*\1(?=[\s:]|$)/gi;
const URL_QUERY = /\b([a-z][a-z0-9+.-]*:\/\/[^\s?]*)\?[^\s]*/gi;

function redactUrlCredentials(text: string): string {
  return text
    .replace(QUOTED_URL_QUERY, "$1$2$1")
    .replace(URL_QUERY, "$1")
    .replace(URL_WITH_USERINFO, "$1");
}

interface PublishTarget {
  readonly urls: SourceControlRepositoryCloneUrls;
  readonly remoteName: string;
  readonly remoteUrl: string;
  readonly created: boolean;
}

// The remote already exists after push failure; advise fixing access and pushing.
// Use fixed text and provider URLs because git stderr can expose credentials.
function publishPushFailureDetail(
  input: PublishTarget & {
    readonly reason: GitCommandFailureReason | undefined;
    readonly refusal: string | undefined;
  },
): string {
  const created = input.created
    ? `Created ${input.urls.nameWithOwner} and added it as remote "${input.remoteName}", but the push failed`
    : `${input.urls.nameWithOwner} is already remote "${input.remoteName}" here, but the push failed`;
  const switchToHttps = `git remote set-url ${input.remoteName} ${input.urls.url}`;
  const usesSsh = input.remoteUrl === input.urls.sshUrl;
  if (input.refusal !== undefined) return `${created}. ${input.refusal}`;
  switch (input.reason) {
    case "authentication_failed":
      return usesSsh
        ? `${created} because SSH authentication was rejected. Add an SSH key to your account, or switch the remote to HTTPS with "${switchToHttps}", then push again.`
        : `${created} because Git could not authenticate. Check your Git credentials, then push again.`;
    case "host_key_unverified":
      return `${created} because the host's SSH key is not trusted yet. Verify it by connecting once with ssh, or switch the remote to HTTPS with "${switchToHttps}", then push again.`;
    default:
      return `${created}. Fix the problem, then push again.`;
  }
}

type CloneFallback =
  | { readonly protocol: "https"; readonly url: string }
  | { readonly protocol: "ssh"; readonly url: string };

/**
 * SSH rejection can be retried over HTTPS when the host's credential helper is available,
 * and a GitHub HTTPS authentication failure can be retried over SSH. Explicit protocol
 * requests and embedded URL credentials must not fall back; unknown URL shapes must not be guessed.
 */
function fallbackClone(
  input: SourceControlCloneRepositoryInput,
  prepared: SourceControlPreparedClone,
): CloneFallback | null {
  const protocol = cloneUrlProtocol(prepared.cloneUrl);
  if (protocol === "ssh") {
    if (input.protocol === "ssh") return null;
    const url =
      prepared.repository?.sshUrl === prepared.cloneUrl
        ? prepared.repository.url
        : cloneUrlForProtocol(prepared.cloneUrl, "https");
    return url === null || url === prepared.cloneUrl ? null : { protocol: "https", url };
  }
  if (
    protocol === "https" &&
    input.protocol !== "https" &&
    /^https:\/\//i.test(prepared.cloneUrl) &&
    prepared.remoteUrl === prepared.cloneUrl &&
    sourceControlDefinitions.recognizeRemote(prepared.cloneUrl)?.kind === "github"
  ) {
    const url = cloneUrlForProtocol(prepared.cloneUrl, "ssh");
    return url === null || url === prepared.cloneUrl ? null : { protocol: "ssh", url };
  }
  return null;
}

const isSshRejection = (error: SourceControlRepositoryError) =>
  isGitCommandError(error.cause) &&
  (error.cause.reason === "authentication_failed" || error.cause.reason === "host_key_unverified");

const isHttpsAuthRejection = (error: SourceControlRepositoryError) =>
  isGitCommandError(error.cause) && error.cause.reason === "authentication_failed";

function isRetryableFallbackError(
  fallback: CloneFallback,
  error: SourceControlRepositoryError,
): boolean {
  return fallback.protocol === "https" ? isSshRejection(error) : isHttpsAuthRejection(error);
}

function fallbackFailureDetail(
  fallback: CloneFallback,
  primaryError: SourceControlRepositoryError,
  fallbackError: SourceControlRepositoryError,
): string {
  if (fallback.protocol === "https") {
    return `${primaryError.detail} Cloning over HTTPS instead also failed: ${fallbackError.detail}`;
  }
  const primaryDetail = /[.!?]$/.test(primaryError.detail)
    ? primaryError.detail
    : `${primaryError.detail}.`;
  const sshDetail = /[.!?]$/.test(fallbackError.detail)
    ? fallbackError.detail
    : `${fallbackError.detail}.`;
  return `${primaryDetail} Cloning over SSH instead also failed: ${sshDetail} Run \`gh auth setup-git\` on the server or add an SSH key to your GitHub account, then retry.`;
}

function selectRemoteUrl(
  urls: SourceControlRepositoryCloneUrls,
  protocol: SourceControlCloneProtocol | undefined,
): string {
  switch (protocol ?? "auto") {
    case "https":
      return urls.url;
    case "ssh":
    case "auto":
      return urls.sshUrl;
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const path = yield* Path.Path;
  const providers = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;

  const ensureConcreteProvider = (input: {
    readonly operation: string;
    readonly provider: SourceControlProviderKind;
  }) => {
    if (input.provider !== "unknown") {
      return Effect.succeed(input.provider);
    }

    return Effect.fail(
      new SourceControlRepositoryError({
        operation: input.operation,
        provider: input.provider,
        detail: "Choose a source control provider before continuing.",
      }),
    );
  };

  const lookupRepository = Effect.fn("SourceControlRepositoryService.lookupRepository")(
    function* (input: SourceControlRepositoryLookupInput) {
      const providerKind = yield* ensureConcreteProvider({
        operation: "lookupRepository",
        provider: input.provider,
      });
      const provider = yield* providers.get(providerKind);
      const urls = yield* provider.getRepositoryCloneUrls({
        cwd: input.cwd ?? config.cwd,
        repository: input.repository.trim(),
      });
      return toRepositoryInfo(providerKind, urls);
    },
    // Someone adding or cloning a repository is waiting, so a background rate-limit pause must not
    // refuse the lookup.
    Effect.provideService(SourceControlRateLimit.Interactive, true),
  );

  const listRepositories = Effect.fn("SourceControlRepositoryService.listRepositories")(
    function* (input: SourceControlRepositoryListInput) {
      const provider = yield* providers.get(input.provider);
      if (provider.listRepositories === undefined) {
        return yield* new SourceControlRepositoryError({
          operation: "listRepositories",
          provider: input.provider,
          detail: "This host's repositories can't be listed yet. Paste the repository URL instead.",
        });
      }
      return yield* provider.listRepositories({ cwd: config.cwd });
    },
    Effect.provideService(SourceControlRateLimit.Interactive, true),
  );

  const normalizeDestinationPath = Effect.fn("SourceControlRepositoryService.normalizeDestination")(
    function* (destinationPath: string) {
      const trimmed = destinationPath.trim();
      if (trimmed.length === 0) {
        return yield* new SourceControlRepositoryError({
          operation: "cloneRepository",
          provider: SourceControlProviderKind.make("unknown"),
          detail: "Choose a destination path before cloning.",
        });
      }

      return path.resolve(expandHomePath(trimmed, yield* HostProcess.HomeDirectory));
    },
  );

  const prepareDestination = Effect.fn("SourceControlRepositoryService.prepareDestination")(
    function* (destinationPath: string) {
      const normalizedDestination = yield* normalizeDestinationPath(destinationPath);
      if (yield* fileSystem.exists(normalizedDestination)) {
        const entries = yield* fileSystem
          .readDirectory(normalizedDestination, { recursive: false })
          .pipe(
            Effect.mapError(
              (cause) =>
                new SourceControlRepositoryError({
                  operation: "cloneRepository",
                  provider: SourceControlProviderKind.make("unknown"),
                  detail: "Destination path already exists and is not a directory.",
                  cause,
                }),
            ),
          );
        if (entries.length > 0) {
          return yield* new SourceControlRepositoryError({
            operation: "cloneRepository",
            provider: SourceControlProviderKind.make("unknown"),
            detail: "Destination path already exists and is not empty.",
          });
        }
      } else {
        // Skip existing parents: recursive mkdir on a Windows drive root fails with EPERM.
        const parentPath = path.dirname(normalizedDestination);
        if (!(yield* fileSystem.exists(parentPath))) {
          yield* fileSystem.makeDirectory(parentPath, { recursive: true });
        }
      }

      return {
        destinationPath: normalizedDestination,
        parentPath: path.dirname(normalizedDestination),
        directoryName: path.basename(normalizedDestination),
      };
    },
  );

  const prepareClone = Effect.fn("SourceControlRepositoryService.prepareClone")(function* (
    input: SourceControlCloneRepositoryInput,
  ) {
    const preparedDestination = yield* prepareDestination(input.destinationPath);
    let repository: SourceControlRepositoryInfo | null = null;
    let remoteUrl = input.remoteUrl?.trim() ?? null;
    let provider: SourceControlProviderKind =
      input.provider ?? SourceControlProviderKind.make("unknown");

    if (input.provider && input.repository) {
      repository = yield* lookupRepository({
        provider: input.provider,
        repository: input.repository,
        cwd: preparedDestination.parentPath,
      });
      remoteUrl = selectRemoteUrl(repository, input.protocol);
      provider = input.provider;
    }

    if (!remoteUrl) {
      return yield* new SourceControlRepositoryError({
        operation: "cloneRepository",
        provider,
        detail: "Enter a repository path or clone URL before cloning.",
      });
    }

    return {
      destinationPath: preparedDestination.destinationPath,
      remoteUrl: redactRemoteUrl(remoteUrl),
      cloneUrl: remoteUrl,
      repository,
    } satisfies SourceControlPreparedClone;
  });

  // Git and git-lfs print nothing while one object downloads, so a healthy transfer reads as a
  // stall. Its partial files growing are the only sign of life a plain clone gives.
  const watchLfsDownload = (
    destinationPath: string,
    onChange: (partialBytes: number) => Effect.Effect<void>,
  ) => {
    const incomplete = path.join(destinationPath, ".git", "lfs", "incomplete");
    const partialBytes = fileSystem.readDirectory(incomplete).pipe(
      Effect.flatMap(
        Effect.forEach((name) =>
          fileSystem
            .stat(path.join(incomplete, name))
            .pipe(Effect.map((info) => Number(info.size))),
        ),
      ),
      Effect.map((sizes) => sizes.reduce((total, size) => total + size, 0)),
      // No directory means no LFS download; a part that landed mid-read counts on the next poll.
      Effect.orElseSucceed(() => 0),
    );
    return Effect.gen(function* () {
      let previous = 0;
      while (true) {
        yield* Effect.sleep(LFS_DOWNLOAD_POLL_INTERVAL);
        const current = yield* partialBytes;
        if (current > 0 && current !== previous) yield* onChange(current);
        previous = current;
      }
    });
  };

  const runClone = Effect.fn("SourceControlRepositoryService.runClone")(function* (
    input: SourceControlCloneRepositoryInput,
    destinationPath: string,
    cloneUrl: string,
    options?: SourceControlCloneOptions,
    env: NodeJS.ProcessEnv = CLONE_ENV,
  ) {
    const onProgress = options?.onProgress;
    // Git mixes progress and diagnostics on stderr; retain non-progress tail lines for failure details.
    const stderrTail: Array<string> = [];
    let filterPercent: number | null = null;
    const onStderrLine = (line: string) => {
      const parsed = parseGitCloneProgressLine(line);
      if (parsed && isGitFilterProgressLine(line)) filterPercent = parsed.percent;
      if (parsed) return onProgress ? onProgress(parsed) : Effect.void;
      return Effect.sync(() => {
        const trimmed = line.trim();
        if (trimmed.length === 0 || trimmed.startsWith("Cloning into")) return;
        // Git echoes the remote in some failures; the tail becomes user-facing text.
        stderrTail.push(redactUrlCredentials(trimmed));
        if (stderrTail.length > 4) stderrTail.shift();
      });
    };
    // Git misreads @ in a pathless URL's query as userinfo and echoes its suffix as the host.
    const normalizedCloneUrl = cloneUrl.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)\?/i, "$1/?");
    const provider = input.provider ?? SourceControlProviderKind.make("unknown");
    const timeoutMs = options?.timeoutMs === undefined ? CLONE_TIMEOUT_MS : options.timeoutMs;
    const clone = git
      .execute({
        operation: "SourceControlRepositoryService.cloneRepository",
        cwd: path.dirname(destinationPath),
        args: ["clone", "--progress", "--", normalizedCloneUrl, path.basename(destinationPath)],
        // The deadline is applied below so a timeout is reported as one, not as git's last line.
        timeoutMs: null,
        // Buffered output is unused and progress can be huge; cap it while retaining line callbacks.
        maxOutputBytes: 256 * 1024,
        appendTruncationMarker: true,
        keepLineCallbacksAfterTruncation: true,
        env,
        progress: { onStderrLine },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SourceControlRepositoryError({
              operation: "cloneRepository",
              provider,
              detail:
                stderrTail.length > 0
                  ? stderrTail.join(" ")
                  : "The repository could not be cloned.",
              cause,
            }),
        ),
      );
    const watchedClone = onProgress
      ? clone.pipe(
          Effect.raceFirst(
            watchLfsDownload(destinationPath, (partialBytes) =>
              onProgress(gitLfsDownloadProgressLine(partialBytes, filterPercent)),
            ),
          ),
        )
      : clone;
    if (timeoutMs === null) return yield* watchedClone;
    // Interrupting the clone closes the scope that owns git, which kills it.
    return yield* watchedClone.pipe(
      Effect.timeoutOrElse({
        duration: timeoutMs,
        orElse: () =>
          Effect.fail(
            new SourceControlRepositoryError({
              operation: "cloneRepository",
              provider,
              detail: `The clone timed out after ${Duration.format(Duration.millis(timeoutMs))}.`,
            }),
          ),
      }),
    );
  });

  const cloneRepository = Effect.fn("SourceControlRepositoryService.cloneRepository")(function* (
    input: SourceControlCloneRepositoryInput,
    options?: SourceControlCloneOptions,
  ) {
    const prepared = yield* prepareClone(input);
    const fallback = fallbackClone(input, prepared);
    const primary = runClone(input, prepared.destinationPath, prepared.cloneUrl, options).pipe(
      Effect.as(prepared.remoteUrl),
    );
    const remoteUrl = yield* fallback === null
      ? primary
      : primary.pipe(
          Effect.catchIf(
            (error) => isRetryableFallbackError(fallback, error),
            (primaryError) =>
              runClone(
                input,
                prepared.destinationPath,
                fallback.url,
                options,
                fallback.protocol === "ssh" ? SSH_FALLBACK_ENV : CLONE_ENV,
              ).pipe(
                Effect.as(redactRemoteUrl(fallback.url)),
                Effect.mapError(
                  (fallbackError) =>
                    new SourceControlRepositoryError({
                      operation: "cloneRepository",
                      provider: primaryError.provider,
                      detail: fallbackFailureDetail(fallback, primaryError, fallbackError),
                      cause: fallbackError.cause,
                    }),
                ),
              ),
          ),
        );

    // A ref list read while the clone ran saw an unborn HEAD and no refs.
    yield* git.invalidateRefs(prepared.destinationPath);
    return {
      cwd: prepared.destinationPath,
      remoteUrl,
      repository: prepared.repository,
    };
  });

  const discardClone = Effect.fn("SourceControlRepositoryService.discardClone")(function* (
    destinationPath: string,
  ) {
    const normalized = yield* normalizeDestinationPath(destinationPath);
    // Only .git-bearing partial clones may be deleted; other files arrived after the empty-directory check.
    // Missing destinations are already discarded; other read failures must refuse removal.
    const entries = yield* fileSystem.readDirectory(normalized).pipe(
      Effect.catchIf(
        (cause) => cause.reason._tag === "NotFound",
        () => Effect.succeed<ReadonlyArray<string>>([]),
      ),
      Effect.mapError(
        (cause) =>
          new SourceControlRepositoryError({
            operation: "discardClone",
            provider: SourceControlProviderKind.make("unknown"),
            detail: "The clone destination could not be inspected.",
            cause,
          }),
      ),
    );
    if (entries.length > 0 && !entries.includes(".git")) {
      return yield* new SourceControlRepositoryError({
        operation: "discardClone",
        provider: SourceControlProviderKind.make("unknown"),
        detail: "Destination path contains files that are not from the clone.",
      });
    }
    // Preserve the workspace directory after removing partial contents; retry while interrupted git closes files.
    yield* fileSystem.remove(normalized, { recursive: true, force: true }).pipe(
      Effect.andThen(fileSystem.makeDirectory(normalized, { recursive: true })),
      Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 5 }),
      Effect.mapError(
        (cause) =>
          new SourceControlRepositoryError({
            operation: "discardClone",
            provider: SourceControlProviderKind.make("unknown"),
            detail: "The partial clone could not be removed.",
            cause,
          }),
      ),
    );
  });

  /** The refused repository, when this folder is already linked to it; the refusal otherwise. */
  const linkedPublishTarget = Effect.fn("SourceControlRepositoryService.linkedPublishTarget")(
    function* (
      input: SourceControlPublishRepositoryInput,
      provider: SourceControlProvider.SourceControlProvider["Service"],
      refused: SourceControlProviderError,
    ) {
      const listed = yield* git.execute({
        operation: "SourceControlRepositoryService.publishRepository.remotes",
        cwd: input.cwd,
        args: ["remote", "-v"],
      });
      const remotes = Array.from(listed.stdout.matchAll(REMOTE_LINE), (line) => ({
        name: line[1] ?? "",
        url: line[2] ?? "",
      }));
      if (remotes.length === 0) return yield* refused;
      const urls = yield* provider
        .getRepositoryCloneUrls({
          cwd: input.cwd,
          repository: refused.repository ?? input.repository.trim(),
        })
        .pipe(Effect.provideService(SourceControlRateLimit.Interactive, true));
      const key = sourceControlDefinitions.repositoryKeyFromRemote(urls.url);
      // A push writes every push URL, and the switch to HTTPS below replaces the fetch URL.
      const elsewhere = new Set(
        remotes
          .filter(({ url }) => sourceControlDefinitions.repositoryKeyFromRemote(url) !== key)
          .map(({ name }) => name),
      );
      const linked = remotes.filter(({ name }) => !elsewhere.has(name));
      const preferredName = input.remoteName?.trim() || "origin";
      // Git lists a remote's push URL after its fetch URL.
      const remote = linked.findLast(({ name }) => name === preferredName) ?? linked.at(-1);
      if (remote === undefined) return yield* refused;
      if (input.visibility === "private" && urls.visibility !== "private") {
        return yield* new SourceControlRepositoryError({
          operation: "publishRepository",
          provider: input.provider,
          detail:
            urls.visibility === "public"
              ? `${urls.nameWithOwner} already exists and is public, so nothing was pushed. Choose Public to push to it, or choose another name.`
              : `${urls.nameWithOwner} already exists and may not be private, so nothing was pushed. Choose another name, or push to it with Git.`,
        });
      }
      const target: PublishTarget = {
        urls,
        remoteName: remote.name,
        remoteUrl: redactRemoteUrl(remote.url),
        created: false,
      };
      return target;
    },
    (effect, _input, _provider, refused) =>
      effect.pipe(
        Effect.mapError((error) => (isSourceControlRepositoryError(error) ? error : refused)),
      ),
  );

  const createPublishTarget = Effect.fn("SourceControlRepositoryService.createPublishTarget")(
    function* (
      input: SourceControlPublishRepositoryInput,
      provider: SourceControlProvider.SourceControlProvider["Service"],
    ) {
      const urls = yield* provider.createRepository({
        cwd: input.cwd,
        repository: input.repository.trim(),
        visibility: input.visibility,
        ...(input.expectedHost ? { expectedHost: input.expectedHost } : {}),
      });
      const remoteUrl = selectRemoteUrl(urls, input.protocol);
      const remoteName = yield* git
        .ensureRemote({
          cwd: input.cwd,
          preferredName: input.remoteName?.trim() || "origin",
          url: remoteUrl,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SourceControlRepositoryError({
                operation: "publishRepository",
                provider: input.provider,
                detail: `Created ${urls.nameWithOwner}, but could not link this folder to it. Add ${remoteUrl} as a Git remote here, then try again.`,
                cause,
              }),
          ),
        );
      const target: PublishTarget = { urls, remoteName, remoteUrl, created: true };
      return target;
    },
  );

  const publishRepository = Effect.fn("SourceControlRepositoryService.publishRepository")(
    function* (input: SourceControlPublishRepositoryInput) {
      const providerKind = yield* ensureConcreteProvider({
        operation: "publishRepository",
        provider: input.provider,
      });
      const provider = yield* providers.get(providerKind);
      const target = yield* createPublishTarget(input, provider).pipe(
        // A push that failed earlier leaves the repository made and linked, so a retry pushes.
        Effect.catchIf(isSourceControlProviderError, (refused) => {
          const reason = providerFailureReason(refused);
          return reason === undefined || reason === "invalid"
            ? linkedPublishTarget(input, provider, refused)
            : Effect.fail(refused);
        }),
      );
      const { urls, remoteName, remoteUrl } = target;

      // Empty repos cannot push HEAD; report partial success because the remote already exists.
      const hasCommits = yield* git
        .execute({
          operation: "SourceControlRepositoryService.publishRepository.headCheck",
          cwd: input.cwd,
          args: ["rev-parse", "--verify", "HEAD"],
        })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      if (!hasCommits) {
        const details = yield* git.statusDetails(input.cwd).pipe(Effect.orElseSucceed(() => null));
        return {
          repository: toRepositoryInfo(providerKind, urls),
          remoteName,
          remoteUrl,
          branch: details?.branch ?? "main",
          status: "remote_added" as const,
        };
      }

      const push = (pushUrl: string) =>
        git
          .pushCurrentBranch(input.cwd, null, {
            remoteName,
            expectedBranch: input.expectedBranch,
            expectedCommit: input.expectedHead,
          })
          .pipe(
            Effect.map((result) => ({ branch: result.branch, remoteUrl: pushUrl })),
            Effect.mapError(
              (cause) =>
                new SourceControlRepositoryError({
                  operation: "publishRepository",
                  provider: providerKind,
                  detail: publishPushFailureDetail({
                    ...target,
                    remoteUrl: pushUrl,
                    reason: cause.reason,
                    // The driver's own refusal is fixed text, unlike a failed push.
                    refusal:
                      cause.operation === "GitVcsDriver.pushCurrentBranch"
                        ? cause.detail
                        : undefined,
                  }),
                  cause,
                }),
            ),
          );

      // Like clone, an auto-selected SSH remote switches to HTTPS when SSH is refused;
      // otherwise the remote keeps failing every later fetch and push.
      const canSwitchToHttps = input.protocol !== "ssh" && remoteUrl === urls.sshUrl;
      const pushed = yield* push(remoteUrl).pipe(
        Effect.catchIf(
          (error) => canSwitchToHttps && isSshRejection(error),
          (sshError) =>
            git
              .execute({
                operation: "SourceControlRepositoryService.publishRepository.switchToHttps",
                cwd: input.cwd,
                args: ["remote", "set-url", remoteName, urls.url],
              })
              .pipe(
                Effect.mapError(() => sshError),
                Effect.andThen(push(urls.url)),
              ),
        ),
      );

      return {
        repository: toRepositoryInfo(providerKind, urls),
        remoteName,
        remoteUrl: pushed.remoteUrl,
        branch: pushed.branch,
        status: "pushed" as const,
      };
    },
  );

  const publishHost = Effect.fn("SourceControlRepositoryService.publishHost")(function* (
    input: SourceControlPublishHostInput,
  ) {
    const provider = yield* providers.get(input.provider);
    return { host: provider.publishHost ? yield* provider.publishHost({ cwd: input.cwd }) : null };
  });

  // Forwarders retain the underlying operation spans.
  return SourceControlRepositoryService.of({
    lookupRepository: Effect.fnUntraced(function* (input) {
      return yield* lookupRepository(input).pipe(
        mapRepositoryError("lookupRepository", input.provider),
      );
    }),
    listRepositories: Effect.fnUntraced(function* (input) {
      return yield* listRepositories(input).pipe(
        mapRepositoryError("listRepositories", input.provider),
      );
    }),
    prepareClone: Effect.fnUntraced(function* (input) {
      return yield* prepareClone(input).pipe(
        mapRepositoryError(
          "cloneRepository",
          input.provider ?? SourceControlProviderKind.make("unknown"),
        ),
      );
    }),
    cloneRepository: Effect.fnUntraced(function* (input, options) {
      return yield* cloneRepository(input, options).pipe(
        mapRepositoryError(
          "cloneRepository",
          input.provider ?? SourceControlProviderKind.make("unknown"),
        ),
      );
    }),
    discardClone: Effect.fnUntraced(function* (destinationPath) {
      return yield* discardClone(destinationPath).pipe(
        mapRepositoryError("discardClone", SourceControlProviderKind.make("unknown")),
      );
    }),
    publishRepository: Effect.fnUntraced(function* (input) {
      return yield* publishRepository(input).pipe(
        mapRepositoryError("publishRepository", input.provider),
      );
    }),
    publishHost: Effect.fnUntraced(function* (input) {
      return yield* publishHost(input).pipe(mapRepositoryError("publishHost", input.provider));
    }),
  });
});

export const layer = Layer.effect(SourceControlRepositoryService, make);
