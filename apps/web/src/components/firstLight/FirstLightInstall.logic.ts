const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export interface OffsetTextLine {
  readonly offset: number;
  readonly text: string;
}

/** `no-file`: SHA256SUMS.txt is not beside the installer. `missing`: the installer has no digest. */
export type ChecksumState = "verified" | "unverified" | "no-file" | "missing";
export type SpaceState = "enough" | "insufficient" | "unknown";

export interface InstallReadiness {
  readonly checksum: ChecksumState;
  readonly hashLines: ReadonlyArray<OffsetTextLine> | null;
  readonly space: SpaceState;
  readonly hasDirectory: boolean;
  readonly canInstall: boolean;
}

export function formatBytes(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;

  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  let rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  if (rounded >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    rounded = Math.round((rounded / 1024) * 10) / 10;
    unitIndex += 1;
  }

  return `${rounded} ${BYTE_UNITS[unitIndex]}`;
}

export function formatSha256Lines(sha256: string): ReadonlyArray<OffsetTextLine> | null {
  const normalized = sha256.replace(/\s+/g, "").toLowerCase();
  if (!SHA256_PATTERN.test(normalized)) return null;

  const lines: OffsetTextLine[] = [];
  for (let offset = 0; offset < 64; offset += 16) {
    const row = normalized.slice(offset, offset + 16);
    lines.push({
      offset,
      text: `${row.slice(0, 4)} ${row.slice(4, 8)} ${row.slice(8, 12)} ${row.slice(12, 16)}`,
    });
  }
  return lines;
}

export function splitLocationLabel(label: string): ReadonlyArray<OffsetTextLine> {
  const trimmed = label.trim();
  if (trimmed.length === 0) return [];

  const separator = " / ";
  const parts = trimmed.split(separator);
  if (parts.length <= 1) return [{ offset: 0, text: trimmed }];

  const lines: OffsetTextLine[] = [];
  let cursor = 0;
  const nonEmpty = parts.map((part) => {
    const text = part.trim();
    const offset = cursor;
    cursor += part.length + separator.length;
    return { offset, text };
  });
  const kept = nonEmpty.filter((entry) => entry.text.length > 0);
  for (let index = 0; index < kept.length; index += 1) {
    const entry = kept[index]!;
    lines.push({
      offset: entry.offset,
      text: index < kept.length - 1 ? `${entry.text} /` : entry.text,
    });
  }
  return lines;
}

export function resolveInstallReadiness(input: {
  readonly directory: string;
  readonly verified: boolean;
  readonly checksumsPresent: boolean;
  readonly sha256: string;
  readonly freeBytes: number | null;
  readonly installedBytes: number;
}): InstallReadiness {
  const hashLines = formatSha256Lines(input.sha256);
  const checksum: ChecksumState =
    hashLines === null
      ? "missing"
      : input.verified
        ? "verified"
        : input.checksumsPresent
          ? "unverified"
          : "no-file";

  const space: SpaceState =
    input.freeBytes === null ||
    !Number.isFinite(input.freeBytes) ||
    input.freeBytes < 0 ||
    !Number.isFinite(input.installedBytes) ||
    input.installedBytes <= 0
      ? "unknown"
      : input.freeBytes >= input.installedBytes
        ? "enough"
        : "insufficient";

  const hasDirectory = input.directory.trim().length > 0;
  return {
    checksum,
    hashLines,
    space,
    hasDirectory,
    canInstall: checksum === "verified" && space === "enough" && hasDirectory,
  };
}
