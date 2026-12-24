import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ManagedPolicySummary,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ScopedThreadRef,
  type ServerConfig,
  type ServerProvider,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import type { GuideArtifact, GuideDraft } from "./guide";
import {
  buildGuideHandoffMessage,
  createGuideSendState,
  deriveGuideSendIds,
  executeGuideSend,
  GUIDE_HANDOFF_INTERACTION_MODE,
  GUIDE_HANDOFF_RUNTIME_MODE,
  guideRecipientId,
  planGuideArtifactUpload,
  resolveEligibleGuideRecipients,
  sanitizeGuideAttachmentName,
  type GuideSendDependencies,
  type GuideSendGuardContext,
} from "./useGuideSend.logic";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const PROJECT_A = ProjectId.make("proj-a");
const PROJECT_B = ProjectId.make("proj-b");
const THREAD_A = ThreadId.make("thread-a");
const CLAUDE_ID = ProviderInstanceId.make("claudeAgent");
const CODEX_ID = ProviderInstanceId.make("codex");
const ANTIGRAVITY_ID = ProviderInstanceId.make("antigravity");
const NO_SUPERVISED_ID = ProviderInstanceId.make("no-supervised");
const ZERO_SPEND_ID = ProviderInstanceId.make("zero-spend");
const SIGNED_OUT_ID = ProviderInstanceId.make("signed-out");

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: CLAUDE_ID,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-18T16:00:00.000Z",
    models: [
      {
        slug: "claude-sonnet-4-5",
        name: "Claude Sonnet 4.5",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
      {
        slug: "claude-haiku-4-5",
        name: "Claude Haiku 4.5",
        isCustom: false,
        isLegacy: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeServerConfig(
  overrides: {
    readonly settings?: ServerSettings;
    readonly managedPolicy?: ManagedPolicySummary;
    readonly attachmentUploads?: boolean;
    readonly fileAttachments?: { readonly maxUploadBytes: number } | null;
  } = {},
): ServerConfig {
  const fileAttachments =
    overrides.fileAttachments === null
      ? undefined
      : (overrides.fileAttachments ?? { maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES });
  return {
    settings: overrides.settings ?? DEFAULT_SERVER_SETTINGS,
    ...(overrides.managedPolicy ? { managedPolicy: overrides.managedPolicy } : {}),
    environment: {
      capabilities: {
        repositoryIdentity: true,
        ...(overrides.attachmentUploads === undefined
          ? {}
          : { attachmentUploads: overrides.attachmentUploads }),
        ...(fileAttachments === undefined ? {} : { fileAttachments }),
      },
    },
  } as unknown as ServerConfig;
}

function makeShell(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    environmentId: ENV_A,
    id: THREAD_A,
    projectId: PROJECT_A,
    title: "Source private title",
    providerInstanceId: CLAUDE_ID,
    modelSelection: {
      instanceId: CLAUDE_ID,
      model: "claude-opus-4-6",
      options: [{ id: "reasoningEffort", value: "high" }],
    },
    runtimeMode: "full-access",
    interactionMode: "plan",
    branch: "release/0.0.026",
    worktreePath: "C:/work/handoff-checkout",
    deletedAt: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

function makeProject(overrides: Partial<EnvironmentProject> = {}): EnvironmentProject {
  return {
    environmentId: ENV_A,
    id: PROJECT_A,
    title: "codeQomposer",
    workspaceRoot: "C:/Dev/codeQomposer",
    ...overrides,
  } as unknown as EnvironmentProject;
}

function makeRef(overrides: Partial<ScopedThreadRef> = {}): ScopedThreadRef {
  return {
    environmentId: ENV_A,
    threadId: THREAD_A,
    ...overrides,
  };
}

function makeDraft(overrides: Partial<GuideDraft> = {}): GuideDraft {
  return {
    id: "draft-1",
    at: "2026-12-18T16:30:00.000Z",
    recipientId: guideRecipientId(CLAUDE_ID, "claude-sonnet-4-5"),
    instruction: "Review the attached header layout.",
    artifactId: null,
    activityId: "activity-should-not-leak",
    excerpt: "  Exact reviewed excerpt\nline 2  ",
    includeArtifact: false,
    includeExcerpt: false,
    sentThreadId: null,
    ...overrides,
  };
}

function makeArtifact(overrides: Partial<GuideArtifact> = {}): GuideArtifact {
  return {
    id: "artifact-1",
    group: "header-card",
    version: 2,
    title: "Header card",
    kind: "preview",
    mime: "text/html",
    at: "2026-12-18T16:20:00.000Z",
    author: "Claude",
    runId: "run-1",
    attachmentId: "source-att-99",
    previewId: null,
    text: null,
    bytes: 42,
    ...overrides,
  };
}

function makeContext(overrides: Partial<GuideSendGuardContext> = {}): GuideSendGuardContext {
  const ref = overrides.ref ?? makeRef();
  const shell =
    overrides.shell ?? makeShell({ environmentId: ref.environmentId, id: ref.threadId });
  return {
    ref,
    shell,
    liveShell: shell,
    project: makeProject({ environmentId: ref.environmentId, id: shell.projectId }),
    serverConfig: makeServerConfig(),
    providers: [makeProvider()],
    hasReadScope: true,
    hasOperateScope: true,
    isConnected: true,
    ...overrides,
  };
}

function makeDeps(context: GuideSendGuardContext, overrides: Partial<GuideSendDependencies> = {}) {
  const calls: StartThreadTurnInput[] = [];
  const uploads: Array<{ upload: unknown; blob: Blob }> = [];
  const deleted: string[] = [];
  const deps: GuideSendDependencies = {
    readGuardContext: () => context,
    readArtifactBytes: vi.fn(
      async () =>
        new Blob(['<html><img src="data:image/png;base64,AA=="></html>'], {
          type: "text/html;charset=utf-8",
        }),
    ),
    readBlobAsDataUrl: vi.fn(async () => "data:image/png;base64,AA=="),
    verifyPendingUpload: vi.fn(async () => ({ status: "verified" as const })),
    uploadArtifactCopy: vi.fn(async ({ upload, blob }) => {
      uploads.push({ upload, blob });
      return `pending-00000000-0000-4000-8000-00000000000${uploads.length}`;
    }),
    deletePendingUpload: vi.fn((_env, id) => {
      deleted.push(id);
    }),
    startTurn: vi.fn(async ({ input }) => {
      calls.push(input);
      return AsyncResult.success({ threadId: input.threadId });
    }),
    nowMs: () => 1_766_075_400_000,
    nowIso: () => "2026-12-18T16:30:00.000Z",
    ...overrides,
  };
  return { deps, calls, uploads, deleted };
}

describe("useGuideSend.logic", () => {
  it("filters eligible real providers and respects policy, project overrides, runtime modes, sub-providers, and limits", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        ...DEFAULT_SERVER_SETTINGS.providerInstances,
        [NO_SUPERVISED_ID]: { enabled: true, config: {} },
        [ZERO_SPEND_ID]: { enabled: true, config: {} },
        [SIGNED_OUT_ID]: { enabled: true, config: {} },
      },
      projectSettingsOverrides: {
        [PROJECT_A]: {
          providerInstances: {
            [CODEX_ID]: { enabled: false },
          },
        },
      },
    } as unknown as ServerSettings;
    const managedPolicy: ManagedPolicySummary = {
      organization: "Acme",
      lockedSettings: [],
      limits: {
        providers: {
          allowedDrivers: ["claudeAgent", "codex"],
        },
      },
    } as unknown as ManagedPolicySummary;

    const providers: ServerProvider[] = [
      makeProvider({
        models: [
          {
            slug: "claude-sonnet-4-5",
            name: "Sonnet 4.5",
            isCustom: false,
            isDefault: true,
            subProvider: "main",
            capabilities: null,
          },
          {
            slug: "claude-offline",
            name: "Offline Model",
            isCustom: false,
            subProvider: "offline",
            capabilities: null,
          },
        ],
        subProviders: [{ name: "main" }, { name: "offline", unavailableReason: "Signed out." }],
      }),
      makeProvider({
        instanceId: CODEX_ID,
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex",
        models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
      }),
      makeProvider({
        instanceId: ANTIGRAVITY_ID,
        driver: ProviderDriverKind.make("antigravity"),
        displayName: "Antigravity",
        models: [{ slug: "gemini-2.5", name: "Gemini", isCustom: false, capabilities: null }],
      }),
      makeProvider({
        instanceId: NO_SUPERVISED_ID,
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Unsupervised",
        supportedRuntimeModes: ["full-access"],
      }),
      makeProvider({
        instanceId: ZERO_SPEND_ID,
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Empty Budget",
        usageLimits: {
          windows: [],
          zeroSpendCap: true,
          checkedAt: "2026-12-18T16:00:00.000Z",
        } as unknown as ServerProvider["usageLimits"],
      }),
      makeProvider({
        instanceId: SIGNED_OUT_ID,
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Signed Out",
        auth: { status: "unauthenticated" },
      }),
    ];

    const recipients = resolveEligibleGuideRecipients({
      providers,
      settings,
      projectId: PROJECT_A,
      managedPolicy,
      nowMs: 1_766_075_400_000,
    });

    expect(recipients).toEqual([
      {
        id: guideRecipientId(CLAUDE_ID, "claude-sonnet-4-5"),
        name: "Claude · Sonnet 4.5",
        model: { instanceId: CLAUDE_ID, model: "claude-sonnet-4-5" },
      },
    ]);
  });

  it("derives stable IDs scoped by environment, source thread, project, and draft", () => {
    const a1 = deriveGuideSendIds(makeRef(), PROJECT_A, "draft-1");
    const a2 = deriveGuideSendIds(makeRef(), PROJECT_A, "draft-1");
    const otherEnv = deriveGuideSendIds(makeRef({ environmentId: ENV_B }), PROJECT_A, "draft-1");
    const otherProject = deriveGuideSendIds(makeRef(), PROJECT_B, "draft-1");
    const otherDraft = deriveGuideSendIds(makeRef(), PROJECT_A, "draft-2");

    expect(a1).toEqual(a2);
    expect(a1.threadId).not.toBe(a1.messageId);
    expect(a1.threadId).not.toBe(a1.commandId);
    expect(otherEnv.threadId).not.toBe(a1.threadId);
    expect(otherProject.threadId).not.toBe(a1.threadId);
    expect(otherDraft.threadId).not.toBe(a1.threadId);
  });

  it("sends only explicitly reviewed data in the same checkout with supervised recipient permissions", async () => {
    const context = makeContext();
    const { deps, calls, uploads } = makeDeps(context);
    const state = createGuideSendState();
    const draft = makeDraft({ includeExcerpt: true, includeArtifact: false });

    const threadId = await executeGuideSend(draft, null, state, deps);
    const expectedIds = deriveGuideSendIds(context.ref, context.shell.projectId, draft.id);

    expect(threadId).toBe(expectedIds.threadId);
    expect(uploads).toHaveLength(0);
    expect(calls).toHaveLength(1);
    const sent = calls[0]!;
    expect(sent.commandId).toBe(expectedIds.commandId);
    expect(sent.threadId).toBe(expectedIds.threadId);
    expect(sent.message.messageId).toBe(expectedIds.messageId);
    expect(sent.message.text).toBe(`${draft.instruction}\n\n${draft.excerpt}`);
    expect(sent.message.context).toBeUndefined();
    expect(sent.message.attachments).toEqual([]);
    expect(sent.runtimeMode).toBe(GUIDE_HANDOFF_RUNTIME_MODE);
    expect(sent.interactionMode).toBe(GUIDE_HANDOFF_INTERACTION_MODE);
    expect(sent.modelSelection).toEqual({ instanceId: CLAUDE_ID, model: "claude-sonnet-4-5" });
    expect(sent.bootstrap?.createThread).toMatchObject({
      projectId: PROJECT_A,
      branch: "release/0.0.026",
      worktreePath: "C:/work/handoff-checkout",
      runtimeMode: "approval-required",
      interactionMode: "default",
      modelSelection: { instanceId: CLAUDE_ID, model: "claude-sonnet-4-5" },
    });
    expect(sent.bootstrap?.createThread?.title).not.toBe("Source private title");
    expect(sent.bootstrap?.prepareWorktree).toBeUndefined();
    expect(sent.resendAfterSocketLoss).toBe(false);
  });

  it("refuses unchecked artifacts, missing checked artifacts, cross-environment shells, and revoked scopes", async () => {
    const artifact = makeArtifact();
    expect(() => buildGuideHandoffMessage(makeDraft({ includeArtifact: false }), artifact)).toThrow(
      /Unchecked artifact/,
    );
    expect(() =>
      buildGuideHandoffMessage(makeDraft({ includeArtifact: true, artifactId: artifact.id }), null),
    ).toThrow(/unavailable/);

    const state = createGuideSendState();
    const mismatch = makeDeps(makeContext({ shell: makeShell({ environmentId: ENV_B }) }));
    await expect(executeGuideSend(makeDraft(), null, state, mismatch.deps)).rejects.toThrow(
      /does not match/,
    );
    expect(mismatch.calls).toHaveLength(0);

    const noOperate = makeDeps(makeContext({ hasOperateScope: false }));
    await expect(executeGuideSend(makeDraft(), null, state, noOperate.deps)).rejects.toThrow(
      /cannot create handoff threads/,
    );
    expect(noOperate.calls).toHaveLength(0);

    const changedCheckout = makeDeps(
      makeContext({ liveShell: makeShell({ branch: "other-branch" }) }),
    );
    await expect(executeGuideSend(makeDraft(), null, state, changedCheckout.deps)).rejects.toThrow(
      /checkout changed/,
    );
    expect(changedCheckout.calls).toHaveLength(0);
  });

  it("uploads fresh copies for HTML images, SVGs, and notes, and never silently omits when unsupported", async () => {
    const context = makeContext();
    const state = createGuideSendState();
    const htmlImage = makeArtifact({
      id: "html-img-1",
      title: "Chart render",
      kind: "image",
      mime: "text/html",
      attachmentId: "source-att-html",
    });
    const htmlBytes = '<div><img src="data:image/png;base64,iVBORw0KGgo="></div>';
    const { deps, calls, uploads, deleted } = makeDeps(context, {
      readArtifactBytes: vi.fn(
        async () => new Blob([htmlBytes], { type: "text/html;charset=utf-8" }),
      ),
    });

    await executeGuideSend(
      makeDraft({ id: "d-html", includeArtifact: true, artifactId: htmlImage.id }),
      htmlImage,
      state,
      deps,
    );

    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.upload).toEqual({
      type: "file",
      name: "Chart render.html",
      mimeType: "text/html",
      sizeBytes: htmlBytes.length,
    });
    expect(calls[0]!.message.attachments).toEqual([
      {
        type: "file",
        id: "pending-00000000-0000-4000-8000-000000000001",
        name: "Chart render.html",
        mimeType: "text/html",
        sizeBytes: htmlBytes.length,
      },
    ]);
    expect(deleted).toEqual(["pending-00000000-0000-4000-8000-000000000001"]);

    const svgArtifact = makeArtifact({
      id: "svg-1",
      title: "Mark",
      kind: "image",
      mime: "image/svg+xml",
    });
    expect(
      planGuideArtifactUpload({
        artifact: svgArtifact,
        blob: new Blob(["<svg/>"], { type: "image/svg+xml" }),
        serverConfig: makeServerConfig(),
      }),
    ).toMatchObject({
      mode: "upload",
      type: "file",
      name: "Mark.svg",
      mimeType: "image/svg+xml",
    });

    const noteArtifact = makeArtifact({
      id: "note-1",
      title: "Summary",
      kind: "note",
      mime: "text/plain",
    });
    expect(() =>
      planGuideArtifactUpload({
        artifact: noteArtifact,
        blob: new Blob(["hello"], { type: "text/plain" }),
        serverConfig: makeServerConfig({ fileAttachments: null }),
      }),
    ).toThrow(/does not accept file attachments/);

    expect(() =>
      planGuideArtifactUpload({
        artifact: noteArtifact,
        blob: new Blob([], { type: "text/plain" }),
        serverConfig: makeServerConfig(),
      }),
    ).toThrow(/empty/);

    const bigImage = new Blob([new Uint8Array(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1)], {
      type: "image/png",
    });
    expect(() =>
      planGuideArtifactUpload({
        artifact: makeArtifact({ id: "big", title: "Big", kind: "image", mime: "image/png" }),
        blob: bigImage,
        serverConfig: makeServerConfig(),
      }),
    ).toThrow(/exceeds/);

    expect(sanitizeGuideAttachmentName("../../evil:file.png", "text/html", "image")).toBe(
      "evil-file.png.html",
    );
    expect(sanitizeGuideAttachmentName("Header / Card", "text/html", "preview")).toBe(
      "Header - Card.html",
    );
  });

  it("reuses staged pending upload and stable IDs on safe retry and deduplicates concurrent sends", async () => {
    const context = makeContext();
    const state = createGuideSendState();
    const artifact = makeArtifact({
      id: "art-retry",
      title: "Note",
      kind: "note",
      mime: "text/plain",
    });
    const draft = makeDraft({ id: "draft-retry", includeArtifact: true, artifactId: artifact.id });
    let failFirst = true;
    const startTurn = vi.fn(async ({ input }: { input: StartThreadTurnInput }) => {
      if (failFirst) {
        failFirst = false;
        return AsyncResult.failure(Cause.fail(new Error("socket dropped")));
      }
      return AsyncResult.success({ threadId: input.threadId });
    });
    const { deps, uploads, deleted } = makeDeps(context, {
      readArtifactBytes: vi.fn(async () => new Blob(["reviewed note"], { type: "text/plain" })),
      startTurn,
    });

    await expect(executeGuideSend(draft, artifact, state, deps)).rejects.toThrow("socket dropped");
    expect(uploads).toHaveLength(1);
    expect(deleted).toHaveLength(0);

    const [first, second] = await Promise.all([
      executeGuideSend(draft, artifact, state, deps),
      executeGuideSend(draft, artifact, state, deps),
    ]);
    expect(first).toBe(second);
    expect(uploads).toHaveLength(1);
    expect(startTurn).toHaveBeenCalledTimes(2);
    expect(startTurn.mock.calls[0]![0].input.commandId).toBe(
      startTurn.mock.calls[1]![0].input.commandId,
    );
    expect(startTurn.mock.calls[0]![0].input.threadId).toBe(
      startTurn.mock.calls[1]![0].input.threadId,
    );
    expect(startTurn.mock.calls[0]![0].input.message.messageId).toBe(
      startTurn.mock.calls[1]![0].input.message.messageId,
    );
    expect(deleted).toEqual(["pending-00000000-0000-4000-8000-000000000001"]);

    await expect(
      executeGuideSend({ ...draft, instruction: "Edited after send" }, artifact, state, deps),
    ).rejects.toThrow(/already been sent/);
  });

  it("re-uploads when a cached pending upload expired and refuses inline image without upload capability only when oversized", async () => {
    const context = makeContext();
    const state = createGuideSendState();
    const artifact = makeArtifact({
      id: "art-exp",
      title: "Note",
      kind: "note",
      mime: "text/plain",
    });
    const draft = makeDraft({ id: "draft-exp", includeArtifact: true, artifactId: artifact.id });
    let attempt = 0;
    const { deps, uploads } = makeDeps(context, {
      readArtifactBytes: vi.fn(async () => new Blob(["note bytes"], { type: "text/plain" })),
      verifyPendingUpload: vi.fn(async () => ({ status: "missing" as const })),
      startTurn: vi.fn(async ({ input }) => {
        attempt += 1;
        if (attempt === 1) {
          return AsyncResult.failure(Cause.fail(new Error("temporary outage")));
        }
        return AsyncResult.success({ threadId: input.threadId });
      }),
    });

    await expect(executeGuideSend(draft, artifact, state, deps)).rejects.toThrow(
      "temporary outage",
    );
    await executeGuideSend(draft, artifact, state, deps);
    expect(uploads).toHaveLength(2);

    const inlineConfig = makeServerConfig({ attachmentUploads: false });
    const inlineContext = makeContext({ serverConfig: inlineConfig });
    const imgArtifact = makeArtifact({
      id: "img-1",
      title: "Snap",
      kind: "image",
      mime: "image/png",
    });
    const inlineDeps = makeDeps(inlineContext, {
      readArtifactBytes: vi.fn(async () => new Blob(["pngbytes"], { type: "image/png" })),
    });
    await executeGuideSend(
      makeDraft({ id: "draft-inline", includeArtifact: true, artifactId: imgArtifact.id }),
      imgArtifact,
      createGuideSendState(),
      inlineDeps.deps,
    );
    expect(inlineDeps.uploads).toHaveLength(0);
    expect(inlineDeps.calls[0]!.message.attachments[0]).toMatchObject({
      type: "image",
      name: "Snap.png",
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,AA==",
    });
  });

  it("refuses sending when permissions are revoked while reading the artifact", async () => {
    let hasOperateScope = true;
    const baseContext = makeContext();
    const state = createGuideSendState();
    const artifact = makeArtifact({
      id: "art-rev",
      title: "Preview",
      kind: "preview",
      mime: "text/html",
    });
    const { deps, uploads, calls } = makeDeps(baseContext, {
      readGuardContext: () => ({ ...baseContext, hasOperateScope }),
      readArtifactBytes: vi.fn(async () => {
        hasOperateScope = false;
        return new Blob(["<p>hi</p>"], { type: "text/html" });
      }),
    });

    await expect(
      executeGuideSend(
        makeDraft({ id: "draft-rev", includeArtifact: true, artifactId: artifact.id }),
        artifact,
        state,
        deps,
      ),
    ).rejects.toThrow(/cannot create handoff threads/);
    expect(uploads).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});
