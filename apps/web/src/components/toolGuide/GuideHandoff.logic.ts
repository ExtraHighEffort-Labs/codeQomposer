import type { GuideActivity, GuideArtifact, GuideDraft, GuideRecipient } from "./guide";

const DEFAULT_EXCERPT_MAX_CHARS = 320;

export interface GuideHandoffPartition {
  readonly drafts: readonly GuideDraft[];
  readonly sent: readonly GuideDraft[];
}

export interface GuideArtifactGroup {
  readonly group: string;
  readonly title: string;
  readonly latest: GuideArtifact;
  readonly versions: readonly GuideArtifact[];
}

export interface GuideHandoffPackage {
  readonly selectedArtifact: GuideArtifact | null;
  readonly artifactMissing: boolean;
  readonly includeArtifactEffective: boolean;
  readonly selectedActivity: GuideActivity | null;
  readonly activityMissing: boolean;
  readonly includeExcerptEffective: boolean;
  readonly attachmentCount: number;
}

export type GuideSendBlocker =
  | "busy"
  | "unavailable"
  | "no_recipient"
  | "empty_instruction"
  | "missing_artifact";

const TEXT_FIELDS = [
  "title",
  "summary",
  "body",
  "text",
  "content",
  "message",
  "detail",
  "description",
  "output",
] as const;

function parseTimestamp(iso: string): number {
  const value = Date.parse(iso);
  return Number.isNaN(value) ? -Infinity : value;
}

function compareNewestFirst(a: GuideDraft, b: GuideDraft): number {
  return parseTimestamp(b.at) - parseTimestamp(a.at);
}

export function partitionDrafts(drafts: readonly GuideDraft[]): GuideHandoffPartition {
  const unsent: GuideDraft[] = [];
  const sent: GuideDraft[] = [];
  for (const item of drafts) {
    if (item.sentThreadId !== null) sent.push(item);
    else unsent.push(item);
  }
  unsent.sort(compareNewestFirst);
  sent.sort(compareNewestFirst);
  return { drafts: unsent, sent };
}

export function groupArtifacts(artifacts: readonly GuideArtifact[]): readonly GuideArtifactGroup[] {
  const byGroup = new Map<string, GuideArtifact[]>();
  for (const item of artifacts) {
    const existing = byGroup.get(item.group);
    if (existing) existing.push(item);
    else byGroup.set(item.group, [item]);
  }
  const groups: GuideArtifactGroup[] = [];
  for (const [group, items] of byGroup) {
    const versions = [...items].toSorted((a, b) => b.version - a.version);
    const latest = versions[0];
    if (!latest) continue;
    groups.push({
      group,
      title: latest.title,
      latest,
      versions,
    });
  }
  return groups;
}

function normalizeText(value: string): string {
  return value
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function readJsonProse(raw: string): string | null {
  const first = raw[0];
  if (first !== "{" && first !== "[") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of TEXT_FIELDS) {
    const value = record[key];
    if (typeof value === "string") {
      const cleaned = normalizeText(value);
      if (cleaned.length > 0 && !parts.includes(cleaned)) parts.push(cleaned);
    }
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

function truncateCodePoints(value: string, maxLength: number): string {
  if (maxLength <= 0) return "";
  const points = Array.from(value);
  if (points.length <= maxLength) return value;
  const budget = Math.max(1, maxLength - 1);
  const slice = points.slice(0, budget).join("");
  const minBreak = Math.floor(budget * 0.75);
  const lastSpace = Math.max(slice.lastIndexOf(" "), slice.lastIndexOf("\n"));
  const clipped = lastSpace >= minBreak ? slice.slice(0, lastSpace) : slice;
  return `${clipped.trimEnd()}…`;
}

export function extractExcerpt(raw: string, maxLength = DEFAULT_EXCERPT_MAX_CHARS): string {
  const trimmed = normalizeText(raw);
  if (trimmed.length === 0) return "";
  const prose = readJsonProse(trimmed) ?? trimmed;
  return truncateCodePoints(prose, maxLength);
}

export function listExcerptActivities(
  activities: readonly GuideActivity[],
): readonly GuideActivity[] {
  return activities.filter(
    (item) => item.kind === "tool" && item.result !== null && item.result.trim().length > 0,
  );
}

export function applyExcerptActivitySelection(
  draft: GuideDraft,
  next: GuideActivity | null,
  previous: GuideActivity | null,
): GuideDraft {
  if (next === null) {
    return { ...draft, activityId: null };
  }
  const previousDefault = previous?.result ? extractExcerpt(previous.result) : "";
  const nextDefault = next.result ? extractExcerpt(next.result) : "";
  const canReplace = draft.excerpt.trim().length === 0 || draft.excerpt === previousDefault;
  return {
    ...draft,
    activityId: next.id,
    excerpt: canReplace ? nextDefault : draft.excerpt,
  };
}

export function resolveHandoffPackage(
  draft: GuideDraft,
  artifacts: readonly GuideArtifact[],
  activities: readonly GuideActivity[],
): GuideHandoffPackage {
  const selectedArtifact =
    draft.artifactId !== null
      ? (artifacts.find((item) => item.id === draft.artifactId) ?? null)
      : null;
  const selectedActivity =
    draft.activityId !== null
      ? (activities.find((item) => item.id === draft.activityId) ?? null)
      : null;
  const includeArtifactEffective = draft.includeArtifact && selectedArtifact !== null;
  const includeExcerptEffective = draft.includeExcerpt && draft.excerpt.trim().length > 0;
  return {
    selectedArtifact,
    artifactMissing: draft.artifactId !== null && selectedArtifact === null,
    includeArtifactEffective,
    selectedActivity,
    activityMissing: draft.activityId !== null && selectedActivity === null,
    includeExcerptEffective,
    attachmentCount: (includeArtifactEffective ? 1 : 0) + (includeExcerptEffective ? 1 : 0),
  };
}

export function formatRecipientOptionLabel(recipient: GuideRecipient): string {
  const name = recipient.name.trim();
  const model = recipient.model.model.trim();
  if (!model || name.toLowerCase().includes(model.toLowerCase())) return name || model;
  return name ? `${name} · ${model}` : model;
}

export function formatDraftClock(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms));
}

export function resolveSendBlocker(input: {
  readonly busy: boolean;
  readonly canSend: boolean;
  readonly hasRecipient: boolean;
  readonly missingCheckedArtifact?: boolean;
  readonly instruction: string;
}): GuideSendBlocker | null {
  if (input.busy) return "busy";
  if (!input.canSend) return "unavailable";
  if (!input.hasRecipient) return "no_recipient";
  if (input.missingCheckedArtifact) return "missing_artifact";
  if (input.instruction.trim().length === 0) return "empty_instruction";
  return null;
}
