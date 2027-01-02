import type { DesignSnapshot } from "@t3tools/contracts";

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

/** Keep search order and the current selection, even when it was archived on this device. */
export function visibleDesignVersions(
  matches: readonly DesignSnapshot[],
  viewingId: string | null,
  archived: ReadonlySet<string>,
  showArchived: boolean,
): DesignSnapshot[] {
  return matches.filter(({ id }) => showArchived || !archived.has(id) || id === viewingId);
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
