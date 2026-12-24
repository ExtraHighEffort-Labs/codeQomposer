import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";

/** One site of one thread on one environment: the reach of a saved reference. */
export interface ReferenceScope {
  readonly environmentId: string;
  readonly threadId: string;
  readonly siteKey: string;
}

// Only ids are kept: never a route, an address or an image.
const StoredReference = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.String,
  siteKey: Schema.String,
  versionId: Schema.String,
});
type StoredReference = typeof StoredReference.Type;
export const StoredReferences = Schema.Array(StoredReference);

export const COMPARE_REFERENCE_STORAGE_KEY = "t3code:preview-compare-reference:v1";
// Most recent first and capped, so threads that come and go do not grow storage.
export const MAX_STORED_REFERENCES = 50;
export const NO_REFERENCES: readonly StoredReference[] = [];

const inScope = (entry: StoredReference, scope: ReferenceScope) =>
  entry.environmentId === scope.environmentId &&
  entry.threadId === scope.threadId &&
  entry.siteKey === scope.siteKey;

const ofSite = (version: PreviewVersion, scope: ReferenceScope) =>
  version.siteKey === scope.siteKey && version.threadId === scope.threadId;

/** The site of the newest compared version, or null until this thread has one. */
export function referenceScope(
  threadRef: ScopedThreadRef,
  versions: readonly PreviewVersion[],
): ReferenceScope | null {
  const newest = versions[0];
  if (!newest || newest.threadId !== threadRef.threadId) return null;
  return {
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    siteKey: newest.siteKey,
  };
}

/** The saved version, while the server still keeps it; a pruned one reads as no reference. */
export function findReference(
  entries: readonly StoredReference[],
  scope: ReferenceScope,
  versions: readonly PreviewVersion[],
): PreviewVersion | null {
  const id = entries.find((entry) => inScope(entry, scope))?.versionId;
  if (id === undefined) return null;
  return versions.find((version) => version.id === id && ofSite(version, scope)) ?? null;
}

export function rememberReference(
  entries: readonly StoredReference[],
  scope: ReferenceScope,
  versionId: string | null,
): readonly StoredReference[] {
  const others = entries.filter((entry) => !inScope(entry, scope));
  if (versionId === null) return others;
  const { environmentId, threadId, siteKey } = scope;
  return [{ environmentId, threadId, siteKey, versionId }, ...others].slice(
    0,
    MAX_STORED_REFERENCES,
  );
}

/**
 * Saves `version` as the site's reference, or clears it with null, and reports whether storage now
 * holds that choice. Refuses a version of another site or thread. Files and tabs are never touched.
 */
export function saveReference(
  scope: ReferenceScope | null,
  versions: readonly PreviewVersion[],
  version: PreviewVersion | null,
): boolean {
  if (scope === null) return false;
  if (
    version !== null &&
    !versions.some((known) => known.id === version.id && ofSite(known, scope))
  )
    return false;
  const versionId = version?.id ?? null;
  writeLocalStorageValue(
    COMPARE_REFERENCE_STORAGE_KEY,
    (entries) => rememberReference(entries, scope, versionId),
    NO_REFERENCES,
    StoredReferences,
  );
  // The write logs and swallows its failures, so read back to learn whether it held.
  const saved = readLocalStorageValue(
    COMPARE_REFERENCE_STORAGE_KEY,
    NO_REFERENCES,
    StoredReferences,
  ).find((entry) => inScope(entry, scope));
  return saved?.versionId === (versionId ?? undefined);
}
