import type { PreviewVersion } from "@t3tools/contracts";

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

/** An explicitly opened older snapshot takes precedence over the usual reference. */
export function initialComparison(
  versions: readonly PreviewVersion[],
  requested: PreviewVersion,
  reference: PreviewVersion | null,
) {
  const [latest, previous] = versions;
  if (!latest || !previous) return null;
  const chosen = requested.id === latest.id ? reference : requested;
  const before = versions.find((v) => v.id === chosen?.id && v.id !== latest.id) ?? previous;
  return { before: before.id, after: latest.id };
}
