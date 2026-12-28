import type { RepositoryIdentity } from "@t3tools/contracts";

const SCP_SSH_REMOTE_PATTERN = /^[^-@/\\:\s][^/\\:\s]*@[^@:/]+:/;
// Git reads `host:path` as SSH too, leaving the user to ssh config. A single letter is a Windows
// drive and `::` names a remote helper.
const USERLESS_SCP_SSH_REMOTE_PATTERN =
  /^([^@:/\\\s-][^@:/\\\s]+):(?!:)\/?(?:[^/\s]| )+(?:\/+(?:[^/\s]| )+)*\/*$/u;

/** Null unless the remote is `host:path`, with no user. */
export function userlessScpRemoteHost(remoteUrl: string): string | null {
  return USERLESS_SCP_SSH_REMOTE_PATTERN.exec(remoteUrl.trim())?.[1] ?? null;
}

export function isSshRemoteUrl(remoteUrl: string): boolean {
  const trimmed = remoteUrl.trim();
  return (
    SCP_SSH_REMOTE_PATTERN.test(trimmed) ||
    trimmed.toLowerCase().startsWith("ssh://") ||
    userlessScpRemoteHost(trimmed) !== null
  );
}

export function isCodeQomposerUpstream(repositoryKey: string): boolean {
  return repositoryKey.toLowerCase() === "github.com/pingdotgg/t3code";
}

/** The fork owns inbox rows and bare PR numbers even when Git picked upstream as primary. */
export function codeQomposerFork(
  identity: Partial<Pick<RepositoryIdentity, "canonicalKey" | "origin">> | null | undefined,
) {
  const origin = identity?.origin;
  if (!origin || !isCodeQomposerUpstream(identity?.canonicalKey ?? "")) return undefined;
  const canonicalKey = origin.canonicalKey.toLowerCase();
  if (!canonicalKey.startsWith("github.com/") || isCodeQomposerUpstream(canonicalKey)) {
    return undefined;
  }
  const path = canonicalKey.slice("github.com/".length);
  if (!/^[^/]+\/[^/]+$/u.test(path)) return undefined;
  return {
    canonicalKey,
    repository: origin.displayName?.toLowerCase() === path ? origin.displayName : path,
  };
}
