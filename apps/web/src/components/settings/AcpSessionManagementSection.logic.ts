import type { AcpRegistrySession, ServerProvider } from "@t3tools/contracts";

export const MASKED_HEADERS_EXAMPLE = '{"Authorization": "Bearer ••••••"}';
const MAX_HEADERS = 32;

/** Whether a provider's page has a Sessions tab: every ACP agent, and any driver that lists its own. */
export const managesAcpSessions = (provider: ServerProvider | undefined) =>
  provider !== undefined &&
  (provider.driver === "acpRegistry" || provider.nativeSessions?.canList === true);

export type HeaderProblem = "json" | "shape" | "count" | "name" | "value";

/**
 * Checks typed header JSON against the shape the server accepts. Values are returned only to be
 * sent once; callers never keep them in state or show them again.
 */
export function readHeaders(
  text: string,
):
  | { readonly ok: true; readonly headers: Record<string, string> | undefined }
  | { readonly ok: false; readonly problem: HeaderProblem } {
  if (text.trim().length === 0) return { ok: true, headers: undefined };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, problem: "json" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, problem: "shape" };
  }
  const entries = Object.entries(parsed);
  if (entries.length > MAX_HEADERS) return { ok: false, problem: "count" };
  if (entries.some(([name]) => name.trim().length === 0 || name.length > 128)) {
    return { ok: false, problem: "name" };
  }
  if (entries.some(([, value]) => typeof value !== "string" || value.length > 8192)) {
    return { ok: false, problem: "value" };
  }
  return { ok: true, headers: Object.fromEntries(entries) as Record<string, string> };
}

export type BaseUrlProblem = "empty" | "address" | "protocol";

export function baseUrlProblem(text: string): BaseUrlProblem | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "empty";
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:" ? null : "protocol";
  } catch {
    return "address";
  }
}

function normalizePath(path: string) {
  const text = path.replaceAll("\\", "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(text) ? text.toLowerCase() : text;
}

/** Whether a session started in the project's folder or below it. */
export function insideProject(cwd: string, workspaceRoot: string) {
  const path = normalizePath(cwd);
  const root = normalizePath(workspaceRoot);
  return root !== "" && (path === root || path.startsWith(`${root}/`));
}

export interface SessionGroups {
  /** Conversations already in this app whose history is copied. */
  readonly inApp: ReadonlyArray<AcpRegistrySession>;
  readonly available: ReadonlyArray<AcpRegistrySession>;
  /** Sessions that would land in the wrong project if imported here. */
  readonly elsewhere: ReadonlyArray<AcpRegistrySession>;
}

export function groupSessions(
  sessions: ReadonlyArray<AcpRegistrySession>,
  workspaceRoot: string | null,
): SessionGroups {
  const inApp: AcpRegistrySession[] = [];
  const available: AcpRegistrySession[] = [];
  const elsewhere: AcpRegistrySession[] = [];
  for (const session of sessions) {
    if (session.importedThreadId !== null && session.nativeHistoryPending !== true) {
      inApp.push(session);
    } else if (
      session.importedThreadId === null &&
      workspaceRoot !== null &&
      session.cwd.length > 0 &&
      !insideProject(session.cwd, workspaceRoot)
    ) {
      elsewhere.push(session);
    } else {
      available.push(session);
    }
  }
  return { inApp, available, elsewhere };
}
