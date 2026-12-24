import type { ThreadId, ThreadWork, ThreadWorkReference } from "@t3tools/contracts";

export type ArtifactDecision = NonNullable<ThreadWork["decision"]>;

interface WorkRow {
  readonly sourceThreadId: ThreadId;
  readonly item: { readonly type: string; readonly work?: ThreadWork | undefined };
}

/** The exact version an agent reads back with read_artifact. The key order never changes. */
export function threadWorkReferenceText(reference: ThreadWorkReference): string {
  return JSON.stringify({
    threadId: reference.threadId,
    artifactId: reference.artifactId,
    version: reference.version,
  });
}

function longestRun(text: string, pattern: RegExp): number {
  return Math.max(0, ...Array.from(text.matchAll(pattern), (match) => match[0].length));
}

/** Inline Markdown code that keeps any backticks inside the text. */
export function inlineCode(text: string): string {
  const fence = "`".repeat(longestRun(text, /`+/gu) + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** A Markdown code block whose fence outlasts any fence inside the text. */
export function fencedCode(text: string, language = ""): string {
  const fence = "`".repeat(Math.max(3, longestRun(text, /`{3,}/gu) + 1));
  return `${fence}${language}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}`;
}

function artifactWork(row: WorkRow, threadId: ThreadId, artifactId: string) {
  const work = row.item.type === "system_notice" ? row.item.work : undefined;
  return work?.kind === "artifact" &&
    work.artifactId === artifactId &&
    row.sourceThreadId === threadId
    ? work
    : undefined;
}

/** The newest version of an artifact among the thread's loaded items, or 0 without one. */
export function newestArtifactVersion(
  rows: ReadonlyArray<WorkRow>,
  threadId: ThreadId,
  artifactId: string,
): number {
  let newest = 0;
  for (const row of rows) {
    const work = artifactWork(row, threadId, artifactId);
    if (work !== undefined && work.version > newest) newest = work.version;
  }
  return newest;
}

/** The title an artifact version was published under, when the thread holds that version. */
export function artifactVersionTitle(
  rows: ReadonlyArray<WorkRow>,
  reference: ThreadWorkReference,
): string | null {
  for (const row of rows) {
    const work = artifactWork(row, reference.threadId, reference.artifactId);
    if (work?.version === reference.version) return work.title;
  }
  return null;
}

/** A sent decision shows until the thread's own record moves off the one it replaced. */
export function shownArtifactDecision(
  persisted: ArtifactDecision | undefined,
  sent: {
    readonly decision: ArtifactDecision;
    readonly replaced: ArtifactDecision | undefined;
  } | null,
): ArtifactDecision | undefined {
  return sent !== null && persisted === sent.replaced ? sent.decision : persisted;
}

/**
 * Text that starts feedback on its own line below whatever the person already typed, or null
 * when the draft already cites this exact version.
 */
export function composerFeedbackText(
  draft: string,
  reference: string,
  lead: string,
): string | null {
  if (draft.includes(reference)) return null;
  if (draft.trim().length === 0) return `${lead}\n`;
  const trailingBreaks = /\n*$/u.exec(draft)?.[0].length ?? 0;
  return `${"\n".repeat(Math.max(0, 2 - trailingBreaks))}${lead}\n`;
}
