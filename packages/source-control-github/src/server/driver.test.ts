import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

import {
  makeGitHubReleases,
  makeIsRepositoryStarred,
  makeRepositoryReader,
  makeStarRepository,
} from "./driver.ts";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

it.effect("reads production data with the shared repository account and quota reserve", () => {
  const calls: Array<GitHubRest.GitHubRestInput> = [];
  let scoped = false;
  const account = { host: "github.com", repository: "owner/project" };
  const api = Layer.mock(GitHubRest.GitHubRest)({
    withRepositoryAccount: (input, effect) => {
      assert.deepStrictEqual(input, account);
      scoped = true;
      return effect;
    },
    rest: (input) => {
      calls.push(input);
      if (input.path.endsWith("/logs")) {
        return Effect.fail(
          new GitHubRequestPolicy.GitHubApiResponseError({
            host: input.host,
            operation: input.operation,
            status: 410,
            githubErrors: ["private-value"],
          }),
        );
      }
      return Effect.succeed({
        status: 200,
        headers: { location: "https://example.org/?token=private-value" },
        body: "{}",
        truncated: false,
        invalidUtf8: false,
      });
    },
  });
  return Effect.gen(function* () {
    const read = yield* makeRepositoryReader;
    const data = yield* read({ ...account, path: "deployments", maxResponseBytes: 400 });
    assert.isTrue(scoped);
    assert.deepStrictEqual(data, { body: "{}", truncated: false, invalidUtf8: false });
    assert.deepStrictEqual(calls, [
      {
        host: account.host,
        operation: "projectProduction",
        path: "repos/owner/project/deployments",
        method: "GET",
        allowReserve: false,
        maxResponseBytes: 400,
        timeout: "12 seconds",
      },
    ]);
    const error = yield* Effect.flip(
      read({ ...account, path: "actions/jobs/1/logs", maxResponseBytes: 400 }),
    );
    assert.deepStrictEqual(error, { _tag: "GitHubApiResponseError", status: 410 });
  }).pipe(Effect.provide(api));
});

describe("release publication", () => {
  const input = {
    repository: "org/repo",
    version: "v0.0.035",
    head: "a".repeat(40),
    account: "work",
    body: "Reviewed text",
  };
  const url = "https://github.com/org/repo/releases/tag/v0.0.035";
  const selected = { enabled: true, account: "personal", repositories: { "org/repo": "work" } };

  const mockRelease = (send: typeof fetch, files = FileSystem.layerNoop({})) =>
    makeGitHubReleases.pipe(
      Effect.provide(
        GitHubRest.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              FetchHttpClient.layer,
              GitHubCredentials.layer,
              Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({ enabled: false }),
              GitHubQuota.layer,
              SourceControlRateLimit.layer,
            ).pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  TestSourceControlHost.layer({
                    settings: applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
                      sourceControlHosts: { github: { hosts: { "github.com": selected } } },
                    }),
                    process: {
                      run: () => Effect.succeed(TestSourceControlHost.processOutput("work-token")),
                    },
                  }),
                  NodeCrypto.layer,
                  files,
                ),
              ),
            ),
          ),
        ),
      ),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.map((service) => ({
        website: (args: typeof input) =>
          service.website(args).pipe(Effect.provideService(FetchHttpClient.Fetch, send)),
        publish: (args: typeof input & { asset: { file: string; sha256: string } }) =>
          service.publish(args).pipe(Effect.provideService(FetchHttpClient.Fetch, send)),
      })),
    );

  it.effect.each([
    "success",
    "wrong repo",
    "stale",
    "branch",
    "ancestor",
    "file",
    "moved",
    "wrong PR",
  ])("creates only a draft website PR from the reviewed base (%s)", (scenario) =>
    Effect.gen(function* () {
      const writes: string[] = [];
      const branch = "release-notes/v0.0.035";
      const base = "release/stable";
      const tree = "b".repeat(40);
      const commit = "c".repeat(40);
      const repo = { full_name: input.repository };
      const pr = "https://github.com/org/repo/pull/23";
      const releases = yield* mockRelease(async (target, init) => {
        const endpoint = new URL(String(target));
        assert.equal(endpoint.origin, "https://api.github.com");
        assert.equal(init?.redirect, "error");
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer work-token");
        const path = decodeURIComponent(endpoint.pathname).replace(/^\/repos\/org\/repo/, "");
        if (path === "/user") return Response.json({ login: "work" });
        if (!path)
          return Response.json({
            full_name: scenario === "wrong repo" ? "org/other" : input.repository,
            default_branch: base,
          });
        if (path === "/git/ref/heads/" + base) {
          const stale = scenario === "stale" || (scenario === "moved" && writes.length > 0);
          return Response.json({
            ref: "refs/heads/" + base,
            object: { type: "commit", sha: stale ? commit : input.head },
          });
        }
        if (path === "/git/matching-refs/heads/" + branch)
          return Response.json(scenario === "branch" ? [{}] : []);
        if (path === "/git/commits/" + input.head)
          return Response.json({ sha: input.head, tree: { sha: tree } });
        if (path.startsWith("/git/trees/")) {
          const sha = path.slice("/git/trees/".length);
          const existing =
            sha === tree
              ? {
                  path: "website",
                  type: scenario === "ancestor" ? "blob" : "tree",
                  sha: "e".repeat(40),
                }
              : sha === "e".repeat(40)
                ? { path: "releases", type: "tree", sha: "f".repeat(40) }
                : { path: "v0.0.035.md", type: "blob", sha: commit };
          return Response.json({
            sha,
            truncated: false,
            tree: scenario === "file" || scenario === "ancestor" ? [existing] : [],
          });
        }
        writes.push(path);
        assert.equal(init?.method, "POST");
        const payload = await new Response(init?.body).json();
        const created = (value: unknown) => Response.json(value, { status: 201 });
        if (path === "/git/trees") {
          assert.deepStrictEqual(payload, {
            base_tree: tree,
            tree: [
              {
                path: "website/releases/v0.0.035.md",
                type: "blob",
                mode: "100644",
                content: input.body + "\n",
              },
            ],
          });
          return created({ sha: "d".repeat(40) });
        }
        if (path === "/git/commits") {
          assert.deepStrictEqual(payload.parents, [input.head]);
          assert.equal(payload.tree, "d".repeat(40));
          return created({ sha: commit });
        }
        if (path === "/git/refs") {
          assert.deepStrictEqual(payload, { ref: "refs/heads/" + branch, sha: commit });
          return created({ ref: payload.ref, object: { type: "commit", sha: commit } });
        }
        assert.equal(path, "/pulls");
        assert.deepStrictEqual([payload.head, payload.base, payload.draft], [branch, base, true]);
        return created({
          number: 23,
          html_url: pr,
          draft: scenario !== "wrong PR",
          head: { repo, ref: branch, sha: commit },
          base: { repo, ref: base, sha: input.head },
        });
      });
      const result = yield* Effect.result(releases.website(input));
      if (scenario === "success") {
        assert.equal(result._tag, "Success");
        if (result._tag === "Success") assert.equal(result.success, pr);
        assert.deepStrictEqual(writes, ["/git/trees", "/git/commits", "/git/refs", "/pulls"]);
      } else {
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") {
          assert.equal(
            result.failure,
            scenario === "wrong PR"
              ? "receipt"
              : ["branch", "file", "ancestor"].includes(scenario)
                ? "collision"
                : "base",
          );
        }
        if (scenario === "moved") assert.isFalse(writes.includes("/pulls"));
        else if (scenario !== "wrong PR") assert.deepStrictEqual(writes, []);
      }
    }),
  );

  it.effect.each([
    "success",
    "changed",
    "swap",
    "redirect",
    "wrong url",
    "digest",
    "extra asset",
    "tag race",
  ])("only publishes a draft with the reviewed installer (%s)", (scenario) =>
    Effect.gen(function* () {
      const sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
      const asset = { file: "/dist/setup.exe", sha256 };
      let reads = 0;
      const files = FileSystem.layerNoop({
        lstat: () =>
          Effect.succeed({
            type: "File",
            size: ByteSize.fromInputUnsafe(3),
            dev: 0n,
            mode: 0,
            mtime: Option.none(),
            atime: Option.none(),
            birthtime: Option.none(),
            ino: Option.none(),
            nlink: Option.none(),
            uid: Option.none(),
            gid: Option.none(),
            rdev: Option.none(),
            blksize: Option.none(),
            blocks: Option.none(),
          }),
        stream: () =>
          Stream.suspend(() => {
            reads++;
            const changed = scenario === "changed" || (scenario === "swap" && reads > 1);
            return Stream.make(
              new TextEncoder().encode("a"),
              new TextEncoder().encode(changed ? "xx" : "bc"),
            );
          }),
      });
      const upload = "https://uploads.github.com/repos/org/repo/releases/7/assets";
      const draft = {
        id: 7,
        draft: true,
        tag_name: input.version,
        target_commitish: input.head,
        name: input.version,
        body: input.body,
        assets: [],
        upload_url:
          (scenario === "wrong url" ? upload.replace("github.com", "example.org") : upload) +
          "{?name,label}",
      };
      const receipt = {
        id: 9,
        name: "setup.exe",
        state: "uploaded",
        size: 3,
        digest: "sha256:" + sha256,
      };
      let drafts = 0;
      let uploads = 0;
      let received = "";
      let published = 0;
      const releases = yield* mockRelease(async (target, init) => {
        const endpoint = new URL(String(target));
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer work-token");
        if (endpoint.pathname === "/user") return Response.json({ login: "work" });
        if (endpoint.pathname.includes("matching-refs"))
          return Response.json(scenario === "tag race" && uploads ? [{}] : []);
        if (endpoint.pathname.endsWith("/assets")) {
          uploads++;
          assert.equal(endpoint.href, upload + "?name=setup.exe");
          assert.equal(init?.redirect, "error");
          assert.equal(new Headers(init?.headers).get("content-length"), "3");
          received = await new Response(init?.body).text();
          assert.equal(received, "abc");
          if (scenario === "redirect") return Response.redirect("https://example.org/", 307);
          return Response.json(
            { ...receipt, digest: scenario === "digest" ? "bad" : receipt.digest },
            { status: 201 },
          );
        }
        assert.equal(endpoint.origin, "https://api.github.com");
        if (endpoint.pathname.endsWith("/releases")) {
          drafts++;
          assert.isTrue((await new Response(init?.body).json()).draft);
          return Response.json(draft, { status: 201 });
        }
        assert.equal(endpoint.pathname, "/repos/org/repo/releases/7");
        if (init?.method === "GET")
          return Response.json({
            ...draft,
            assets: scenario === "extra asset" ? [receipt, receipt] : [receipt],
          });
        published++;
        assert.equal(init?.method, "PATCH");
        assert.deepStrictEqual(await new Response(init?.body).json(), { draft: false });
        return Response.json({ ...draft, draft: false, html_url: url, assets: [receipt] });
      }, files);
      const result = yield* Effect.result(releases.publish({ ...input, asset }));
      assert.equal(result._tag, scenario === "success" ? "Success" : "Failure");
      assert.equal(drafts, scenario === "changed" ? 0 : 1);
      assert.equal(uploads, ["changed", "wrong url"].includes(scenario) ? 0 : 1);
      assert.equal(received, uploads && scenario !== "swap" ? "abc" : "");
      assert.equal(published, scenario === "success" ? 1 : 0);
    }),
  );

  it.effect.each([
    "disabled",
    "unselected",
    "changed",
    "override",
    "saved token",
    "missing",
    "no push access",
    "wrong viewer",
    "existing tag",
    "revoked",
    "wrong receipt",
    "publish",
  ])("pins the selected login for both the tag check and release (%s)", (scenario) => {
    const calls: Array<ReadonlyArray<string>> = [];
    const requests: string[] = [];
    const host = TestSourceControlHost.layer({
      settings: applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
        sourceControlHosts: {
          github: {
            tokens: scenario === "saved token" ? { "github.com": "saved" } : {},
            hosts: {
              "github.com":
                scenario === "unselected"
                  ? { enabled: true }
                  : scenario === "changed"
                    ? { enabled: true, account: "other" }
                    : { ...selected, enabled: scenario !== "disabled" },
            },
          },
        },
      }),
      process: {
        run: ({ args }) => {
          calls.push(args);
          const token = args.includes("work") ? "work-token" : "personal-token";
          return Effect.succeed(
            TestSourceControlHost.processOutput(scenario === "missing" ? "" : token),
          );
        },
      },
    });
    return Effect.gen(function* () {
      const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          assert.equal(request.headers.authorization, "Bearer work-token");
          const { origin, pathname: path } = new URL(request.url);
          assert.equal(origin, "https://api.github.com");
          requests.push(`${request.method} ${path}`);
          const response = (body: unknown, status = 200) =>
            HttpClientResponse.fromWeb(request, Response.json(body, { status }));
          if (path === "/user") {
            return response({ login: scenario === "wrong viewer" ? "personal" : "work" });
          }
          if (path === "/repos/org/repo") {
            return response({
              full_name: "org/repo",
              permissions: { push: scenario !== "no push access" },
            });
          }
          if (request.method === "GET") {
            if (scenario === "revoked") {
              yield* settings.update({
                sourceControlHosts: { github: { hosts: { "github.com": { enabled: false } } } },
              });
            }
            return response(scenario === "existing tag" ? [{ ref: "refs/tags/v0.0.035" }] : []);
          }
          assert.equal(request.body._tag, "Uint8Array");
          if (request.body._tag !== "Uint8Array") return yield* Effect.die("Missing release body");
          assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(request.body.body)), {
            tag_name: input.version,
            target_commitish: input.head,
            name: input.version,
            body: input.body,
            draft: false,
          });
          return response(
            {
              tag_name: input.version,
              target_commitish: scenario === "wrong receipt" ? "b".repeat(40) : input.head,
              draft: false,
              html_url: url,
            },
            201,
          );
        }),
      );
      const releases = yield* makeGitHubReleases.pipe(
        Effect.provide(GitHubRest.layer),
        Effect.provideService(HttpClient.HttpClient, http),
      );
      if (["missing", "wrong viewer", "no push access", "publish"].includes(scenario)) {
        const preflight = yield* Effect.result(releases.account(input.repository));
        assert.equal(preflight._tag, scenario === "publish" ? "Success" : "Failure");
        assert.deepStrictEqual(
          requests,
          ["GET /user", "GET /repos/org/repo"].slice(
            0,
            scenario === "missing" ? 0 : scenario === "wrong viewer" ? 1 : 2,
          ),
        );
        if (scenario === "no push access") return;
        requests.length = 0;
        calls.length = 0;
      }
      const result = yield* Effect.result(releases.publish(input));
      if (scenario === "publish") {
        assert.deepStrictEqual(result._tag, "Success");
        if (result._tag === "Success") assert.equal(result.success, url);
      } else {
        assert.equal(result._tag, "Failure");
      }
      const blocked = ["disabled", "unselected", "changed", "override", "saved token"].includes(
        scenario,
      );
      assert.deepStrictEqual(
        calls,
        blocked ? [] : [["auth", "token", "--hostname", "github.com", "--user", "work"]],
      );
      const expected = [
        "GET /user",
        "GET /repos/org/repo/git/matching-refs/tags/v0.0.035",
        "POST /repos/org/repo/releases",
      ];
      const count =
        blocked || scenario === "missing"
          ? 0
          : scenario === "wrong viewer"
            ? 1
            : scenario === "existing tag" || scenario === "revoked"
              ? 2
              : 3;
      assert.deepStrictEqual(requests, expected.slice(0, count));
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          GitHubCredentials.layer,
          Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({ enabled: false }),
          GitHubQuota.layer,
          SourceControlRateLimit.layer,
        ).pipe(
          Layer.provideMerge(Layer.mergeAll(host, NodeCrypto.layer, FileSystem.layerNoop({}))),
        ),
      ),
      Effect.provideService(
        HostProcess.Environment,
        scenario === "override" ? { GH_TOKEN: "other" } : {},
      ),
    );
  });
});

describe("starred", () => {
  it.effect("checks and stars only a valid repository, true only on 204", () => {
    const paths: Array<string> = [];
    const starred = new Set(["user/starred/pingdotgg/t3code"]);
    const api = Layer.mock(GitHubRest.GitHubRest)({
      rest: (input) => {
        paths.push(`${input.method ?? "GET"} ${input.path}`);
        return starred.has(input.path)
          ? Effect.succeed({
              status: 204,
              headers: {},
              body: "",
              truncated: false,
              invalidUtf8: false,
            })
          : Effect.fail(
              new GitHubRequestPolicy.GitHubApiNotFoundError({
                host: input.host,
                operation: input.operation,
              }),
            );
      },
    });
    return Effect.gen(function* () {
      const isStarred = yield* makeIsRepositoryStarred;
      const star = yield* makeStarRepository;
      assert.isTrue(yield* isStarred("github.com", "pingdotgg/t3code"));
      assert.isFalse(yield* isStarred("github.com", "pingdotgg/uploadthing"));
      assert.isFalse(yield* isStarred("github.com", "pingdotgg/t3code/../../user"));
      assert.isFalse(yield* isStarred("github.com", "../repos"));
      assert.isTrue(yield* star("github.com", "pingdotgg/t3code"));
      assert.isFalse(yield* star("github.com", "pingdotgg/uploadthing"));
      assert.isFalse(yield* star("github.com", "pingdotgg/t3code/../../user"));
      assert.isFalse(yield* star("github.com", "../repos"));
      assert.deepStrictEqual(paths, [
        "GET user/starred/pingdotgg/t3code",
        "GET user/starred/pingdotgg/uploadthing",
        "PUT user/starred/pingdotgg/t3code",
        "PUT user/starred/pingdotgg/uploadthing",
      ]);
    }).pipe(Effect.provide(api));
  });
});
