import type { PreviewVersion } from "@t3tools/contracts";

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
