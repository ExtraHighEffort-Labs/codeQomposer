import { SourceControlProviderKind } from "@t3tools/contracts";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import { ChildProcessSpawner } from "effect/process";

import {
  GitCommandError,
  SourceControlProviderError,
  type SourceControlCloneRepositoryInput,
} from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import type * as SourceControlProvider from "@t3tools/source-control-core/server/SourceControlProvider";
import * as SourceControlProviderRegistry from "./SourceControlProviderRegistry.ts";
import * as SourceControlRepositoryService from "./SourceControlRepositoryService.ts";

const CLONE_URLS = {
  nameWithOwner: "octocat/t3code",
  url: "https://github.com/octocat/t3code",
  sshUrl: "git@github.com:octocat/t3code.git",
};

function makeProvider(
  overrides: Partial<SourceControlProvider.SourceControlProvider["Service"]> = {},
): SourceControlProvider.SourceControlProvider["Service"] {
  const unsupported = (operation: string) =>
    Effect.die(`unexpected provider operation ${operation}`);

  return {
    kind: SourceControlProviderKind.make("github"),
    listChangeRequests: () => unsupported("listChangeRequests"),
    getChangeRequest: () => unsupported("getChangeRequest"),
    createChangeRequest: () => unsupported("createChangeRequest"),
    getRepositoryCloneUrls: () => Effect.succeed(CLONE_URLS),
    createRepository: () => Effect.succeed(CLONE_URLS),
    getDefaultBranch: () => Effect.succeed(null),
    checkoutChangeRequest: () => unsupported("checkoutChangeRequest"),
    ...overrides,
  };
}

function processOutput(): GitVcsDriver.ExecuteGitResult {
  return {
    exitCode: ChildProcessSpawner.ExitCode(0),
    stdout: "",
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

function layer(input: {
  readonly provider?: SourceControlProvider.SourceControlProvider["Service"];
  readonly git?: Partial<GitVcsDriver.GitVcsDriver["Service"]>;
  readonly fileSystem?: FileSystem.FileSystem;
}) {
  const provider = input.provider ?? makeProvider();
  const baseGitLayer = GitVcsDriver.layer.pipe(
    Layer.provide(VcsProcess.layer),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerService = SourceControlRepositoryService.layer.pipe(
    Layer.provide(
      Layer.succeed(
        SourceControlProviderRegistry.SourceControlProviderRegistry,
        SourceControlProviderRegistry.SourceControlProviderRegistry.of({
          resolveLink: () => Effect.undefined,
          get: () => Effect.succeed(provider),
          resolveHandle: () => Effect.succeed({ provider, context: null }),
          resolve: () => Effect.succeed(provider),
          discover: Effect.succeed([]),
        }),
      ),
    ),
    Layer.provide(
      Layer.effect(
        GitVcsDriver.GitVcsDriver,
        Effect.map(GitVcsDriver.GitVcsDriver, (base) =>
          GitVcsDriver.GitVcsDriver.of({
            ...base,
            execute: () => Effect.succeed(processOutput()),
            invalidateRefs: () => Effect.void,
            ensureRemote: () => Effect.succeed("origin"),
            pushCurrentBranch: () =>
              Effect.succeed({
                status: "pushed" as const,
                branch: "feature/remote-v1",
                upstreamBranch: "origin/feature/remote-v1",
                setUpstream: true,
              }),
            ...input.git,
          }),
        ),
      ).pipe(Layer.provide(baseGitLayer)),
    ),
    Layer.provide(
      ServerConfig.layerTest(
        process.cwd(),
        input.fileSystem ? "/tmp/t3-source-control-repos" : { prefix: "t3-source-control-repos-" },
      ),
    ),
  );

  return input.fileSystem
    ? layerService.pipe(
        Layer.provide(Layer.succeed(FileSystem.FileSystem, input.fileSystem)),
        Layer.provideMerge(NodePath.layer),
      )
    : layerService.pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
}

const lookupFailingWith = (cause: unknown, detail: string) =>
  Effect.gen(function* () {
    const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
    return yield* service
      .lookupRepository({ provider: SourceControlProviderKind.make("bitbucket"), repository: "x" })
      .pipe(Effect.flip);
  }).pipe(
    Effect.provide(
      layer({
        provider: makeProvider({
          getRepositoryCloneUrls: (input) =>
            Effect.fail(
              new SourceControlProviderError({
                provider: SourceControlProviderKind.make("bitbucket"),
                operation: "getRepositoryCloneUrls",
                cwd: input.cwd,
                detail,
                cause,
              }),
            ),
        }),
      }),
    ),
  );

it.effect("keeps a host's raw response text out of a failed repository lookup", () =>
  Effect.gen(function* () {
    const error = yield* lookupFailingWith(
      new Error("upstream"),
      "<html>internal token=abc</html>",
    );
    assert.strictEqual(error.detail, "The source control operation could not be completed.");
  }),
);

it.effect("sends someone back to the repository URL when the host has no listing", () =>
  Effect.gen(function* () {
    const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
    const error = yield* service
      .listRepositories({ provider: SourceControlProviderKind.make("bitbucket") })
      .pipe(Effect.flip);
    assert.strictEqual(
      error.detail,
      "This host's repositories can't be listed yet. Paste the repository URL instead.",
    );
  }).pipe(Effect.provide(layer({}))),
);

it.effect("clones a looked-up repository after creating missing parent directories", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const temporaryDirectory = yield* fs.makeTempDirectoryScoped({
      prefix: "t3-source-control-clone-parent-",
    });
    const parent = path.join(temporaryDirectory, "missing", "nested");
    const destinationPath = path.join(parent, "t3code");
    const cloneCalls: Array<{ cwd: string; args: ReadonlyArray<string> }> = [];

    yield* Effect.gen(function* () {
      const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
      const result = yield* service.cloneRepository({
        provider: SourceControlProviderKind.make("github"),
        repository: "octocat/t3code",
        destinationPath,
        protocol: "https",
      });

      assert.deepStrictEqual(result, {
        cwd: destinationPath,
        remoteUrl: CLONE_URLS.url,
        repository: { provider: SourceControlProviderKind.make("github"), ...CLONE_URLS },
      });
      assert.deepStrictEqual(cloneCalls, [
        {
          cwd: parent,
          args: ["clone", "--progress", "--", CLONE_URLS.url, "t3code"],
        },
      ]);
    }).pipe(
      Effect.provide(
        layer({
          git: {
            execute: (input) =>
              Effect.gen(function* () {
                assert.isTrue(yield* fs.exists(parent).pipe(Effect.orDie));
                cloneCalls.push({ cwd: input.cwd, args: input.args });
                return processOutput();
              }),
          },
        }),
      ),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("reports clone progress from git's stderr and keeps its error text on failure", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.makeTempDirectoryScoped({
      prefix: "t3-source-control-clone-progress-",
    });
    const destinationPath = path.join(parent, "t3code");
    const progress: Array<{ stage: string; percent: number | null; detail: string | null }> = [];

    const stderrLines = [
      "Cloning into 't3code'...",
      "remote: Enumerating objects: 10, done.",
      "Receiving objects:  40% (4/10), 1.00 MiB | 2.00 MiB/s",
      "Receiving objects: 100% (10/10), 2.50 MiB | 2.00 MiB/s, done.",
      "fatal: early EOF",
      "fatal: unable to access 'https://user:s3c@ret@github.com/octocat/t3code.git/': could not resolve host",
    ];
    const error = yield* Effect.gen(function* () {
      const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
      return yield* Effect.flip(
        service.cloneRepository(
          { remoteUrl: CLONE_URLS.sshUrl, destinationPath },
          { onProgress: (line) => Effect.sync(() => void progress.push(line)) },
        ),
      );
    }).pipe(
      Effect.provide(
        layer({
          git: {
            execute: (input) =>
              Effect.gen(function* () {
                for (const line of stderrLines) {
                  yield* input.progress?.onStderrLine?.(line) ?? Effect.void;
                }
                return yield* new GitCommandError({
                  operation: input.operation,
                  command: "git",
                  cwd: input.cwd,
                  detail: "Git command exited with a non-zero status.",
                  exitCode: 128,
                });
              }),
          },
        }),
      ),
    );

    assert.deepStrictEqual(progress, [
      { stage: "counting", percent: null, detail: null },
      { stage: "receiving", percent: 40, detail: "1.00 MiB | 2.00 MiB/s" },
      { stage: "receiving", percent: 100, detail: "2.50 MiB | 2.00 MiB/s" },
    ]);
    assert.strictEqual(
      error.detail,
      "fatal: early EOF fatal: unable to access 'https://github.com/octocat/t3code.git/': could not resolve host",
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

function rejectingSsh(urls: Array<string>) {
  return {
    execute: (input: GitVcsDriver.ExecuteGitInput) =>
      Effect.gen(function* () {
        const url = input.args.at(-2)!;
        urls.push(url);
        if (url.startsWith("https://")) return processOutput();
        yield* (
          input.progress?.onStderrLine?.("git@github.com: Permission denied (publickey).") ??
          Effect.void
        );
        return yield* new GitCommandError({
          operation: input.operation,
          command: "git",
          cwd: input.cwd,
          reason: "authentication_failed",
          detail: "Git command exited with a non-zero status.",
        });
      }),
  } satisfies Partial<GitVcsDriver.GitVcsDriver["Service"]>;
}

const cloneInTemporaryDirectory = (
  git: Partial<GitVcsDriver.GitVcsDriver["Service"]>,
  input: Omit<SourceControlCloneRepositoryInput, "destinationPath">,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs
      .makeTempDirectoryScoped({ prefix: "t3-clone-fallback-" })
      .pipe(Effect.orDie);
    return yield* Effect.gen(function* () {
      const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
      return yield* service.cloneRepository({
        ...input,
        destinationPath: path.join(parent, "t3code"),
      });
    }).pipe(Effect.provide(layer({ git }).pipe(Layer.orDie)));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

it.effect("retries a clone over HTTPS when the SSH login is refused", () =>
  Effect.gen(function* () {
    const urls: Array<string> = [];
    const result = yield* cloneInTemporaryDirectory(rejectingSsh(urls), {
      remoteUrl: CLONE_URLS.sshUrl,
    });

    assert.deepStrictEqual(urls, [CLONE_URLS.sshUrl, "https://github.com/octocat/t3code.git"]);
    assert.strictEqual(result.remoteUrl, "https://github.com/octocat/t3code.git");
  }),
);

it.effect("retries an Azure SSH URL using its HTTPS host and repository path", () =>
  Effect.gen(function* () {
    const remoteUrl = "git@ssh.dev.azure.com:v3/Fabrikam/Project1/fab_repo";
    const urls: Array<string> = [];
    const result = yield* cloneInTemporaryDirectory(rejectingSsh(urls), {
      remoteUrl,
    });

    assert.deepStrictEqual(urls, [
      remoteUrl,
      "https://dev.azure.com/Fabrikam/Project1/_git/fab_repo",
    ]);
    assert.strictEqual(result.remoteUrl, "https://dev.azure.com/Fabrikam/Project1/_git/fab_repo");
  }),
);

it.effect("does not retry over HTTPS when the caller asked for SSH", () =>
  Effect.gen(function* () {
    const urls: Array<string> = [];
    yield* Effect.flip(
      cloneInTemporaryDirectory(rejectingSsh(urls), {
        remoteUrl: CLONE_URLS.sshUrl,
        protocol: "ssh",
      }),
    );

    assert.deepStrictEqual(urls, [CLONE_URLS.sshUrl]);
  }),
);

function rejectingHttps(
  calls: Array<{ readonly url: string; readonly env: NodeJS.ProcessEnv | undefined }>,
) {
  return {
    execute: (input: GitVcsDriver.ExecuteGitInput) =>
      Effect.gen(function* () {
        const url = input.args.at(-2)!;
        calls.push({ url, env: input.env });
        if (!url.startsWith("http")) return processOutput();
        yield* (
          input.progress?.onStderrLine?.(
            "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
          ) ?? Effect.void
        );
        return yield* new GitCommandError({
          operation: input.operation,
          command: "git",
          cwd: input.cwd,
          reason: "authentication_failed",
          detail: "Git command exited with a non-zero status.",
        });
      }),
  } satisfies Partial<GitVcsDriver.GitVcsDriver["Service"]>;
}

it.effect("retries a GitHub HTTPS clone over SSH when HTTPS authentication is refused", () =>
  Effect.gen(function* () {
    const calls: Array<{ readonly url: string; readonly env: NodeJS.ProcessEnv | undefined }> = [];
    const result = yield* cloneInTemporaryDirectory(rejectingHttps(calls), {
      remoteUrl: "https://github.com/octocat/t3code.git",
    });

    assert.deepStrictEqual(
      calls.map((call) => call.url),
      ["https://github.com/octocat/t3code.git", "git@github.com:octocat/t3code.git"],
    );
    assert.strictEqual(calls[1]?.env?.SSH_ASKPASS, "");
    assert.strictEqual(calls[1]?.env?.SSH_ASKPASS_REQUIRE, "never");
    assert.strictEqual(result.remoteUrl, "git@github.com:octocat/t3code.git");
  }),
);

it.effect.each([
  ["the caller asked for HTTPS", "https://github.com/octocat/t3code.git", undefined, "https"],
  [
    "the remote is not GitHub",
    "https://gitlab.com/octocat/t3code.git",
    SourceControlProviderKind.make("github"),
    undefined,
  ],
] as const)("does not retry over SSH when %s", ([, remoteUrl, provider, protocol]) =>
  Effect.gen(function* () {
    const calls: Array<{ readonly url: string; readonly env: NodeJS.ProcessEnv | undefined }> = [];
    yield* Effect.flip(
      cloneInTemporaryDirectory(rejectingHttps(calls), {
        remoteUrl,
        ...(provider === undefined ? {} : { provider }),
        ...(protocol === undefined ? {} : { protocol }),
      }),
    );

    assert.deepStrictEqual(
      calls.map((call) => call.url),
      [remoteUrl],
    );
  }),
);

it.effect.each([
  ["a plain token", "s3cret"],
  ["a token with an apostrophe", "s3'cret"],
  ["a token with a double quote", 's3"cret'],
  ["a host-only token with an at sign", "abc@secret"],
  ["an unquoted token with an apostrophe", "s3'cret", true],
  ["an unquoted token with a double quote", 's3"cret', true],
  ["an unquoted URL with an apostrophe in its path", "path-token", true],
] as const)("keeps %s in the query out of a failed clone's error text", ([, token, unquoted]) =>
  Effect.gen(function* () {
    const remote =
      token === "abc@secret"
        ? "https://github.com"
        : token === "path-token"
          ? "https://github.com/octocat/t3code's.git"
          : "https://github.com/octocat/t3code.git";
    const error = yield* Effect.flip(
      cloneInTemporaryDirectory(
        {
          execute: (input) =>
            Effect.gen(function* () {
              const cloneUrl = input.args.at(-2)!;
              // Git treats @ in a pathless URL's query as userinfo, losing the query delimiter.
              const diagnosticUrl =
                cloneUrl === "https://github.com?access_token=abc@secret"
                  ? "https://secret"
                  : cloneUrl;
              yield* (
                input.progress?.onStderrLine?.(
                  unquoted
                    ? `fatal: ${diagnosticUrl}/info/refs not valid: is this a git repository?`
                    : `fatal: unable to access '${diagnosticUrl}/': Could not resolve host: github.com`,
                ) ?? Effect.void
              );
              return yield* new GitCommandError({
                operation: input.operation,
                command: "git",
                cwd: input.cwd,
                detail: "Git command exited with a non-zero status.",
                exitCode: 128,
              });
            }),
        },
        { remoteUrl: `${remote}?access_token=${token}` },
      ),
    );

    assert.strictEqual(
      error.detail,
      unquoted
        ? `fatal: ${remote} not valid: is this a git repository?`
        : `fatal: unable to access '${remote}${token === "abc@secret" ? "/" : ""}': Could not resolve host: github.com`,
    );
  }),
);

it.effect("strips embedded credentials from the remote URL it reports", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-source-control-redact-" });
    const destinationPath = path.join(parent, "t3code");
    const result = yield* Effect.gen(function* () {
      const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
      return yield* service.prepareClone({
        remoteUrl: "https://user:s3cret@github.com/octocat/t3code.git",
        destinationPath,
      });
    }).pipe(Effect.provide(layer({})));
    assert.equal(result.remoteUrl, "https://github.com/octocat/t3code.git");
    assert.equal(result.cloneUrl, "https://user:s3cret@github.com/octocat/t3code.git");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("discards only a directory git wrote to", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-source-control-discard-" });
    const partial = path.join(parent, "partial");
    yield* fs.makeDirectory(path.join(partial, ".git"), { recursive: true });
    yield* fs.writeFileString(path.join(partial, "README.md"), "half");
    const foreign = path.join(parent, "foreign");
    yield* fs.makeDirectory(foreign);
    yield* fs.writeFileString(path.join(foreign, "notes.txt"), "mine");

    const replaced = path.join(parent, "replaced");
    yield* fs.writeFileString(replaced, "not a directory");

    yield* Effect.gen(function* () {
      const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
      yield* service.discardClone(partial);
      const error = yield* Effect.flip(service.discardClone(foreign));
      assert.include(error.detail, "not from the clone");
      const replacedError = yield* Effect.flip(service.discardClone(replaced));
      assert.include(replacedError.detail, "could not be inspected");
      yield* service.discardClone(path.join(parent, "missing"));
    }).pipe(Effect.provide(layer({})));

    assert.deepStrictEqual(yield* fs.readDirectory(partial), []);
    assert.deepStrictEqual(yield* fs.readDirectory(foreign), ["notes.txt"]);
    assert.strictEqual(yield* fs.readFileString(replaced), "not a directory");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("redacts query tokens and userinfo containing '@' from reported URLs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-source-control-redact2-" });
    yield* Effect.gen(function* () {
      const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
      const query = yield* service.prepareClone({
        remoteUrl: "https://github.com/octocat/t3code.git?access_token=s3cret",
        destinationPath: path.join(parent, "a"),
      });
      assert.equal(query.remoteUrl, "https://github.com/octocat/t3code.git");
      const nested = yield* service.prepareClone({
        remoteUrl: "https://user:pa@rt@github.com/octocat/t3code.git",
        destinationPath: path.join(parent, "b"),
      });
      assert.equal(nested.remoteUrl, "https://github.com/octocat/t3code.git");
    }).pipe(Effect.provide(layer({})));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("preserves destination probe failures instead of treating them as missing paths", () => {
  const fileSystemCause = PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "FileSystem",
    method: "exists",
    pathOrDescriptor: "/restricted/t3code",
  });

  return Effect.gen(function* () {
    const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
    const error = yield* Effect.flip(
      service.cloneRepository({
        remoteUrl: CLONE_URLS.sshUrl,
        destinationPath: "/restricted/t3code",
      }),
    );

    assert.strictEqual(error.provider, "unknown");
    assert.strictEqual(error.operation, "cloneRepository");
    assert.strictEqual(error.cause, fileSystemCause);
  }).pipe(
    Effect.provide(
      layer({
        fileSystem: FileSystem.makeNoop({
          exists: () => Effect.fail(fileSystemCause),
          makeDirectory: () => Effect.void,
        }),
      }),
    ),
  );
});

it.effect("publishes to the remote name returned by ensureRemote", () => {
  const pushCalls: Array<Record<string, unknown>> = [];

  return Effect.gen(function* () {
    const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
    const result = yield* service.publishRepository({
      cwd: "/workspace",
      provider: SourceControlProviderKind.make("github"),
      repository: "octocat/t3code",
      visibility: "private",
      remoteName: "origin",
      protocol: "ssh",
      expectedBranch: "feature/remote-v1",
      expectedHead: "abc123",
    });

    // The driver's own refusal says why; Git's output, which can hold credentials, does not.
    const refused = yield* service
      .publishRepository({
        cwd: "/workspace",
        provider: SourceControlProviderKind.make("github"),
        repository: "octocat/t3code",
        visibility: "private",
        remoteName: "origin",
        protocol: "ssh",
        expectedBranch: "moved",
      })
      .pipe(Effect.flip);
    assert.include(refused.detail, "but the push failed. moved changed. Nothing was pushed.");
    pushCalls.pop();

    assert.equal(result.remoteName, "origin-1");
    assert.deepStrictEqual(pushCalls, [
      {
        cwd: "/workspace",
        remoteName: "origin-1",
        expectedBranch: "feature/remote-v1",
        expectedCommit: "abc123",
      },
    ]);
  }).pipe(
    Effect.provide(
      layer({
        git: {
          ensureRemote: () => Effect.succeed("origin-1"),
          pushCurrentBranch: (cwd, _fallbackBranch, options) =>
            Effect.suspend(() => {
              pushCalls.push({ cwd, ...options });
              if (options?.expectedBranch === "moved") {
                return Effect.fail(
                  new GitCommandError({
                    operation: "GitVcsDriver.pushCurrentBranch",
                    command: "git",
                    cwd,
                    detail: "moved changed. Nothing was pushed.",
                  }),
                );
              }
              return Effect.succeed({
                status: "pushed" as const,
                branch: "feature/remote-v1",
                upstreamBranch: `${options?.remoteName ?? "missing"}/feature/remote-v1`,
                setUpstream: true,
              });
            }),
        },
      }),
    ),
  );
});

// regression: an auto-selected SSH remote kept failing every later fetch after a refused push
it.effect("switches an auto-selected remote to HTTPS when the SSH push is refused", () => {
  const gitArgs: Array<ReadonlyArray<string>> = [];
  let pushAttempts = 0;
  const expected: Array<readonly [string | undefined, string | undefined]> = [];
  return Effect.gen(function* () {
    const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
    const result = yield* service.publishRepository({
      cwd: "/workspace",
      provider: SourceControlProviderKind.make("github"),
      repository: "octocat/t3code",
      visibility: "private",
      expectedBranch: "main",
      expectedHead: "abc123",
    });

    assert.strictEqual(result.status, "pushed");
    assert.strictEqual(result.remoteUrl, CLONE_URLS.url);
    assert.strictEqual(pushAttempts, 2);
    // The retry is held to the shown checkout too.
    assert.deepStrictEqual(expected, [
      ["main", "abc123"],
      ["main", "abc123"],
    ]);
    assert.deepStrictEqual(gitArgs, [
      ["rev-parse", "--verify", "HEAD"],
      ["remote", "set-url", "origin", CLONE_URLS.url],
    ]);
  }).pipe(
    Effect.provide(
      layer({
        git: {
          execute: (input) =>
            Effect.sync(() => {
              gitArgs.push(input.args);
              return processOutput();
            }),
          pushCurrentBranch: (cwd, _fallbackBranch, options) => {
            pushAttempts += 1;
            expected.push([options?.expectedBranch, options?.expectedCommit]);
            return pushAttempts === 1
              ? Effect.fail(
                  new GitCommandError({
                    operation: "GitVcsDriver.pushCurrentBranch.pushWithRequestedRemote",
                    command: "git",
                    cwd,
                    reason: "authentication_failed",
                    detail: "Git command exited with a non-zero status.",
                  }),
                )
              : Effect.succeed({
                  status: "pushed" as const,
                  branch: "main",
                  upstreamBranch: "origin/main",
                  setUpstream: true,
                });
          },
        },
      }),
    ),
  );
});

it.effect("publish succeeds with status remote_added when the local repo has no commits", () => {
  let pushCalls = 0;
  return Effect.gen(function* () {
    const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
    const result = yield* service.publishRepository({
      cwd: "/workspace",
      provider: SourceControlProviderKind.make("github"),
      repository: "octocat/t3code",
      visibility: "private",
      remoteName: "origin",
      protocol: "ssh",
    });

    assert.deepStrictEqual(result, {
      repository: { provider: SourceControlProviderKind.make("github"), ...CLONE_URLS },
      remoteName: "origin",
      remoteUrl: CLONE_URLS.sshUrl,
      branch: "main",
      status: "remote_added",
    });
    assert.strictEqual(pushCalls, 0);
  }).pipe(
    Effect.provide(
      layer({
        git: {
          execute: (input) =>
            input.args[0] === "rev-parse"
              ? Effect.fail(
                  new GitCommandError({
                    operation: input.operation,
                    command: "git rev-parse --verify HEAD",
                    cwd: input.cwd,
                    detail: "fatal: Needed a single revision",
                  }),
                )
              : Effect.succeed(processOutput()),
          statusDetails: () =>
            Effect.succeed({
              isRepo: true,
              hasOriginRemote: true,
              isDefaultBranch: true,
              branch: "main",
              upstreamRef: null,
              hasWorkingTreeChanges: false,
              workingTree: { files: [], insertions: 0, deletions: 0 },
              hasUpstream: false,
              aheadCount: 0,
              behindCount: 0,
              aheadOfDefaultCount: 0,
            }),
          pushCurrentBranch: () =>
            Effect.sync(() => {
              pushCalls += 1;
              return {
                status: "pushed" as const,
                branch: "main",
                upstreamBranch: "origin/main",
                setUpstream: true,
              };
            }),
        },
      }),
    ),
  );
});

const refusingToCreate = (
  refusal: Pick<SourceControlProviderError, "reason" | "cause">,
  provider = "github",
) =>
  makeProvider({
    createRepository: () =>
      Effect.fail(
        new SourceControlProviderError({
          provider: SourceControlProviderKind.make(provider),
          operation: "createRepository",
          cwd: "/workspace",
          detail: "raw host words",
          ...refusal,
        }),
      ),
  });
const remoteLines = (name: string, fetchUrl: string, ...pushUrls: ReadonlyArray<string>) =>
  [
    `${name}\t${fetchUrl} (fetch)\n`,
    ...(pushUrls.length === 0 ? [fetchUrl] : pushUrls).map((url) => `${name}\t${url} (push)\n`),
  ].join("");
const OTHER_REPOSITORY = "https://github.com/acme/t3code.git";
const alreadyExists = (visibility: "private" | "public" | undefined) => ({
  ...refusingToCreate({
    reason: "invalid",
    cause: { userFacingDetail: "octocat/t3code already exists." },
  }),
  getRepositoryCloneUrls: () =>
    Effect.succeed({ ...CLONE_URLS, ...(visibility === undefined ? {} : { visibility }) }),
});
const linkedFolder = (
  remotes: string,
  pushes: Array<string | null | undefined>,
): Partial<GitVcsDriver.GitVcsDriver["Service"]> => ({
  ensureRemote: () => Effect.die("a retry must not add a remote"),
  execute: (input) =>
    Effect.succeed({ ...processOutput(), stdout: input.args[0] === "remote" ? remotes : "" }),
  pushCurrentBranch: (_cwd, _fallbackBranch, options) =>
    Effect.sync(() => {
      pushes.push(options?.remoteName);
      return { status: "pushed" as const, branch: "main" };
    }),
});

it.effect.each([
  // regression: a failed push left the repository and remote, so every retry said the name was taken
  { folder: "linked to it", remotes: remoteLines("origin", CLONE_URLS.sshUrl), pushed: "origin" },
  {
    folder: "that also has another remote",
    remotes: remoteLines("origin", OTHER_REPOSITORY) + remoteLines("mine", CLONE_URLS.sshUrl),
    pushed: "mine",
  },
  { folder: "linked elsewhere", remotes: remoteLines("origin", OTHER_REPOSITORY), pushed: null },
  {
    folder: "that pushes elsewhere",
    remotes: remoteLines("origin", CLONE_URLS.url, OTHER_REPOSITORY),
    pushed: null,
  },
  {
    folder: "that also pushes elsewhere",
    remotes: remoteLines("origin", CLONE_URLS.url, CLONE_URLS.sshUrl, OTHER_REPOSITORY),
    pushed: null,
  },
  {
    folder: "that fetches from elsewhere",
    remotes: remoteLines("origin", OTHER_REPOSITORY, CLONE_URLS.sshUrl),
    pushed: null,
  },
  { folder: "without a remote", remotes: "", pushed: null },
])(
  "publishes to a repository that already exists only from a folder linked to it: $folder",
  (row) => {
    const pushes: Array<string | null | undefined> = [];
    return Effect.gen(function* () {
      const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
      const result = yield* Effect.result(
        service.publishRepository({
          cwd: "/workspace",
          provider: SourceControlProviderKind.make("github"),
          repository: "octocat/t3code",
          visibility: "private",
        }),
      );
      if (row.pushed === null) {
        assert.deepStrictEqual(pushes, []);
        assert.isTrue(Result.isFailure(result));
        if (Result.isFailure(result)) {
          assert.strictEqual(result.failure.message, "octocat/t3code already exists.");
        }
      } else {
        assert.deepStrictEqual(pushes, [row.pushed]);
        assert.isTrue(Result.isSuccess(result));
      }
    }).pipe(
      Effect.provide(
        layer({
          provider: alreadyExists("private"),
          git: linkedFolder(row.remotes, pushes),
        }),
      ),
    );
  },
);

// regression: a retry as private pushed to the public repository an earlier attempt made
it.effect.each([
  { asked: "private", found: "public", pushed: false },
  { asked: "private", found: undefined, pushed: false },
  { asked: "public", found: "public", pushed: true },
  { asked: "public", found: undefined, pushed: true },
] as const)("asked for $asked, pushes to a linked $found repository: $pushed", (row) => {
  const pushes: Array<string | null | undefined> = [];
  return Effect.gen(function* () {
    const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
    const result = yield* Effect.result(
      service.publishRepository({
        cwd: "/workspace",
        provider: SourceControlProviderKind.make("github"),
        repository: "octocat/t3code",
        visibility: row.asked,
      }),
    );
    assert.deepStrictEqual(pushes, row.pushed ? ["origin"] : []);
    if (Result.isFailure(result)) assert.include(result.failure.message, "nothing was pushed");
  }).pipe(
    Effect.provide(
      layer({
        provider: alreadyExists(row.found),
        git: linkedFolder(remoteLines("origin", CLONE_URLS.sshUrl), pushes),
      }),
    ),
  );
});

it.effect.each([
  { refusal: { reason: "unauthenticated" as const }, says: "sign-in" },
  { refusal: { cause: { reason: "authentication" } }, says: "sign-in" },
  { refusal: { cause: { reason: "failed", httpStatus: 409 } }, says: "name" },
  { refusal: {}, says: "did not create" },
])("explains a host's refusal to create $refusal without repeating its words", (row) =>
  Effect.gen(function* () {
    const service = yield* SourceControlRepositoryService.SourceControlRepositoryService;
    const error = yield* service
      .publishRepository({
        cwd: "/workspace",
        provider: SourceControlProviderKind.make("gitlab"),
        repository: "acme/web",
        visibility: "private",
      })
      .pipe(Effect.flip);
    assert.include(error.message, "GitLab");
    assert.include(error.message, row.says);
    assert.notInclude(error.message, "raw host words");
  }).pipe(Effect.provide(layer({ provider: refusingToCreate(row.refusal, "gitlab") }))),
);
