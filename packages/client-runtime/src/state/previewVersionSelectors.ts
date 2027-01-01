import type { PreviewVersion } from "@t3tools/contracts";
import { normalizeSearchText, searchWords } from "@t3tools/shared/searchRanking";

/** The saved page as an address, split so the path can read quieter than the origin. */
export function versionPage(version: Pick<PreviewVersion, "root" | "route" | "port">): {
  readonly origin: string | null;
  readonly path: string;
} {
  if (version.port !== null) return { origin: `localhost:${version.port}`, path: version.route };
  // A workspace file reads as its project path: index.html, or site/index.html under a root.
  const route = version.root ? version.route : version.route.replace(/^\/(?=.)/, "");
  return { origin: null, path: version.root + route };
}

/** Whether a version's number, page address or request holds every word of the search. */
export function versionMatches(
  version: PreviewVersion,
  request: string | null,
  query: string,
): boolean {
  const { origin, path } = versionPage(version);
  const text = normalizeSearchText(
    [`v${version.version}`, origin ? `http://${origin}${path}` : path, request ?? ""].join(" "),
  );
  return searchWords(query).every((word) => text.includes(word));
}

/**
 * The strip's frames, oldest first: the listed versions, plus designs and the pinned ones. The
 * compared pair must be pinned, or a handle would have no frame to sit on.
 */
export function filmFrames(
  versions: readonly PreviewVersion[],
  listed: (version: PreviewVersion) => boolean,
  pinnedIds: readonly (string | null)[],
): PreviewVersion[] {
  return versions
    .filter(
      (version) =>
        version.source !== undefined || pinnedIds.includes(version.id) || listed(version),
    )
    .reverse();
}
