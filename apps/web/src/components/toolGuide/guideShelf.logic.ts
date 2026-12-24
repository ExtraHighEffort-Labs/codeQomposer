import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import type { GuideDraft, GuideArtifact } from "./guide";

export const GUIDE_SHELF = "t3code:tool-guide:v1";
const Draft = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  recipientId: Schema.String,
  instruction: Schema.String,
  artifactId: Schema.NullOr(Schema.String),
  activityId: Schema.NullOr(Schema.String),
  excerpt: Schema.String,
  includeArtifact: Schema.Boolean,
  includeExcerpt: Schema.Boolean,
  sentThreadId: Schema.NullOr(ThreadId),
});
const Restore = Schema.Struct({
  id: Schema.String,
  source: Schema.String,
  at: Schema.String,
  version: Schema.Number,
});
export const Shelves = Schema.Array(
  Schema.Struct({
    environmentId: EnvironmentId,
    threadId: ThreadId,
    drafts: Schema.Array(Draft),
    restores: Schema.Array(Restore),
  }),
);
export type Shelf = (typeof Shelves.Type)[number];
export const NO_SHELVES: typeof Shelves.Type = [];
export function sameSource(item: ScopedThreadRef, ref: ScopedThreadRef) {
  return item.environmentId === ref.environmentId && item.threadId === ref.threadId;
}

export function selectedArtifact(artifacts: readonly GuideArtifact[], id: string | undefined) {
  // A stale link must never select a different file for a download or handoff.
  return (id === undefined ? artifacts[0] : artifacts.find((item) => item.id === id)) ?? null;
}
export function clearGuideShelf(environmentId: EnvironmentId, threadId?: ThreadId) {
  writeLocalStorageValue(
    GUIDE_SHELF,
    (items) =>
      items.filter(
        (item) =>
          item.environmentId !== environmentId ||
          (threadId !== undefined && item.threadId !== threadId),
      ),
    NO_SHELVES,
    Shelves,
  );
}

export function saveShelf(ref: ScopedThreadRef, change: (current: Shelf) => Shelf): boolean {
  const current = readLocalStorageValue(GUIDE_SHELF, NO_SHELVES, Shelves);
  const next = change(
    current.find((item) => sameSource(item, ref)) ?? { ...ref, drafts: [], restores: [] },
  );
  const others = current.filter((item) => !sameSource(item, ref));
  const updated = [next, ...others].filter((item) => item.drafts.length || item.restores.length);
  if (updated.length > 100 || next.drafts.length > 64 || JSON.stringify(updated).length > 1_000_000)
    return false;
  writeLocalStorageValue(GUIDE_SHELF, updated, NO_SHELVES, Shelves);
  const saved = readLocalStorageValue(GUIDE_SHELF, NO_SHELVES, Shelves);
  return Schema.toEquivalence(Shelves)(saved, updated);
}

export function withDraft(shelf: Shelf, draft: GuideDraft): Shelf {
  const existing = shelf.drafts.find((item) => item.id === draft.id);
  if (existing?.sentThreadId) return shelf;
  const drafts = [draft, ...shelf.drafts.filter((item) => item.id !== draft.id)];
  return { ...shelf, drafts };
}

export function restoredArtifacts(
  originals: readonly GuideArtifact[],
  restores: readonly (typeof Restore.Type)[],
) {
  if (!restores.length) return originals;
  const artifacts = new Map(originals.map((item) => [item.id, item]));
  const result: GuideArtifact[] = [...originals];
  for (const restore of restores) {
    const source = artifacts.get(restore.source);
    if (!source) continue;
    result.push({
      ...source,
      at: restore.at,
      id: restore.id,
      originalId: source.id,
      version: restore.version,
    });
  }
  const latest = new Map<string, number>();
  const chronological = result.sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at) || a.version - b.version,
  );
  return chronological
    .map((item) => {
      const version = Math.max(item.version, (latest.get(item.group) ?? 0) + 1);
      latest.set(item.group, version);
      return item.version === version ? item : { ...item, version };
    })
    .reverse();
}
