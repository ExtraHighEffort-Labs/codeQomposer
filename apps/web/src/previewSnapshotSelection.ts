export interface PreviewSnapshotSelection {
  versionId: string;
  version: number;
}

export function validSnapshotSelection(value: unknown): value is PreviewSnapshotSelection {
  return (
    typeof value === "object" &&
    value !== null &&
    "versionId" in value &&
    typeof value.versionId === "string" &&
    value.versionId.length > 0 &&
    "version" in value &&
    typeof value.version === "number" &&
    Number.isSafeInteger(value.version) &&
    value.version > 0
  );
}
