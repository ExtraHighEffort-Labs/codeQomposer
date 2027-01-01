import type { DesignSnapshot } from "@t3tools/contracts";

export const INLINE_VERSIONS = 3;

/** The latest version and those a build uses stay listed even if this device archived them. */
export function archivedVersions(
  snapshots: readonly DesignSnapshot[],
  stored: readonly string[],
  inBuild: (id: string) => boolean,
): ReadonlySet<string> {
  const latest = snapshots.at(-1)?.id;
  const ids = new Set(stored);
  return new Set(
    snapshots.flatMap(({ id }) => (ids.has(id) && id !== latest && !inBuild(id) ? [id] : [])),
  );
}

/** The versions beside the draft, newest first: the latest few, the one on screen and any in a build. */
export function inlineVersions(
  snapshots: readonly DesignSnapshot[],
  viewingId: string | null,
  archived: ReadonlySet<string>,
  inBuild: (id: string) => boolean,
): DesignSnapshot[] {
  const newest = [...snapshots].reverse();
  const recent = new Set(
    newest
      .filter(({ id }) => !archived.has(id))
      .slice(0, INLINE_VERSIONS)
      .map(({ id }) => id),
  );
  return newest.filter(({ id }) => recent.has(id) || id === viewingId || inBuild(id));
}

/** Newest first. A number finds versions by number or name, with that exact version on top. */
export function searchVersions(
  snapshots: readonly DesignSnapshot[],
  query: string,
  detail: (snapshot: DesignSnapshot) => string,
): DesignSnapshot[] {
  const newest = [...snapshots].reverse();
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const digits = words.length === 1 ? /^d?(\d+)$/.exec(words[0]!)?.[1] : undefined;
  if (digits !== undefined) {
    const matches = newest.filter(
      ({ number, name }) =>
        String(number).startsWith(digits) || name?.toLocaleLowerCase().includes(words[0]!),
    );
    const exact = matches.filter(({ number }) => String(number) === digits);
    return [...exact, ...matches.filter(({ number }) => String(number) !== digits)];
  }
  return newest.filter((snapshot) => {
    const text = `d${snapshot.number} ${detail(snapshot)}`.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}
