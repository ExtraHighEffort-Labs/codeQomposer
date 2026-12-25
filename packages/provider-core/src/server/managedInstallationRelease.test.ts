import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { newestGitHubRelease } from "./managedInstallationRelease.ts";

const digest = "a".repeat(64);
const base = "https://github.com/owner/tool/releases/download";
const release = (version: string, change: object = {}, asset: object = {}) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: false,
  assets: [
    {
      name: `tool-${version}.tgz`,
      size: 12,
      digest: `sha256:${digest}`,
      browser_download_url: `${base}/v${version}/tool-${version}.tgz`,
      ...asset,
    },
    {
      name: `tool-${version}.tgz.sha256`,
      size: 80,
      browser_download_url: `${base}/v${version}/tool-${version}.tgz.sha256`,
    },
  ],
  ...change,
});

describe("GitHub release lookup", () => {
  it.effect.each([
    {
      name: "the newest stable release",
      releases: [
        release("1.9.0"),
        release("1.10.0"),
        release("1.11.0", { prerelease: true }),
        release("1.12.0", { draft: true }),
        release("2.0.0", { tag_name: "nightly-2.0.0" }),
      ],
      version: "1.10.0",
    },
    { name: "a rate limit", releases: [], status: 403, version: null },
    { name: "a missing digest", releases: [release("1.0.0", {}, { digest: null })], version: null },
    {
      name: "a digest that differs from the checksum file",
      releases: [release("1.0.0", {}, { digest: `sha256:${"b".repeat(64)}` })],
      version: null,
    },
    {
      name: "an asset hosted elsewhere",
      releases: [release("1.0.0", {}, { browser_download_url: "https://example.test/x.tgz" })],
      version: null,
    },
    { name: "a missing asset", releases: [release("1.0.0", { assets: [] })], version: null },
  ])("handles $name", ({ releases, version, ...row }) =>
    Effect.gen(function* () {
      const found = yield* newestGitHubRelease({
        repository: "owner/tool",
        tagPattern: /^v(\d+\.\d+\.\d+)$/u,
        assetName: (value) => `tool-${value}.tgz`,
      }).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                request.url.startsWith("https://api.github.com/")
                  ? Response.json(releases, { status: "status" in row ? row.status : 200 })
                  : new Response(`${digest}  tool.tgz\n`),
              ),
            ),
          ),
        ),
      );
      assert.strictEqual(found?.version ?? null, version);
      if (found) assert.strictEqual(found.sha256, digest);
    }),
  );
});
