import {
  type ChatAttachment,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type PreviewVersion,
  type ScopedThreadRef,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import {
  compactDynamicToolOutput,
  htmlRenderFromToolItem,
  MAX_TOOL_OUTPUT_IMAGES,
  toolOutputImages,
} from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-react";

import type { GuideArtifact } from "./guide";

const TOOL_IMAGE_ID_PREFIX = "tool-image:";
const MAX_ID_PART_LENGTH = 256;
const GENERIC_BINARY_MIME = "application/octet-stream";
const VERSION_SUFFIX_PATTERN = /(?:\s*\(v\d+\)|[\s._-]+v\d+)$/i;
const SIMPLE_MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const PREVIEW_DATA_URL_PATTERN = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/i;
const MARKDOWN_HEADING_PATTERN = /^#{1,6}\s+(.+?)\s*#*$/m;
const UNSAFE_CONTROL_PATTERN = /[\u0000-\u001F\u007F]/;

const textEncoder = new TextEncoder();

interface ArtifactCandidate {
  readonly artifact: GuideArtifact;
  readonly hasExplicitVersion: boolean;
}

export interface CollectGuideArtifactsInput {
  readonly ref: ScopedThreadRef;
  readonly thread: OrchestrationV2ThreadProjection | null;
  readonly agent: string;
  readonly previewVersions: readonly PreviewVersion[];
}

export interface ToolImageArtifactRef {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly index: number;
}

function normalizeMime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const mediaType = raw.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!mediaType || mediaType.length > 100 || !SIMPLE_MIME_PATTERN.test(mediaType)) return null;
  return mediaType;
}

function defaultMimeForKind(kind: GuideArtifact["kind"]): string {
  switch (kind) {
    case "preview":
      return "text/html";
    case "image":
      return "image/png";
    case "note":
      return "text/markdown";
  }
}

export function resolveArtifactBlobMime(
  responseContentType: string | null | undefined,
  itemMime: string | null | undefined,
  kind: GuideArtifact["kind"],
): string {
  const responseMime = normalizeMime(responseContentType);
  const declaredMime = normalizeMime(itemMime);
  if (
    declaredMime &&
    declaredMime !== GENERIC_BINARY_MIME &&
    (!responseMime ||
      responseMime === GENERIC_BINARY_MIME ||
      (responseMime === "text/plain" && declaredMime === "text/markdown"))
  ) {
    return declaredMime;
  }
  if (responseMime && responseMime !== GENERIC_BINARY_MIME) return responseMime;
  if (declaredMime && declaredMime !== GENERIC_BINARY_MIME) return declaredMime;
  return defaultMimeForKind(kind);
}

export function safeAttachmentMimeParam(mime: string | null | undefined): string | undefined {
  return normalizeMime(mime) ?? undefined;
}

export function decodePreviewDataUrl(src: string): Blob {
  const match = PREVIEW_DATA_URL_PATTERN.exec(src);
  if (!match) {
    throw new Error("This saved preview image could not be decoded.");
  }
  const mime = match[1]!.toLowerCase();
  const payload = match[2]!;
  if (payload.length % 4 !== 0) {
    throw new Error("This saved preview image could not be decoded.");
  }
  let binary: string;
  try {
    binary = atob(payload);
  } catch (cause) {
    throw new Error("This saved preview image could not be decoded.", { cause });
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export function formatToolImageArtifactId(ref: ToolImageArtifactRef): string {
  return `${TOOL_IMAGE_ID_PREFIX}${encodeURIComponent(ref.threadId)}:${encodeURIComponent(ref.itemId)}:${ref.index}`;
}

export function parseToolImageArtifactId(id: string): ToolImageArtifactRef | null {
  if (!id.startsWith(TOOL_IMAGE_ID_PREFIX)) return null;
  const parts = id.slice(TOOL_IMAGE_ID_PREFIX.length).split(":");
  if (parts.length !== 3) return null;
  const [encodedThreadId, encodedItemId, rawIndex] = parts;
  if (!encodedThreadId || !encodedItemId || !rawIndex || !/^\d+$/.test(rawIndex)) return null;
  const index = Number.parseInt(rawIndex, 10);
  if (!Number.isSafeInteger(index) || index < 0 || index >= MAX_TOOL_OUTPUT_IMAGES) return null;
  let threadId: string;
  let itemId: string;
  try {
    threadId = decodeURIComponent(encodedThreadId);
    itemId = decodeURIComponent(encodedItemId);
  } catch {
    return null;
  }
  if (
    !threadId.trim() ||
    !itemId.trim() ||
    threadId.length > MAX_ID_PART_LENGTH ||
    itemId.length > MAX_ID_PART_LENGTH ||
    UNSAFE_CONTROL_PATTERN.test(threadId) ||
    UNSAFE_CONTROL_PATTERN.test(itemId)
  ) {
    return null;
  }
  return {
    threadId: ThreadId.make(threadId),
    itemId: TurnItemId.make(itemId),
    index,
  };
}

export function validateSameOriginAssetUrl(
  httpBaseUrl: string,
  relativeUrl: string,
): string | null {
  if (!relativeUrl.startsWith("/api/assets/") || relativeUrl.startsWith("//")) return null;
  try {
    const base = new URL(httpBaseUrl);
    const resolved = new URL(relativeUrl, base);
    if (
      (resolved.protocol !== "http:" && resolved.protocol !== "https:") ||
      resolved.origin !== base.origin ||
      !resolved.pathname.startsWith("/api/assets/")
    ) {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function normalizeTitle(raw: string | null | undefined, fallback: string): string {
  const cleaned = (raw ?? "").replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function normalizeGroupKey(kind: GuideArtifact["kind"], title: string): string {
  const stripped = title
    .replace(VERSION_SUFFIX_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return `${kind}:${stripped || title.trim().toLowerCase() || kind}`;
}

function epochMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function utf8Bytes(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function itemTimestamp(item: OrchestrationV2TurnItem): string {
  return DateTime.formatIso(item.completedAt ?? item.startedAt ?? item.updatedAt);
}

function planTitle(markdown: string, explicitTitle: string | null): string {
  const fallback = mSource(msg("Plan"));
  if (explicitTitle && explicitTitle.trim().length > 0)
    return normalizeTitle(explicitTitle, fallback);
  const match = MARKDOWN_HEADING_PATTERN.exec(markdown);
  if (match?.[1]) return normalizeTitle(match[1], fallback);
  return fallback;
}

function previewVersionTitle(version: PreviewVersion): string {
  if (version.route !== "/") return version.route;
  return version.root
    ? mSource(msg`${{ root: version.root }} preview`)
    : mSource(msg("Site preview"));
}

function toolImageBaseTitle(
  item: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>,
): string {
  const fallback = mSource(msg("Image"));
  if (item.title && item.title.trim().length > 0) return normalizeTitle(item.title, fallback);
  const rawName = item.toolName?.trim() ?? "";
  if (!rawName) return fallback;
  const withoutMcp = rawName.replace(/^mcp__[^_]+__/i, "").replace(/^[^.]+\./, "");
  const readable = withoutMcp.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!readable) return fallback;
  return readable.charAt(0).toUpperCase() + readable.slice(1);
}

function mimeFromExtension(name: string): string | null {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return null;
}

function classifyAssistantAttachment(
  attachment: ChatAttachment,
): { readonly kind: GuideArtifact["kind"]; readonly mime: string } | null {
  const lowerName = attachment.name.trim().toLowerCase();
  if (lowerName.endsWith(".log")) return null;
  const declared = normalizeMime(attachment.mimeType);
  const effective =
    declared && declared !== GENERIC_BINARY_MIME
      ? declared
      : (mimeFromExtension(attachment.name) ?? declared);
  if (!effective) return null;
  if (attachment.type === "image" || effective.startsWith("image/")) {
    return { kind: "image", mime: effective };
  }
  if (effective === "text/html") return { kind: "preview", mime: effective };
  if (effective === "text/markdown" || effective === "text/x-markdown") {
    return { kind: "note", mime: "text/markdown" };
  }
  if (effective === "text/plain" || effective === "application/pdf")
    return { kind: "note", mime: effective };
  return null;
}

function workArtifactMimeAndKind(format: "markdown" | "html" | "text" | "code"): {
  readonly kind: GuideArtifact["kind"];
  readonly mime: string;
} {
  if (format === "html") return { kind: "preview", mime: "text/html" };
  if (format === "markdown") return { kind: "note", mime: "text/markdown" };
  return { kind: "note", mime: "text/plain" };
}

function addCandidate(byId: Map<string, ArtifactCandidate>, candidate: ArtifactCandidate): void {
  const existing = byId.get(candidate.artifact.id);
  if (!existing || epochMs(candidate.artifact.at) > epochMs(existing.artifact.at)) {
    byId.set(candidate.artifact.id, candidate);
  }
}

function collectFromVisibleRow(
  row: OrchestrationV2ProjectedTurnItem,
  rolledBackRunIds: ReadonlySet<string>,
  agent: string,
  byId: Map<string, ArtifactCandidate>,
  seenPlanIds: Set<string>,
): void {
  if (row.visibility === "synthetic") return;
  const { item } = row;
  if (item.status !== "completed") return;
  if (item.runId !== null && rolledBackRunIds.has(item.runId)) return;
  const at = itemTimestamp(item);

  if (item.type === "dynamic_tool") {
    const htmlRender = htmlRenderFromToolItem(item);
    if (htmlRender !== undefined) {
      const title = normalizeTitle(htmlRender.title, mSource(msg("HTML preview")));
      addCandidate(byId, {
        hasExplicitVersion: false,
        artifact: {
          id: `html:${htmlRender.attachmentId}`,
          group: normalizeGroupKey("preview", title),
          version: 1,
          title,
          kind: "preview",
          mime: "text/html",
          at,
          author: agent,
          runId: item.runId,
          attachmentId: htmlRender.attachmentId,
          previewId: null,
          text: null,
          bytes: null,
        },
      });
      return;
    }
    if (item.viewedImagePath !== undefined) return;
    if (resolveT3McpToolId(item.toolName) === "html_preview") return;
    if (compactDynamicToolOutput(item.output)?.isError === true) return;
    const images = toolOutputImages(item.output);
    if (images.length === 0) return;
    const baseTitle = toolImageBaseTitle(item);
    for (let index = 0; index < images.length; index += 1) {
      const image = images[index]!;
      const title = images.length === 1 ? baseTitle : `${baseTitle} (${index + 1})`;
      addCandidate(byId, {
        hasExplicitVersion: false,
        artifact: {
          id: formatToolImageArtifactId({
            threadId: row.sourceThreadId,
            itemId: row.sourceItemId,
            index,
          }),
          group: normalizeGroupKey("image", title),
          version: 1,
          title,
          kind: "image",
          mime: image.mimeType,
          at,
          author: agent,
          runId: item.runId,
          attachmentId: null,
          previewId: null,
          text: null,
          bytes: null,
        },
      });
    }
    return;
  }

  if (item.type === "assistant_message") {
    if (item.streaming || !item.attachments?.length) return;
    for (const attachment of item.attachments) {
      const classified = classifyAssistantAttachment(attachment);
      if (classified === null) continue;
      const fallback =
        classified.kind === "image"
          ? mSource(msg("Image"))
          : classified.kind === "preview"
            ? mSource(msg("HTML preview"))
            : mSource(msg("Document"));
      const title = normalizeTitle(attachment.name, fallback);
      addCandidate(byId, {
        hasExplicitVersion: false,
        artifact: {
          id: `attachment:${attachment.id}`,
          group: normalizeGroupKey(classified.kind, title),
          version: 1,
          title,
          kind: classified.kind,
          mime: classified.mime,
          at,
          author: agent,
          runId: item.runId,
          attachmentId: attachment.id,
          previewId: null,
          text: null,
          bytes: attachment.sizeBytes,
        },
      });
    }
    return;
  }

  if (item.type === "system_notice") {
    const { work } = item;
    if (!work) return;
    if (work.kind !== "artifact" && work.kind !== "plan") return;
    if (work.body.trim().length === 0) return;
    const { kind, mime } = workArtifactMimeAndKind(work.format);
    addCandidate(byId, {
      hasExplicitVersion: true,
      artifact: {
        id: `work:${row.sourceThreadId}:${work.artifactId}:v${work.version}`,
        group: `work:${row.sourceThreadId}:${work.artifactId}`,
        version: work.version,
        title: normalizeTitle(
          work.title,
          work.kind === "plan" ? mSource(msg("Plan")) : mSource(msg("Artifact")),
        ),
        kind,
        mime,
        at,
        author: agent,
        runId: item.runId,
        attachmentId: null,
        previewId: null,
        text: work.body,
        bytes: utf8Bytes(work.body),
      },
    });
    return;
  }

  if (item.type === "proposed_plan") {
    if (item.streaming) return;
    seenPlanIds.add(item.planId);
    if (item.work !== undefined) {
      const body = item.work.body.trim().length > 0 ? item.work.body : item.markdown;
      if (body.trim().length === 0) return;
      const { kind, mime } = workArtifactMimeAndKind(item.work.format);
      addCandidate(byId, {
        hasExplicitVersion: true,
        artifact: {
          id: `work:${row.sourceThreadId}:${item.work.artifactId}:v${item.work.version}`,
          group: `work:${row.sourceThreadId}:${item.work.artifactId}`,
          version: item.work.version,
          title: normalizeTitle(item.work.title, mSource(msg("Plan"))),
          kind,
          mime,
          at,
          author: agent,
          runId: item.runId,
          attachmentId: null,
          previewId: null,
          text: body,
          bytes: utf8Bytes(body),
        },
      });
      return;
    }
    if (item.markdown.trim().length === 0) return;
    const title = planTitle(item.markdown, item.title);
    addCandidate(byId, {
      hasExplicitVersion: false,
      artifact: {
        id: `plan:${item.planId}`,
        group: normalizeGroupKey("note", title),
        version: 1,
        title,
        kind: "note",
        mime: "text/markdown",
        at,
        author: agent,
        runId: item.runId,
        attachmentId: null,
        previewId: null,
        text: item.markdown,
        bytes: utf8Bytes(item.markdown),
      },
    });
  }
}

function planFallbackTimestamp(
  plan: OrchestrationV2PlanArtifact,
  thread: OrchestrationV2ThreadProjection,
): string {
  if (plan.runId !== null) {
    const run = thread.runs.find((candidate) => candidate.id === plan.runId);
    if (run) return DateTime.formatIso(run.completedAt ?? run.startedAt ?? run.requestedAt);
  }
  return DateTime.formatIso(thread.updatedAt);
}

export function collectGuideArtifacts(input: CollectGuideArtifactsInput): readonly GuideArtifact[] {
  const { ref, thread, agent, previewVersions } = input;
  const matchingThread = thread !== null && thread.thread.id === ref.threadId ? thread : null;
  const rolledBackRunIds = new Set<string>();
  if (matchingThread !== null) {
    for (const run of matchingThread.runs) {
      if (run.status === "rolled_back") rolledBackRunIds.add(run.id);
    }
  }

  const byId = new Map<string, ArtifactCandidate>();
  const seenPlanIds = new Set<string>();

  if (matchingThread !== null) {
    for (const row of matchingThread.visibleTurnItems) {
      collectFromVisibleRow(row, rolledBackRunIds, agent, byId, seenPlanIds);
    }
    for (const plan of matchingThread.plans) {
      if (plan.kind !== "proposed_plan" || plan.status !== "completed") continue;
      if (plan.detailInTurnItem === true) continue;
      if (seenPlanIds.has(plan.id)) continue;
      if (plan.runId !== null && rolledBackRunIds.has(plan.runId)) continue;
      if (plan.markdown.trim().length === 0) continue;
      const title = planTitle(plan.markdown, null);
      addCandidate(byId, {
        hasExplicitVersion: false,
        artifact: {
          id: `plan:${plan.id}`,
          group: normalizeGroupKey("note", title),
          version: 1,
          title,
          kind: "note",
          mime: "text/markdown",
          at: planFallbackTimestamp(plan, matchingThread),
          author: agent,
          runId: plan.runId,
          attachmentId: null,
          previewId: null,
          text: plan.markdown,
          bytes: utf8Bytes(plan.markdown),
        },
      });
    }
  }

  for (const preview of previewVersions) {
    if (preview.threadId !== ref.threadId) continue;
    if (rolledBackRunIds.has(preview.runId)) continue;
    addCandidate(byId, {
      hasExplicitVersion: true,
      artifact: {
        id: `preview:${preview.id}`,
        group: `preview-site:${preview.siteKey}:${preview.route}`,
        version: preview.version,
        title: previewVersionTitle(preview),
        kind: "preview",
        mime: "image/png",
        at: preview.createdAt,
        author: agent,
        runId: preview.runId,
        attachmentId: null,
        previewId: preview.id,
        text: null,
        bytes: null,
      },
    });
  }

  const unversionedGroups = new Map<string, ArtifactCandidate[]>();
  const resolved: GuideArtifact[] = [];
  for (const candidate of byId.values()) {
    if (candidate.hasExplicitVersion) {
      resolved.push(candidate.artifact);
      continue;
    }
    const existing = unversionedGroups.get(candidate.artifact.group);
    if (existing) existing.push(candidate);
    else unversionedGroups.set(candidate.artifact.group, [candidate]);
  }

  for (const groupItems of unversionedGroups.values()) {
    groupItems.sort((left, right) => {
      const diff = epochMs(left.artifact.at) - epochMs(right.artifact.at);
      return diff !== 0 ? diff : left.artifact.id.localeCompare(right.artifact.id);
    });
    for (let index = 0; index < groupItems.length; index += 1) {
      resolved.push({ ...groupItems[index]!.artifact, version: index + 1 });
    }
  }

  resolved.sort((left, right) => {
    const timeDiff = epochMs(right.at) - epochMs(left.at);
    if (timeDiff !== 0) return timeDiff;
    if (left.group === right.group && left.version !== right.version) {
      return right.version - left.version;
    }
    return left.id.localeCompare(right.id);
  });

  return resolved;
}
