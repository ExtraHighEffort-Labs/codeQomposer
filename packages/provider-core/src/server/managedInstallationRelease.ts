import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.Boolean,
  prerelease: Schema.Boolean,
  assets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      size: Schema.Int,
      digest: Schema.optionalKey(Schema.NullOr(Schema.String)),
      browser_download_url: Schema.String,
    }),
  ),
});
const decodeReleases = Schema.decodeUnknownEffect(Schema.Array(Release));

interface GitHubReleaseAsset {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
}

/**
 * The newest stable release of a repository, or null. Nothing here is urgent, so an offline
 * machine, a rate limit, a missing asset and checksums that disagree all read as "no update".
 */
export const newestGitHubRelease = Effect.fn("managedInstallation.newestGitHubRelease")(
  function* (input: {
    /** `owner/name`. */
    readonly repository: string;
    /** Matches the whole tag of a stable release. Its first group is the version. */
    readonly tagPattern: RegExp;
    readonly assetName: (version: string) => string;
  }) {
    const http = yield* HttpClient.HttpClient;
    const get = (url: string) =>
      http
        .execute(HttpClientRequest.get(url, { headers: { accept: "application/vnd.github+json" } }))
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
    const response = yield* get(
      `https://api.github.com/repos/${input.repository}/releases?per_page=30`,
    );
    const releases = yield* response.json.pipe(Effect.flatMap(decodeReleases));
    const newest = releases
      .flatMap((release) => {
        const version = input.tagPattern.exec(release.tag_name)?.[1];
        return release.draft || release.prerelease || !version ? [] : [{ version, release }];
      })
      .sort((a, b) => compareSemverVersions(b.version, a.version))[0];
    if (!newest) return null;
    const name = input.assetName(newest.version);
    const asset = newest.release.assets.find((candidate) => candidate.name === name);
    const checksum = newest.release.assets.find((candidate) => candidate.name === `${name}.sha256`);
    const digest = /^sha256:([\da-f]{64})$/u.exec(asset?.digest ?? "")?.[1];
    const prefix = `https://github.com/${input.repository}/releases/download/`.toLowerCase();
    if (
      !asset ||
      !checksum ||
      !digest ||
      ![asset, checksum].every((file) => file.browser_download_url.toLowerCase().startsWith(prefix))
    ) {
      return null;
    }
    const published = yield* get(checksum.browser_download_url).pipe(
      Effect.flatMap((file) => file.text),
    );
    if (/^\s*([\da-f]{64})\b/iu.exec(published)?.[1]?.toLowerCase() !== digest) return null;
    return {
      version: newest.version,
      url: asset.browser_download_url,
      sha256: digest,
      bytes: asset.size,
    } satisfies GitHubReleaseAsset;
  },
  Effect.timeout("20 seconds"),
  Effect.orElseSucceed((): GitHubReleaseAsset | null => null),
);
