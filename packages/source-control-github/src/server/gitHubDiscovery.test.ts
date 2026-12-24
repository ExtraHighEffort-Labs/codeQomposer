import { ServerSettings, SourceControlProviderKind } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";

import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubSourceControlProvider from "./GitHubSourceControlProvider.ts";

const unknownContext = (baseUrl: string) => ({
  provider: { kind: SourceControlProviderKind.make("unknown"), name: "Unknown", baseUrl },
  remoteName: "origin",
  remoteUrl: "git@code.example.test:team/project.git",
});

// The default host dies on any command, so refinement never reaches `gh`.
const makeDiscovery = (credential: GitHubRest.GitHubRest["Service"]["credential"]) =>
  GitHubSourceControlProvider.makeDiscovery.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(GitHubRest.GitHubRest)({ credential }),
        Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({ enabled: false }),
        TestSourceControlHost.layer(),
        FileSystem.layerNoop({}),
      ),
    ),
    Effect.provideService(HostProcess.Environment, {}),
  );

it.effect.each([
  { name: "a credential", credential: "found", claimed: true },
  { name: "a host turned off in Settings", credential: "disabled", claimed: true },
  { name: "no credential", credential: "missing", claimed: false },
] as const)("claims a custom-host remote with $name", (scenario) =>
  Effect.gen(function* () {
    const hosts: Array<string> = [];
    const discovery = yield* makeDiscovery((host) => {
      hosts.push(host);
      return scenario.credential === "found"
        ? Effect.succeed({ token: Redacted.make("token"), fingerprint: `${host}:fingerprint` })
        : scenario.credential === "disabled"
          ? Effect.fail(new GitHubCredentials.GitHubHostDisabledError({ host }))
          : Effect.fail(new GitHubCredentials.GitHubNotSignedInError({ host }));
    });
    if (discovery.type !== "managed-cli") return assert.fail("expected a managed CLI");
    const provider = yield* discovery.refineUnknownRemote({
      cwd: "/repo",
      context: unknownContext("https://code.example.test"),
    });
    assert.deepStrictEqual(
      provider,
      scenario.claimed
        ? {
            kind: SourceControlProviderKind.make("github"),
            name: "GitHub Self-Hosted",
            baseUrl: "https://code.example.test",
          }
        : null,
    );
    assert.deepStrictEqual(hosts, ["code.example.test"]);
  }),
);

it.effect.each([
  ["github-work", "git@github-work:team/project.git"],
  ["github.com-work", "git@github.com-work:team/project.git"],
] as const)("recognizes a GitHub SSH alias on %s (%s)", ([host, remoteUrl]) =>
  Effect.gen(function* () {
    const discovery = yield* makeDiscovery((host) =>
      host === "github.com"
        ? Effect.succeed({ token: Redacted.make("token"), fingerprint: `${host}:fingerprint` })
        : Effect.fail(new GitHubCredentials.GitHubNotSignedInError({ host })),
    );
    if (discovery.type !== "managed-cli") return assert.fail("expected a managed CLI");
    const provider = yield* discovery.refineUnknownRemote({
      cwd: "/repo",
      context: { ...unknownContext(`https://${host}`), remoteUrl },
    });
    assert.deepStrictEqual(provider, {
      kind: SourceControlProviderKind.make("github"),
      name: "GitHub",
      baseUrl: "https://github.com",
    });
  }),
);

const decodeSettings = Schema.decodeSync(ServerSettings);
const referencedTokenSettings = decodeSettings({
  sourceControlHosts: {
    github: { tokens: { "github.com": { provider: "vault", reference: "op://v/gh" } } },
  },
});

it.effect.each([
  {
    name: "a readable",
    token: "resolved-token",
    status: "authenticated",
    detail: "the token saved in Settings",
  },
  // getWithSecrets leaves a reference its secret provider could not read in place.
  {
    name: "an unreadable",
    token: { provider: "vault", reference: "op://v/gh" },
    status: "unauthenticated",
    detail: 'secret provider "vault"',
  },
])("reports $name saved GitHub token instead of another credential", (scenario) =>
  Effect.gen(function* () {
    const paths: Array<string> = [];
    const discovery = yield* GitHubSourceControlProvider.makeDiscovery.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(GitHubRest.GitHubRest)({
            rest: (input) => {
              paths.push(input.path);
              return Effect.succeed({
                status: 200,
                headers: {},
                body: JSON.stringify({ login: "octocat" }),
                truncated: false,
                invalidUtf8: false,
              });
            },
          }),
          Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({ enabled: false }),
          FileSystem.layerNoop({}),
          Layer.effect(
            SourceControlHost.SourceControlHost,
            Effect.gen(function* () {
              const host = yield* SourceControlHost.SourceControlHost;
              return {
                ...host,
                settings: {
                  ...host.settings,
                  getWithSecrets: () =>
                    Effect.succeed(
                      decodeSettings({
                        sourceControlHosts: {
                          github: { tokens: { "github.com": scenario.token } },
                        },
                      }),
                    ),
                },
              };
            }),
          ).pipe(
            Layer.provide(
              TestSourceControlHost.layer({
                settings: referencedTokenSettings,
                process: {
                  run: () =>
                    Effect.succeed(
                      TestSourceControlHost.processOutput("", {
                        exitCode: ChildProcessSpawner.ExitCode(1),
                      }),
                    ),
                },
              }),
            ),
          ),
        ),
      ),
      Effect.provideService(HostProcess.Environment, { GH_TOKEN: "environment-token" }),
    );
    if (discovery.type !== "managed-cli") return assert.fail("expected a managed CLI");
    const item = yield* discovery.probe("/repo");
    const authenticated = scenario.status === "authenticated";
    assert.deepStrictEqual(paths, authenticated ? ["user"] : []);
    assert.strictEqual(item.auth.status, scenario.status);
    assert.deepStrictEqual(
      item.auth.account,
      authenticated ? Option.some("octocat") : Option.none(),
    );
    assert.include(Option.getOrThrow(item.auth.detail), scenario.detail);
  }),
);

// gh keeps the login it stored when GitHub renames the account behind it.
it.effect.each([
  { name: "renamed account's current login", login: "new-name", account: "new-name", warns: true },
  { name: "stored login when it is current", login: "Old-Name", account: "old-name", warns: false },
  { name: "stored login when GitHub is out of reach", account: "old-name", warns: false },
  {
    name: "new login when gh holds the old one too",
    holds: ["old-name", "new-name"],
    login: "new-name",
    account: "new-name",
    warns: false,
  },
  {
    name: "new login when Settings still picks the old one gh holds beside it",
    holds: ["old-name", "new-name"],
    picked: "old-name",
    login: "new-name",
    account: "new-name",
    warns: false,
  },
])("reports a gh sign-in by the $name", ({ holds = ["old-name"], picked, login, account, warns }) =>
  Effect.gen(function* () {
    const paths: Array<string> = [];
    const discovery = yield* GitHubSourceControlProvider.makeDiscovery.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(GitHubRest.GitHubRest)({
            credential: (host) =>
              Effect.succeed({
                token: Redacted.make("token"),
                fingerprint: `${host}:fingerprint`,
                source: "gh",
                account: picked ?? holds.at(-1)!,
              }),
            rest: (input) => {
              paths.push(`${input.host} ${input.path}`);
              return login === undefined
                ? Effect.fail(
                    new GitHubRequestPolicy.GitHubApiRequestError({
                      host: input.host,
                      operation: input.operation,
                      cause: "offline",
                    }),
                  )
                : Effect.succeed({
                    status: 200,
                    headers: {},
                    body: JSON.stringify({ login }),
                    truncated: false,
                    invalidUtf8: false,
                  });
            },
          }),
          Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({ enabled: false }),
          FileSystem.layerNoop({}),
          TestSourceControlHost.layer({
            settings: decodeSettings({
              sourceControlHosts: {
                github: { hosts: picked ? { "github.com": { account: picked } } : {} },
              },
            }),
            process: {
              run: ({ args }) =>
                Effect.succeed(
                  TestSourceControlHost.processOutput(
                    args[0] === "--version"
                      ? "gh version 2.90.0\n"
                      : JSON.stringify({
                          hosts: {
                            "github.com": holds.map((stored) => ({
                              state: "success",
                              active: stored === holds.at(-1),
                              host: "github.com",
                              login: stored,
                              tokenSource: "keyring",
                            })),
                          },
                        }),
                  ),
                ),
            },
          }),
        ),
      ),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(SpawnExecutableResolution, (command) => `/usr/bin/${command}`),
    );
    if (discovery.type !== "managed-cli") return assert.fail("expected a managed CLI");
    const { auth } = yield* discovery
      .probe("/repo")
      .pipe(Effect.provideService(SpawnExecutableResolution, (command) => `/usr/bin/${command}`));
    assert.deepStrictEqual(paths, ["github.com user"]);
    assert.strictEqual(auth.status, "authenticated");
    assert.deepStrictEqual(auth.account, Option.some(account));
    assert.strictEqual(Option.isSome(auth.detail), warns);
    // The Settings account choice and `gh auth token --user` only know the stored login.
    assert.deepStrictEqual(
      auth.accounts?.map((entry) => entry.account),
      holds,
    );
  }),
);
