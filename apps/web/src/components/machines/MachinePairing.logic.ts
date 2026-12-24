import { PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH, type EnvironmentId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { readPairingAppLink } from "@t3tools/shared/remote";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import {
  formatAccessTimestamp,
  parsePairingUrlFields,
  parseRemotePairingFields,
} from "../settings/ConnectionsSettings.logic";

export interface PairingReviewInfo {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly expiresAt: string;
  readonly admin: boolean;
  readonly projects: boolean;
  readonly commands: boolean;
  readonly manageAccess: boolean;
}

export interface ParsedPairingFields {
  readonly host: string;
  readonly pairingCode: string;
}

export type PairingCredentialDisplay =
  | {
      readonly kind: "empty";
      readonly length: 0;
      readonly groups: ReadonlyArray<ReadonlyArray<string>>;
    }
  | {
      readonly kind: "code";
      readonly length: number;
      readonly complete: boolean;
      readonly validAlphabet: boolean;
      readonly groups: ReadonlyArray<ReadonlyArray<string>>;
    }
  | {
      readonly kind: "secret";
      readonly length: number;
      readonly masked: string;
    };

export type PairingPermissionGrant = "allowed" | "off" | "unknown" | "pending";

export interface PairingPermissionRow {
  readonly id: "projects" | "commands" | "manageAccess" | "otherMachines";
  readonly grant: PairingPermissionGrant;
}

const CODE_GROUP_SIZE = 4;
const SHORT_CODE_CHARACTERS = /^[A-Za-z0-9]+$/u;
const STANDARD_CODE_PATTERN = new RegExp(
  `^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`,
  "u",
);

function buildCodeGroups(
  compact: string,
  totalLength: number = PAIRING_CODE_LENGTH,
  groupSize: number = CODE_GROUP_SIZE,
): ReadonlyArray<ReadonlyArray<string>> {
  const groups: Array<Array<string>> = [];
  for (let offset = 0; offset < totalLength; offset += groupSize) {
    const end = Math.min(offset + groupSize, totalLength);
    const group: Array<string> = [];
    for (let index = offset; index < end; index += 1) {
      group.push(compact[index] ?? "");
    }
    groups.push(group);
  }
  return groups;
}

/** Unwraps `t3code://pair` links before delegating to the shared pairing URL parser. */
export function extractPairingLinkFields(raw: string): ParsedPairingFields | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const unwrapped = readPairingAppLink(trimmed);
  if (unwrapped !== null) {
    return parsePairingUrlFields(unwrapped);
  }
  if (/^t3code(?:-[a-z]+)?:\/\//iu.test(trimmed)) {
    return null;
  }
  return parsePairingUrlFields(trimmed);
}

/** Parses manual host/code fields or a full pairing link (including `t3code://pair`). */
export function parsePairingFields(
  input: ParsedPairingFields,
  resolve: MessageResolver = mSource,
): ParsedPairingFields {
  const unwrapped = readPairingAppLink(input.host.trim());
  const nextInput = unwrapped !== null ? { ...input, host: unwrapped } : input;
  return parseRemotePairingFields(nextInput, resolve);
}

/** Classifies a pairing credential using the server's real code length and masks long secrets. */
export function classifyPairingCredential(
  raw: string,
  expectedLength: number = PAIRING_CODE_LENGTH,
): PairingCredentialDisplay {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      kind: "empty",
      length: 0,
      groups: buildCodeGroups("", expectedLength),
    };
  }

  const compact = trimmed.replaceAll(/[\s-]+/gu, "");
  if (compact.length > expectedLength || !SHORT_CODE_CHARACTERS.test(compact)) {
    const bulletGroups = [4, 4, 4].map((count) => "•".repeat(count)).join(" ");
    return {
      kind: "secret",
      length: trimmed.length,
      masked: bulletGroups,
    };
  }

  const normalized = compact.toUpperCase();
  const alphabetMatches =
    normalized.length === expectedLength
      ? STANDARD_CODE_PATTERN.test(normalized)
      : [...normalized].every((character) => PAIRING_CODE_ALPHABET.includes(character));

  return {
    kind: "code",
    length: normalized.length,
    complete: normalized.length === expectedLength,
    validAlphabet: alphabetMatches,
    groups: buildCodeGroups(normalized, expectedLength),
  };
}

/** Returns only the host portion for display, never exposing paths, queries, fragments, or tokens. */
export function extractSafeHostLabel(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const unwrapped = readPairingAppLink(trimmed);
  if (unwrapped !== null) {
    try {
      const appTarget = new URL(unwrapped);
      if (!["http:", "https:", "ws:", "wss:"].includes(appTarget.protocol)) {
        return null;
      }
      return extractSafeHostLabel(unwrapped);
    } catch {
      return null;
    }
  }
  if (/^t3code(?:-[a-z]+)?:\/\//iu.test(trimmed)) {
    return null;
  }

  const candidate = trimmed;
  try {
    const withProtocol =
      /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//u.test(candidate) || candidate.startsWith("//")
        ? candidate
        : `https://${candidate}`;
    const url = new URL(withProtocol);
    if (url.searchParams.has("host")) {
      const hosted = url.searchParams.get("host")?.trim() ?? "";
      if (hosted) {
        return extractSafeHostLabel(hosted);
      }
    }
    return url.host || null;
  } catch {
    const stripped = candidate.split(/[/?#@]/u)[0]?.trim() ?? "";
    return stripped || null;
  }
}

export function buildPairingPermissionRows(
  phase: "draft" | "reviewing" | "reviewed",
  review: PairingReviewInfo | null,
): ReadonlyArray<PairingPermissionRow> {
  if (phase !== "reviewed") {
    return [
      { id: "projects", grant: "pending" },
      { id: "commands", grant: "pending" },
      { id: "manageAccess", grant: "pending" },
      { id: "otherMachines", grant: "off" },
    ];
  }
  if (review === null) {
    return [
      { id: "projects", grant: "unknown" },
      { id: "commands", grant: "unknown" },
      { id: "manageAccess", grant: "unknown" },
      { id: "otherMachines", grant: "off" },
    ];
  }
  return [
    { id: "projects", grant: review.projects ? "allowed" : "off" },
    { id: "commands", grant: review.commands ? "allowed" : "off" },
    { id: "manageAccess", grant: review.manageAccess ? "allowed" : "off" },
    { id: "otherMachines", grant: "off" },
  ];
}

export function formatReviewExpiry(
  expiresAt: string,
  timestampFormat: TimestampFormat,
  nowMs: number = Date.now(),
): { readonly label: string; readonly expired: boolean } | null {
  const trimmed = expiresAt.trim();
  if (!trimmed) return null;

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return { label: trimmed, expired: false };
  }
  return {
    label: formatAccessTimestamp(trimmed, timestampFormat),
    expired: parsed.getTime() <= nowMs,
  };
}

export function redactPairingSecret(message: string, secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed || !message) return message;
  const compact = trimmed.replaceAll(/[\s-]+/gu, "");
  let next = message.replaceAll(trimmed, "[redacted]");
  if (compact.length >= 6 && compact !== trimmed) {
    next = next.replaceAll(compact, "[redacted]");
  }
  return next;
}

export function hasPairingCodeProblem(
  input: ParsedPairingFields,
  resolve: MessageResolver = mSource,
): { readonly host?: string; readonly pairingCode?: string } {
  if (extractPairingLinkFields(input.host) !== null) return {};
  return {
    ...(input.host.trim().length === 0
      ? { host: resolve(msg("Enter the host address or paste a pairing link.")) }
      : {}),
    ...(input.pairingCode.trim().length === 0
      ? { pairingCode: resolve(msg("Enter the pairing code from the host.")) }
      : {}),
  };
}

export function isQrScannerRuntimeSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  const hasCamera = typeof navigator.mediaDevices?.getUserMedia === "function";
  const hasDetector = "BarcodeDetector" in window;
  return hasCamera && hasDetector;
}
