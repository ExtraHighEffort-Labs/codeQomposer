// oxlint-disable-next-line effecttsgo/node-builtin-import -- Hash installer chunks incrementally without buffering the file.
import * as NodeCrypto from "node:crypto";

import { ProjectReleaseReview, ProjectReleaseVersion } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";

import * as GitHubCredentials from "./GitHubCredentials.ts";
import { PinnedGitHubCredential } from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

interface ReleaseInput {
  readonly repository: string;
  readonly account: string;
  readonly version: string;
  readonly head: string;
  readonly body: string;
}

interface ReleaseAsset {
  readonly file: string;
  readonly sha256: string;
}

const sha = ProjectReleaseReview.fields.head;
const isReleaseVersion = Schema.is(ProjectReleaseVersion);
const isReleaseHead = Schema.is(sha);
const viewer = Schema.decodeOption(Schema.fromJsonString(Schema.Struct({ login: Schema.String })));
const access = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      full_name: Schema.String,
      permissions: Schema.Struct({ push: Schema.Boolean }),
    }),
  ),
);
const id = Schema.Int.check(Schema.isGreaterThan(0));
const object = Schema.Struct({ sha });
const reference = Schema.Struct({
  ref: Schema.String,
  object: Schema.Struct({ type: Schema.Literal("commit"), sha }),
});
const repositoryInfo = Schema.Struct({ full_name: Schema.String, default_branch: Schema.String });
const directory = Schema.Struct({
  sha,
  truncated: Schema.Literal(false),
  tree: Schema.Array(Schema.Struct({ path: Schema.String, type: Schema.String, sha })),
});
const side = Schema.Struct({
  ref: Schema.String,
  sha,
  repo: Schema.Struct({ full_name: Schema.String }),
});
const pullRequest = Schema.Struct({
  number: id,
  draft: Schema.Literal(true),
  html_url: Schema.String,
  head: side,
  base: side,
});
const release = {
  tag_name: Schema.String,
  target_commitish: Schema.String,
  draft: Schema.Boolean,
};
const published = Schema.Struct({ ...release, html_url: Schema.String });
const installer = Schema.Struct({
  id,
  name: Schema.String,
  size: id,
  state: Schema.Literal("uploaded"),
  digest: Schema.String,
});
const staged = Schema.Struct({
  ...release,
  id,
  name: Schema.String,
  body: Schema.String,
  upload_url: Schema.String,
  assets: Schema.Array(installer),
});

const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(body).pipe(
    Effect.mapError(() => "receipt" as const),
  );

const prepareAsset = Effect.fn("GitHubDriver.prepareReleaseAsset")(function* (
  fs: FileSystem.FileSystem,
  { file, sha256 }: ReleaseAsset,
) {
  const name = file.split(/[\\/]/).at(-1);
  if (
    !name ||
    !/^[\w-][\w.+-]{0,159}\.(?:exe|msi|pkg|dmg|deb|AppImage|tgz)$/i.test(name) ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    return yield* Effect.fail("asset" as const);
  const info = yield* fs.lstat(file).pipe(Effect.mapError(() => "asset" as const));
  const size = Number(info.size);
  if (info.type !== "File" || size < 1 || size >= 2 ** 31)
    return yield* Effect.fail("asset" as const);

  // Check the whole file before creating a draft. Authorize each chunk again before it leaves
  // the machine, since the file can be replaced or modified between verification and upload.
  const hash = NodeCrypto.createHash("sha256");
  const chunks: string[] = [];
  let count = 0;
  const bytes = () => fs.stream(file, { chunkSize: 256 * 1024, bytesToRead: size + 1 });
  const digest = (chunk: Uint8Array) => NodeCrypto.createHash("sha256").update(chunk).digest("hex");
  yield* bytes().pipe(
    Stream.runForEach((chunk) => {
      count += chunk.length;
      if (count > size || chunks.length >= 32768) return Effect.fail("asset" as const);
      hash.update(chunk);
      chunks.push(digest(chunk));
      return Effect.void;
    }),
    Effect.mapError(() => "asset" as const),
  );
  if (count !== size || hash.digest("hex") !== sha256) return yield* Effect.fail("asset" as const);
  const stream = bytes().pipe(
    Stream.zipWithIndex,
    Stream.mapEffect(([chunk, index]) =>
      chunks[index] === digest(chunk) ? Effect.succeed(chunk) : Effect.fail("asset" as const),
    ),
  );
  return { name, size, stream, digest: `sha256:${sha256}` };
});

export const makeGitHubReleases = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const fs = yield* FileSystem.FileSystem;
  const credentials = yield* GitHubCredentials.makeReleaseCredentials;
  const host = "github.com";
  const configuredAccount = (repository: string) =>
    credentials.account(repository).pipe(Effect.mapError(() => "account" as const));

  const session = Effect.fn("GitHubDriver.releaseSession")(function* (
    repository: string,
    login: string,
  ) {
    if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repository) || /\/\.{1,2}$/.test(repository))
      return yield* Effect.fail("invalid" as const);

    const pinned = yield* credentials
      .get(repository, login)
      .pipe(Effect.mapError(() => "account" as const));
    const rest = Effect.fn("GitHubDriver.releaseRequest")(function* (
      path: string,
      payload?: unknown,
      method: "GET" | "POST" | "PATCH" = payload === undefined ? "GET" : "POST",
      releaseAsset?: GitHubRest.GitHubRestInput["releaseAsset"],
    ) {
      if (method !== "GET" && (yield* configuredAccount(repository)) !== pinned.account)
        return yield* Effect.fail("account" as const);
      const reply = yield* api
        .rest({
          host,
          operation: "projectRelease",
          path,
          method,
          body: payload,
          ...(releaseAsset ? { releaseAsset, timeout: "15 minutes" } : {}),
          allowReserve: false,
          maxResponseBytes: 2_000_000,
        })
        .pipe(
          Effect.provideService(PinnedGitHubCredential, pinned),
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.mapError(() => "request" as const),
        );
      if (reply.status !== (method === "POST" ? 201 : 200) || reply.truncated || reply.invalidUtf8)
        return yield* Effect.fail("request" as const);
      return reply.body;
    });
    const user = viewer(yield* rest("user"));
    if (Option.isNone(user) || user.value.login.toLowerCase() !== login.toLowerCase())
      return yield* Effect.fail("account" as const);
    return rest;
  });

  const account = Effect.fn("GitHubDriver.releasePreflight")(function* (repository: string) {
    const login = yield* configuredAccount(repository);
    const read = yield* session(repository, login);
    const repo = access(yield* read(`repos/${repository}`));
    if (
      Option.isNone(repo) ||
      repo.value.full_name.toLowerCase() !== repository.toLowerCase() ||
      !repo.value.permissions.push
    )
      return yield* Effect.fail("account" as const);
    return login;
  });

  const connect = (input: ReleaseInput) =>
    isReleaseVersion(input.version) && isReleaseHead(input.head) && input.body.trim()
      ? session(input.repository, input.account)
      : Effect.fail("invalid" as const);

  const website = Effect.fn("GitHubDriver.website")(function* (input: ReleaseInput) {
    const { repository, version, head, body } = input;
    const rest = yield* connect(input);
    const prefix = `repos/${repository}`;
    const branch = `release-notes/${version}`;
    const checkBase = Effect.fn("GitHubDriver.checkWebsiteBase")(function* () {
      const repo = yield* decode(repositoryInfo, yield* rest(prefix));
      const base = repo.default_branch;
      if (
        repo.full_name !== repository ||
        !base ||
        base === branch ||
        base.split("/").some((part) => !part || part.startsWith("."))
      )
        return yield* Effect.fail("base" as const);
      const path = base.split("/").map(encodeURIComponent).join("/");
      const current = yield* decode(reference, yield* rest(`${prefix}/git/ref/heads/${path}`));
      if (current.ref !== `refs/heads/${base}` || current.object.sha !== head)
        return yield* Effect.fail("base" as const);
      return base;
    });
    const base = yield* checkBase();
    const matches = yield* rest(`${prefix}/git/matching-refs/heads/${branch}`);
    if (!/^\[\s*\]$/.test(matches.trim())) return yield* Effect.fail("collision" as const);
    const parent = yield* decode(
      Schema.Struct({ sha, tree: object }),
      yield* rest(`${prefix}/git/commits/${head}`),
    );
    if (parent.sha !== head) return yield* Effect.fail("base" as const);
    const parts = ["website", "releases", `${version}.md`];
    let tree = parent.tree.sha;
    // A nested Git tree update would also replace an existing blob at an ancestor path.
    for (const part of parts) {
      const dir = yield* decode(directory, yield* rest(`${prefix}/git/trees/${tree}`));
      if (dir.sha !== tree) return yield* Effect.fail("receipt" as const);
      const entry = dir.tree.find((item) => item.path.toLowerCase() === part.toLowerCase());
      if (!entry) break;
      if (entry.path !== part || entry.type !== "tree" || part === parts.at(-1))
        return yield* Effect.fail("collision" as const);
      tree = entry.sha;
    }
    const title = `Add website release notes for ${version}`;
    const next = yield* decode(
      object,
      yield* rest(`${prefix}/git/trees`, {
        base_tree: parent.tree.sha,
        tree: [{ path: parts.join("/"), mode: "100644", type: "blob", content: `${body}\n` }],
      }),
    );
    const commit = yield* decode(
      object,
      yield* rest(`${prefix}/git/commits`, {
        message: title,
        tree: next.sha,
        parents: [head],
      }),
    );
    if ((yield* checkBase()) !== base) return yield* Effect.fail("base" as const);
    const ref = `refs/heads/${branch}`;
    const created = yield* decode(
      reference,
      yield* rest(`${prefix}/git/refs`, { ref, sha: commit.sha }),
    );
    if (created.ref !== ref || created.object.sha !== commit.sha)
      return yield* Effect.fail("receipt" as const);
    if ((yield* checkBase()) !== base) return yield* Effect.fail("base" as const);
    const pr = yield* decode(
      pullRequest,
      yield* rest(`${prefix}/pulls`, {
        title,
        head: branch,
        base,
        draft: true,
      }),
    );
    const url = `https://github.com/${repository}/pull/${pr.number}`;
    if (
      pr.html_url !== url ||
      pr.head.repo.full_name !== repository ||
      pr.base.repo.full_name !== repository ||
      pr.head.ref !== branch ||
      pr.head.sha !== commit.sha ||
      pr.base.ref !== base ||
      pr.base.sha !== head
    )
      return yield* Effect.fail("receipt" as const);
    return url;
  });

  const publish = Effect.fn("GitHubDriver.publishRelease")(function* (
    input: ReleaseInput & { readonly asset?: ReleaseAsset },
  ) {
    const { repository, version, head, body } = input;
    const rest = yield* connect(input);
    const asset = input.asset === undefined ? undefined : yield* prepareAsset(fs, input.asset);
    const prefix = `repos/${repository}`;
    const checkTag = Effect.fn("GitHubDriver.checkReleaseTag")(function* () {
      const matches = yield* rest(`${prefix}/git/matching-refs/tags/${version}`);
      if (!/^\[\s*\]$/.test(matches.trim())) return yield* Effect.fail("tag" as const);
    });
    yield* checkTag();
    const created = yield* rest(`${prefix}/releases`, {
      tag_name: version,
      target_commitish: head,
      name: version,
      body,
      draft: asset !== undefined,
    });
    let result = created;
    if (asset) {
      const draft = yield* decode(staged, created);
      const path = `${prefix}/releases/${draft.id}`;
      const endpoint = `https://uploads.github.com/${path}/assets{?name,label}`;
      const matchesRelease = (candidate: typeof draft) =>
        candidate.id === draft.id &&
        candidate.name === version &&
        candidate.tag_name === version &&
        candidate.target_commitish === head &&
        candidate.body === body &&
        candidate.upload_url === endpoint;
      if (!draft.draft || !matchesRelease(draft) || draft.assets.length !== 0)
        return yield* Effect.fail("receipt" as const);
      const uploaded = yield* decode(
        installer,
        yield* rest(
          `${path}/assets?name=${encodeURIComponent(asset.name)}`,
          undefined,
          "POST",
          asset,
        ),
      );
      const matchesAsset = (candidate: typeof uploaded) =>
        candidate.id === uploaded.id &&
        candidate.size === asset.size &&
        candidate.digest === asset.digest &&
        candidate.name === asset.name;
      if (!matchesAsset(uploaded)) return yield* Effect.fail("asset" as const);
      const verified = (candidate: typeof draft) =>
        matchesRelease(candidate) &&
        candidate.assets.length === 1 &&
        candidate.assets.every(matchesAsset);
      const current = yield* decode(staged, yield* rest(path));
      if (!current.draft || !verified(current)) return yield* Effect.fail("receipt" as const);
      yield* checkTag();
      result = yield* rest(path, { draft: false }, "PATCH");
      if (!verified(yield* decode(staged, result))) return yield* Effect.fail("receipt" as const);
    }
    const receipt = yield* decode(published, result);
    const url = `https://github.com/${repository}/releases/tag/${version}`;
    if (
      receipt.draft ||
      receipt.tag_name !== version ||
      receipt.target_commitish !== head ||
      receipt.html_url !== url
    )
      return yield* Effect.fail("receipt" as const);
    return url;
  });
  return { account, publish, website };
});
