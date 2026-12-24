import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type AttachmentCreateUploadUrlInput,
  type ChatAttachment,
  ChatAttachmentId,
  CommandId,
  type EnvironmentId,
  getProviderAttachmentLimitError,
  isManagedDriverAllowed,
  isProviderAvailable,
  isProviderSendTurnSupportedImageMimeType,
  type ManagedPolicySummary,
  MessageId,
  type ModelSelection,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type ProjectId,
  type ProviderInstanceId,
  type ScopedThreadRef,
  type ServerConfig,
  type ServerProvider,
  type ServerProviderModel,
  type ServerSettings,
  ThreadId,
  type UploadChatImageAttachment,
} from "@t3tools/contracts";
import type { PersistedAttachmentVerification } from "@t3tools/client-runtime/state/attachments";
import {
  clampFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
} from "@t3tools/client-runtime/state/attachments";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";

import { mSource, msg } from "gt-react";

import {
  isProviderInstancePickerReady,
  type ProviderInstanceEntry,
  providerInstanceEntriesFor,
} from "../../providerInstances";
import { getAntigravitySendBlockReason } from "../ChatView.logic";
import type { GuideArtifact, GuideDraft, GuideRecipient } from "./guide";

export const GUIDE_HANDOFF_RUNTIME_MODE = "approval-required" as const;
export const GUIDE_HANDOFF_INTERACTION_MODE = "default" as const;
const MAX_IMAGE_DATA_URL_CHARS = 14_000_000;
const MAX_ATTACHMENT_NAME_CHARS = 255;
const MAX_ATTACHMENT_MIME_CHARS = 100;

const MIME_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  "application/json": [".json"],
  "application/pdf": [".pdf"],
  "image/gif": [".gif"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/svg+xml": [".svg"],
  "image/webp": [".webp"],
  "image/x-adobe-dng": [".dng"],
  "text/css": [".css"],
  "text/csv": [".csv"],
  "text/html": [".html", ".htm"],
  "text/javascript": [".js"],
  "text/markdown": [".md", ".markdown"],
  "text/plain": [".txt"],
  "text/xml": [".xml"],
};

export interface GuideSendIds {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly commandId: CommandId;
}

export interface GuideSendGuardContext {
  readonly ref: ScopedThreadRef;
  readonly shell: EnvironmentThreadShell;
  readonly liveShell: EnvironmentThreadShell | null;
  readonly project: EnvironmentProject | null;
  readonly serverConfig: ServerConfig | null;
  readonly providers: readonly ServerProvider[];
  readonly hasReadScope: boolean;
  readonly hasOperateScope: boolean;
  readonly isConnected: boolean;
}

export type GuideArtifactUploadPlan =
  | {
      readonly mode: "inline-image";
      readonly type: "image";
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
    }
  | {
      readonly mode: "upload";
      readonly type: "image" | "file";
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
      readonly uploadInput: AttachmentCreateUploadUrlInput;
    };

export interface GuideSendState {
  readonly inFlight: Map<
    string,
    { readonly fingerprint: string; readonly promise: Promise<ThreadId> }
  >;
  readonly pendingUploads: Map<string, string>;
  readonly sentThreads: Map<string, { readonly fingerprint: string; readonly threadId: ThreadId }>;
}

export function createGuideSendState(): GuideSendState {
  return {
    inFlight: new Map(),
    pendingUploads: new Map(),
    sentThreads: new Map(),
  };
}

export interface GuideSendDependencies {
  readonly readGuardContext: () => GuideSendGuardContext;
  readonly readArtifactBytes: (ref: ScopedThreadRef, artifact: GuideArtifact) => Promise<Blob>;
  readonly readBlobAsDataUrl: (blob: Blob) => Promise<string>;
  readonly verifyPendingUpload: (
    environmentId: EnvironmentId,
    attachmentId: string,
  ) => Promise<PersistedAttachmentVerification>;
  readonly uploadArtifactCopy: (input: {
    readonly environmentId: EnvironmentId;
    readonly upload: AttachmentCreateUploadUrlInput;
    readonly blob: Blob;
  }) => Promise<string>;
  readonly deletePendingUpload: (environmentId: EnvironmentId, attachmentId: string) => void;
  readonly startTurn: (input: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly nowMs?: () => number;
  readonly nowIso?: () => string;
}

function hashWord(value: string, seedA: number, seedB: number): string {
  // Synchronous hash because crypto.subtle is absent on plain-HTTP remote origins.
  let first = seedA >>> 0;
  let second = seedB >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507);
  first ^= Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507);
  second ^= Math.imul(first ^ (first >>> 13), 3266489909);
  return `${(second >>> 0).toString(16).padStart(8, "0")}${(first >>> 0).toString(16).padStart(8, "0")}`;
}

function deterministicUuid(key: string): string {
  const hex = hashWord(key, 0xdeadbeef, 0x41c6ce57) + hashWord(key, 0x9e3779b9, 0x85ebca6b);
  const version = "5";
  const variant = ((Number.parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${version}${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function fingerprintBytes(bytes: Uint8Array): string {
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]!;
    first = Math.imul(first ^ byte, 2654435761);
    second = Math.imul(second ^ byte, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507);
  first ^= Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507);
  second ^= Math.imul(first ^ (first >>> 13), 3266489909);
  return `${bytes.byteLength.toString(16)}:${(second >>> 0).toString(16).padStart(8, "0")}:${(first >>> 0).toString(16).padStart(8, "0")}`;
}

export function guideRecipientId(instanceId: ProviderInstanceId, model: string): string {
  return `${encodeURIComponent(instanceId)}::${encodeURIComponent(model)}`;
}

function guideSendScopeKey(ref: ScopedThreadRef, projectId: ProjectId, draftId: string): string {
  return JSON.stringify([ref.environmentId, ref.threadId, projectId, draftId]);
}

export function deriveGuideSendIds(
  ref: ScopedThreadRef,
  projectId: ProjectId,
  draftId: string,
): GuideSendIds {
  const base = [ref.environmentId, ref.threadId, projectId, draftId];
  return {
    threadId: ThreadId.make(deterministicUuid(JSON.stringify(["guide-thread", ...base]))),
    messageId: MessageId.make(deterministicUuid(JSON.stringify(["guide-message", ...base]))),
    commandId: CommandId.make(deterministicUuid(JSON.stringify(["guide-command", ...base]))),
  };
}

function deterministicAttachmentId(
  messageId: MessageId,
  bytesFingerprint: string,
): ChatAttachmentId {
  const hex =
    hashWord(`${messageId}:${bytesFingerprint}:a`, 0x243f6a88, 0x85a308d3) +
    hashWord(`${messageId}:${bytesFingerprint}:b`, 0x13198a2e, 0x03707344);
  return ChatAttachmentId.make(`guide-${hex}`);
}

function fingerprintDraftRequest(draft: GuideDraft, artifact: GuideArtifact | null): string {
  return JSON.stringify([
    draft.recipientId,
    draft.instruction,
    draft.includeExcerpt,
    draft.includeExcerpt ? draft.excerpt : null,
    draft.includeArtifact,
    draft.includeArtifact ? (draft.artifactId ?? artifact?.id ?? null) : null,
    draft.includeArtifact && artifact
      ? [
          artifact.id,
          artifact.kind,
          artifact.mime,
          artifact.title,
          artifact.version,
          artifact.bytes,
        ]
      : null,
  ]);
}

export function resolveGuideSendScopeError(input: {
  readonly ref: ScopedThreadRef;
  readonly shell: EnvironmentThreadShell;
  readonly project: EnvironmentProject | null;
  readonly serverConfig: ServerConfig | null;
  readonly hasReadScope: boolean;
  readonly hasOperateScope: boolean;
  readonly isConnected: boolean;
}): string | null {
  if (
    input.shell.environmentId !== input.ref.environmentId ||
    input.shell.id !== input.ref.threadId
  ) {
    return mSource(msg("Handoff source thread does not match the active environment."));
  }
  if (input.shell.deletedAt !== null) {
    return mSource(msg("The source thread is no longer available."));
  }
  if (!input.hasReadScope || !input.hasOperateScope) {
    return mSource(msg("This connection cannot create handoff threads on this environment."));
  }
  if (!input.isConnected) {
    return mSource(msg("This environment is not connected."));
  }
  if (input.serverConfig === null) {
    return mSource(msg("Waiting for environment configuration before sending."));
  }
  if (
    input.project === null ||
    input.project.environmentId !== input.ref.environmentId ||
    input.project.id !== input.shell.projectId
  ) {
    return mSource(msg("The source project is not available on this environment."));
  }
  return null;
}

function resolveLiveShellError(context: GuideSendGuardContext): string | null {
  const { liveShell, shell, ref } = context;
  if (liveShell === null || liveShell.deletedAt !== null) {
    return mSource(msg("The source thread is no longer available."));
  }
  if (
    liveShell.environmentId !== ref.environmentId ||
    liveShell.id !== ref.threadId ||
    liveShell.projectId !== shell.projectId
  ) {
    return mSource(msg("Handoff source thread does not match the active environment."));
  }
  if (liveShell.branch !== shell.branch || liveShell.worktreePath !== shell.worktreePath) {
    return mSource(msg("The source checkout changed. Review the handoff and send again."));
  }
  return null;
}

function resolveEntryBlockReason(
  entry: ProviderInstanceEntry,
  managedPolicy: ManagedPolicySummary | undefined,
): string | null {
  if (!isManagedDriverAllowed(managedPolicy, entry.driverKind)) {
    return mSource(msg`${{ provider: entry.displayName }} is blocked by environment policy.`);
  }
  if (
    !entry.enabled ||
    !entry.snapshot.enabled ||
    entry.status === "disabled" ||
    entry.snapshot.status === "disabled"
  ) {
    return mSource(msg`${{ provider: entry.displayName }} is turned off for this project.`);
  }
  if (!entry.installed || !entry.snapshot.installed) {
    return mSource(msg`${{ provider: entry.displayName }} is not installed.`);
  }
  if (!entry.isAvailable || !isProviderAvailable(entry.snapshot)) {
    return mSource(msg`${{ provider: entry.displayName }} is unavailable right now.`);
  }
  if (entry.snapshot.auth.status === "unauthenticated") {
    return mSource(msg`Sign in to ${{ provider: entry.displayName }} before sending a handoff.`);
  }
  if (!isProviderInstancePickerReady(entry)) {
    return mSource(msg`${{ provider: entry.displayName }} is not ready right now.`);
  }
  const supportedModes = entry.snapshot.supportedRuntimeModes;
  if (
    supportedModes !== undefined &&
    supportedModes.length > 0 &&
    !supportedModes.includes(GUIDE_HANDOFF_RUNTIME_MODE)
  ) {
    return mSource(msg`${{ provider: entry.displayName }} does not support supervised handoffs.`);
  }
  if (entry.snapshot.usageLimits?.zeroSpendCap === true) {
    return mSource(msg`${{ provider: entry.displayName }} has no spend available.`);
  }
  return null;
}

function resolveModelBlockReason(
  entry: ProviderInstanceEntry,
  model: ServerProviderModel,
  nowMs: number,
): string | null {
  const slug = model.slug.trim();
  if (slug.length === 0) {
    return mSource(msg("That model is unavailable."));
  }
  if (entry.driverKind === "antigravity" && slug === ANTIGRAVITY_DEFAULT_MODEL) {
    return mSource(msg("Choose a specific Antigravity model."));
  }
  const antigravityReason = getAntigravitySendBlockReason(entry.snapshot, slug, mSource);
  if (antigravityReason !== null) {
    return antigravityReason;
  }
  if (entry.snapshot.subProviders !== undefined && model.subProvider !== undefined) {
    const subProvider = entry.snapshot.subProviders.find(
      (candidate) => candidate.name === model.subProvider,
    );
    if (!subProvider) {
      return mSource(msg`${{ model: model.name }} is unavailable right now.`);
    }
    if (subProvider.unavailableReason !== undefined) {
      return (
        subProvider.unavailableReason.trim() ||
        mSource(msg`${{ model: model.name }} is unavailable right now.`)
      );
    }
  }
  const exhausted = exhaustedUsageWindow(entry.snapshot, nowMs, slug);
  if (exhausted !== undefined) {
    return mSource(
      msg`${{ provider: entry.displayName }} has reached its ${{ limit: exhausted.label.trim() || mSource(msg("usage")) }} limit.`,
    );
  }
  return null;
}

function orderProviderModels(
  models: readonly ServerProviderModel[],
): readonly ServerProviderModel[] {
  const rank = (model: ServerProviderModel) => {
    if (model.isDefault && !model.isCustom) return 0;
    if (!model.isLegacy) return 1;
    return 2;
  };
  return models
    .map((model, index) => ({ model, index, rank: rank(model) }))
    .toSorted((left, right) => left.rank - right.rank || left.index - right.index)
    .map((item) => item.model);
}

export function resolveEligibleGuideRecipients(input: {
  readonly providers: readonly ServerProvider[];
  readonly settings: ServerSettings;
  readonly projectId: ProjectId;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  readonly nowMs?: number;
}): readonly GuideRecipient[] {
  const nowMs = input.nowMs ?? Date.now();
  const entries = providerInstanceEntriesFor(input.providers, input.settings, input.projectId);
  const recipients: GuideRecipient[] = [];
  for (const entry of entries) {
    if (resolveEntryBlockReason(entry, input.managedPolicy) !== null) continue;
    const seenModels = new Set<string>();
    for (const model of orderProviderModels(entry.models)) {
      const slug = model.slug.trim();
      if (seenModels.has(slug)) continue;
      if (resolveModelBlockReason(entry, model, nowMs) !== null) continue;
      seenModels.add(slug);
      const selection: ModelSelection = { instanceId: entry.instanceId, model: slug };
      recipients.push({
        id: guideRecipientId(entry.instanceId, slug),
        name: `${entry.displayName} · ${model.name}`,
        model: selection,
      });
    }
  }
  return recipients;
}

function resolveRecipientForSend(input: {
  readonly recipientId: string;
  readonly providers: readonly ServerProvider[];
  readonly settings: ServerSettings;
  readonly projectId: ProjectId;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  readonly nowMs: number;
}): GuideRecipient {
  const targetId = input.recipientId.trim();
  if (targetId.length === 0) {
    throw new Error("Choose an eligible recipient before sending.");
  }
  const eligible = resolveEligibleGuideRecipients(input);
  const matched = eligible.find((candidate) => candidate.id === targetId);
  if (matched) {
    return matched;
  }
  const entries = providerInstanceEntriesFor(input.providers, input.settings, input.projectId);
  for (const entry of entries) {
    for (const model of entry.models) {
      if (guideRecipientId(entry.instanceId, model.slug.trim()) !== targetId) continue;
      const reason =
        resolveEntryBlockReason(entry, input.managedPolicy) ??
        resolveModelBlockReason(entry, model, input.nowMs);
      if (reason !== null) {
        throw new Error(reason);
      }
    }
  }
  throw new Error("The selected recipient is unavailable on this environment and project.");
}

export function buildGuideHandoffMessage(
  draft: GuideDraft,
  artifact: GuideArtifact | null,
): {
  readonly instruction: string;
  readonly text: string;
  readonly title: string;
  readonly artifact: GuideArtifact | null;
} {
  if (draft.id.trim().length === 0) {
    throw new Error("This handoff draft is missing its identifier.");
  }
  const instruction = draft.instruction.trim();
  if (instruction.length === 0) {
    throw new Error("Write an instruction before sending this handoff.");
  }
  if (!draft.includeArtifact && artifact !== null) {
    throw new Error("Unchecked artifact cannot be sent with this handoff.");
  }
  if (draft.includeArtifact) {
    if (draft.artifactId === null || artifact === null || artifact.id !== draft.artifactId) {
      throw new Error("The checked artifact is unavailable for this handoff.");
    }
  }
  // Preserve the user-reviewed excerpt verbatim when checked; never pull chat history or activity records.
  const text =
    draft.includeExcerpt && draft.excerpt.trim().length > 0
      ? `${instruction}\n\n${draft.excerpt}`
      : instruction;
  if (text.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) {
    throw new Error("This handoff exceeds the maximum message length.");
  }
  const title = deriveThreadTitleSeed({ text: instruction, attachments: [] }, mSource);
  return {
    instruction,
    text,
    title,
    artifact: draft.includeArtifact ? artifact : null,
  };
}

function stripMimeParams(raw: string | null | undefined): string {
  return (raw ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function normalizeGuideArtifactMime(
  blobMime: string,
  artifactMime: string,
  kind: GuideArtifact["kind"],
): string {
  const fromBlob = stripMimeParams(blobMime);
  if (fromBlob.length > 0 && fromBlob !== "application/octet-stream") {
    return fromBlob;
  }
  const fromArtifact = stripMimeParams(artifactMime);
  if (fromArtifact.length > 0 && fromArtifact !== "application/octet-stream") {
    return fromArtifact;
  }
  if (kind === "preview") return "text/html";
  if (kind === "note") return "text/plain";
  return "";
}

export function sanitizeGuideAttachmentName(
  title: string,
  mimeType: string,
  kind: GuideArtifact["kind"],
): string {
  const cleaned = title
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/(?:^|[\\/])\.\.(?=[\\/]|$)/g, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-.\s]+|[-.\s]+$/g, "");
  const base = cleaned.length > 0 ? cleaned : kind;
  const accepted = MIME_EXTENSIONS[mimeType];
  const lower = base.toLowerCase();
  const hasMatchingExtension =
    accepted !== undefined && accepted.some((extension) => lower.endsWith(extension));
  const suffix = accepted && !hasMatchingExtension ? accepted[0]! : "";
  const maxBaseLength = Math.max(1, MAX_ATTACHMENT_NAME_CHARS - suffix.length);
  return `${base.slice(0, maxBaseLength).replace(/[.\s]+$/g, "") || kind}${suffix}`;
}

export function planGuideArtifactUpload(input: {
  readonly artifact: GuideArtifact;
  readonly blob: Blob;
  readonly serverConfig: ServerConfig;
}): GuideArtifactUploadPlan {
  const { artifact, blob, serverConfig } = input;
  if (blob.size <= 0) {
    throw new Error(`Artifact "${artifact.title}" is empty and cannot be attached.`);
  }
  const mimeType = normalizeGuideArtifactMime(blob.type, artifact.mime, artifact.kind);
  if (mimeType.length === 0 || mimeType.length > MAX_ATTACHMENT_MIME_CHARS) {
    throw new Error(`Artifact "${artifact.title}" has an unsupported MIME type.`);
  }
  const name = sanitizeGuideAttachmentName(artifact.title, mimeType, artifact.kind);

  if (isProviderSendTurnSupportedImageMimeType(mimeType)) {
    if (blob.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      throw new Error(
        fileAttachmentTooLargeMessage(name, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, mSource),
      );
    }
    const limitError = getProviderAttachmentLimitError([
      { type: "image", mimeType, sizeBytes: blob.size },
    ]);
    if (limitError) throw new Error(limitError);
    if (serverConfig.environment.capabilities.attachmentUploads === false) {
      return { mode: "inline-image", type: "image", name, mimeType, sizeBytes: blob.size };
    }
    return {
      mode: "upload",
      type: "image",
      name,
      mimeType,
      sizeBytes: blob.size,
      uploadInput: {
        type: "image",
        name,
        mimeType: mimeType as Extract<
          AttachmentCreateUploadUrlInput,
          { readonly type?: "image" }
        >["mimeType"],
        sizeBytes: blob.size,
      },
    };
  }

  // SVGs, HTML renders/images, notes, and DNGs travel as files because the server rejects them as type "image".
  if (
    mimeType.startsWith("image/") &&
    mimeType !== "image/svg+xml" &&
    mimeType !== "image/x-adobe-dng" &&
    !isWorkspaceImagePreviewPath(name)
  ) {
    throw new Error(`Unsupported image type "${mimeType}" for "${artifact.title}".`);
  }

  const advertisedMax = serverConfig.environment.capabilities.fileAttachments?.maxUploadBytes;
  if (advertisedMax === undefined) {
    throw new Error(
      `This server does not accept file attachments for "${artifact.title}" right now.`,
    );
  }
  const maxBytes = clampFileAttachmentUploadBytes(advertisedMax);
  if (blob.size > maxBytes) {
    throw new Error(fileAttachmentTooLargeMessage(name, maxBytes, mSource));
  }
  const limitError = getProviderAttachmentLimitError([
    { type: "file", mimeType, sizeBytes: blob.size },
  ]);
  if (limitError) throw new Error(limitError);

  return {
    mode: "upload",
    type: "file",
    name,
    mimeType,
    sizeBytes: blob.size,
    uploadInput: {
      type: "file",
      name,
      mimeType,
      sizeBytes: blob.size,
    },
  };
}

function assertGuardAndRecipient(
  context: GuideSendGuardContext,
  recipientId: string,
  nowMs: number,
  requireLiveShell: boolean,
): { readonly serverConfig: ServerConfig; readonly recipient: GuideRecipient } {
  const scopeError = resolveGuideSendScopeError(context);
  if (scopeError !== null) {
    throw new Error(scopeError);
  }
  if (requireLiveShell) {
    const liveError = resolveLiveShellError(context);
    if (liveError !== null) {
      throw new Error(liveError);
    }
  }
  const serverConfig = context.serverConfig!;
  const recipient = resolveRecipientForSend({
    recipientId,
    providers: context.providers,
    settings: serverConfig.settings,
    projectId: context.shell.projectId,
    managedPolicy: serverConfig.managedPolicy,
    nowMs,
  });
  return { serverConfig, recipient };
}

export async function executeGuideSend(
  draft: GuideDraft,
  artifact: GuideArtifact | null,
  state: GuideSendState,
  deps: GuideSendDependencies,
): Promise<ThreadId> {
  if (draft.sentThreadId !== null) {
    return draft.sentThreadId;
  }

  const nowMs = deps.nowMs ?? Date.now;
  const nowIso = deps.nowIso ?? (() => new Date(nowMs()).toISOString());
  const initialContext = deps.readGuardContext();
  const { ref, shell } = initialContext;
  const message = buildGuideHandoffMessage(draft, artifact);
  assertGuardAndRecipient(initialContext, draft.recipientId, nowMs(), true);

  const scopeKey = guideSendScopeKey(ref, shell.projectId, draft.id);
  const fingerprint = fingerprintDraftRequest(draft, message.artifact);
  const alreadySent = state.sentThreads.get(scopeKey);
  if (alreadySent !== undefined) {
    if (alreadySent.fingerprint !== fingerprint) {
      throw new Error("This handoff has already been sent. Create a new draft to send changes.");
    }
    return alreadySent.threadId;
  }

  const existingInFlight = state.inFlight.get(scopeKey);
  if (existingInFlight !== undefined) {
    if (existingInFlight.fingerprint !== fingerprint) {
      throw new Error("This handoff is already being sent. Wait for it to finish.");
    }
    return existingInFlight.promise;
  }

  const ids = deriveGuideSendIds(ref, shell.projectId, draft.id);
  const run = async (): Promise<ThreadId> => {
    const attachments: Array<ChatAttachment | UploadChatImageAttachment> = [];
    let uploadedCacheKey: string | null = null;
    let uploadedAttachmentId: string | null = null;

    if (message.artifact !== null) {
      const sourceBlob = await deps.readArtifactBytes(ref, message.artifact);
      const afterReadContext = deps.readGuardContext();
      const { serverConfig } = assertGuardAndRecipient(
        afterReadContext,
        draft.recipientId,
        nowMs(),
        true,
      );
      const plan = planGuideArtifactUpload({
        artifact: message.artifact,
        blob: sourceBlob,
        serverConfig,
      });
      const bytes = new Uint8Array(await sourceBlob.arrayBuffer());
      const bytesFingerprint = fingerprintBytes(bytes);
      const copiedBlob = new Blob([bytes], { type: plan.mimeType });

      if (plan.mode === "inline-image") {
        const dataUrl = await deps.readBlobAsDataUrl(copiedBlob);
        if (dataUrl.length > MAX_IMAGE_DATA_URL_CHARS) {
          throw new Error(`Artifact "${plan.name}" is too large to inline for this server.`);
        }
        attachments.push({
          type: "image",
          id: deterministicAttachmentId(ids.messageId, bytesFingerprint),
          name: plan.name,
          mimeType: plan.mimeType,
          sizeBytes: plan.sizeBytes,
          dataUrl,
        });
      } else {
        const cacheKey = JSON.stringify([
          scopeKey,
          message.artifact.id,
          plan.type,
          plan.name,
          plan.mimeType,
          plan.sizeBytes,
          bytesFingerprint,
        ]);
        let attachmentId = state.pendingUploads.get(cacheKey) ?? null;
        if (attachmentId !== null) {
          const verification = await deps.verifyPendingUpload(ref.environmentId, attachmentId);
          if (verification.status === "missing") {
            state.pendingUploads.delete(cacheKey);
            attachmentId = null;
          } else if (verification.status === "failed") {
            throw new Error(
              "Could not verify the staged artifact upload. Retry when the server reconnects.",
            );
          }
        }
        if (attachmentId === null) {
          const beforeUploadContext = deps.readGuardContext();
          const { serverConfig: liveConfig } = assertGuardAndRecipient(
            beforeUploadContext,
            draft.recipientId,
            nowMs(),
            true,
          );
          const refreshedPlan = planGuideArtifactUpload({
            artifact: message.artifact,
            blob: copiedBlob,
            serverConfig: liveConfig,
          });
          if (refreshedPlan.mode !== "upload") {
            throw new Error("Server upload capabilities changed while preparing this handoff.");
          }
          attachmentId = await deps.uploadArtifactCopy({
            environmentId: ref.environmentId,
            upload: refreshedPlan.uploadInput,
            blob: copiedBlob,
          });
          state.pendingUploads.set(cacheKey, attachmentId);
        }
        uploadedCacheKey = cacheKey;
        uploadedAttachmentId = attachmentId;
        attachments.push({
          type: plan.type,
          id: ChatAttachmentId.make(attachmentId),
          name: plan.name,
          mimeType: plan.mimeType,
          sizeBytes: plan.sizeBytes,
        });
      }
    }

    const finalContext = deps.readGuardContext();
    const { recipient } = assertGuardAndRecipient(finalContext, draft.recipientId, nowMs(), true);
    const createdAt = nowIso();
    const result = await deps.startTurn({
      environmentId: ref.environmentId,
      input: {
        commandId: ids.commandId,
        threadId: ids.threadId,
        creationSource: "web",
        resendAfterSocketLoss: false,
        message: {
          messageId: ids.messageId,
          role: "user",
          text: message.text,
          attachments,
        },
        modelSelection: recipient.model,
        titleSeed: message.title,
        runtimeMode: GUIDE_HANDOFF_RUNTIME_MODE,
        interactionMode: GUIDE_HANDOFF_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: shell.projectId,
            title: message.title,
            modelSelection: recipient.model,
            runtimeMode: GUIDE_HANDOFF_RUNTIME_MODE,
            interactionMode: GUIDE_HANDOFF_INTERACTION_MODE,
            branch: shell.branch,
            worktreePath: shell.worktreePath,
            createdAt,
          },
        },
        createdAt,
      },
    });
    if (result._tag === "Failure") {
      throw squashAtomCommandFailure(result);
    }
    const threadId = ids.threadId;
    if (uploadedCacheKey !== null && uploadedAttachmentId !== null) {
      state.pendingUploads.delete(uploadedCacheKey);
      deps.deletePendingUpload(ref.environmentId, uploadedAttachmentId);
    }
    state.sentThreads.set(scopeKey, { fingerprint, threadId });
    return threadId;
  };

  const promise = run().finally(() => {
    const active = state.inFlight.get(scopeKey);
    if (active?.promise === promise) {
      state.inFlight.delete(scopeKey);
    }
  });
  state.inFlight.set(scopeKey, { fingerprint, promise });
  return promise;
}
