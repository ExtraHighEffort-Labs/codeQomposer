import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { DraftId, DraftSessionState } from "../../composerDraftStore";
import { mergeEnvironmentSettings } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  resolveConsoleModelState,
  validateConsoleModelApply,
  type ConsoleModelDraftSnapshot,
  type ConsoleModelLogicInput,
} from "./consoleModel.logic";

const ENV_ID = EnvironmentId.make("env-local");
const OTHER_ENV_ID = EnvironmentId.make("env-remote");
const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const DRAFT_ID = "draft-1" as DraftId;
const NOW_MS = Date.parse("2026-12-18T20:00:00.000Z");
const FUTURE_ISO = "2026-12-19T00:00:00.000Z";
const PAST_ISO = "2026-12-18T18:00:00.000Z";

const CODEX_ID = ProviderInstanceId.make("codex");
const CLAUDE_ID = ProviderInstanceId.make("claudeAgent");
const CURSOR_ID = ProviderInstanceId.make("cursor");
const ANTIGRAVITY_ID = ProviderInstanceId.make("antigravity");
const ANTIGRAVITY_ALT_ID = ProviderInstanceId.make("antigravity-work");

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CURSOR_DRIVER = ProviderDriverKind.make("cursor");
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");

const effortModel = (
  slug: string,
  extra: Partial<ServerProviderModel> = {},
): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: {
    optionDescriptors: [
      {
        id: "effort",
        type: "select",
        label: "Effort",
        options: [
          { id: "low", label: "Low" },
          { id: "high", label: "High", isDefault: true },
          { id: "ultrathink", label: "Ultrathink" },
        ],
        promptInjectedValues: ["ultrathink"],
      },
      {
        id: "agent",
        type: "select",
        label: "Agent",
        options: [
          { id: "build", label: "Build", isDefault: true },
          { id: "plan", label: "Plan" },
        ],
      },
      {
        id: "fastMode",
        type: "boolean",
        label: "Fast",
      },
    ],
  },
  ...extra,
});

function makeProvider(
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  models: ReadonlyArray<ServerProviderModel>,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-18T19:55:00.000Z",
    models: [...models],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeDraftSession(overrides: Partial<DraftSessionState> = {}): DraftSessionState {
  return {
    threadId: THREAD_ID,
    environmentId: ENV_ID,
    projectId: PROJECT_ID,
    logicalProjectKey: "repo:project-1",
    createdAt: "2026-12-18T19:00:00.000Z",
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    envMode: "local",
    startFromOrigin: false,
    ...overrides,
  };
}

function makeDraftSnapshot(
  overrides: Partial<ConsoleModelDraftSnapshot> = {},
): ConsoleModelDraftSnapshot {
  return {
    draftSession: null,
    promotedRedirect: null,
    prompt: "",
    modelState: {
      activeProvider: null,
      modelSelectionByProvider: {},
      modelSelectionExplicit: false,
    },
    ...overrides,
  };
}

function makeShell(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Fix bug",
    providerInstanceId: CODEX_ID,
    modelSelection: createModelSelection(CODEX_ID, "gpt-5.4", [{ id: "effort", value: "high" }]),
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    handoff: null,
    linkOrigin: null,
    delegatedFrom: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [CODEX_ID],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: "2026-12-18T19:00:00.000Z",
    updatedAt: "2026-12-18T19:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: {} as EnvironmentThreadShell["source"],
    ...overrides,
  };
}

function makeProjection(input: {
  readonly id?: ThreadId;
  readonly deletedAt?: string | null;
  readonly supportsHandoff?: boolean;
  readonly activeProviderInstanceId?: ProviderInstanceId;
  readonly hasRun?: boolean;
}): OrchestrationV2ThreadProjection {
  const id = input.id ?? THREAD_ID;
  const now = DateTime.makeUnsafe("2026-12-18T19:00:00.000Z");
  const instanceId = input.activeProviderInstanceId ?? CODEX_ID;
  const activeProviderThreadId = input.hasRun ? "pt-1" : null;
  return {
    thread: {
      id,
      projectId: PROJECT_ID,
      title: "Fix bug",
      providerInstanceId: instanceId,
      modelSelection: createModelSelection(instanceId, "gpt-5.4"),
      runtimeMode: "auto",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId,
      lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: input.deletedAt ? DateTime.makeUnsafe(input.deletedAt) : null,
      lastVisitedAt: null,
      createdAt: now,
      updatedAt: now,
      pullRequests: [],
    },
    runs: input.hasRun
      ? [
          {
            id: "run-1",
            threadId: id,
            ordinal: 1,
            status: "completed",
            userMessageId: "msg-1",
            providerThreadId: "pt-1",
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            createdAt: now,
            updatedAt: now,
          },
        ]
      : [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: input.hasRun
      ? [
          {
            id: "ps-1",
            threadId: id,
            providerThreadId: "pt-1",
            providerInstanceId: instanceId,
            status: "idle",
            capabilities: {
              sessions: {
                supportsProviderSwitchingViaHandoff: input.supportsHandoff ?? false,
              },
              turns: {
                supportsSteering: true,
              },
            },
            createdAt: now,
            updatedAt: now,
          },
        ]
      : [],
    providerThreads: input.hasRun
      ? [
          {
            id: "pt-1",
            appThreadId: id,
            providerInstanceId: instanceId,
            status: "idle",
            createdAt: now,
            updatedAt: now,
          },
        ]
      : [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
}

function makeInput(overrides: Partial<ConsoleModelLogicInput> = {}): ConsoleModelLogicInput {
  const providers = [
    makeProvider(CODEX_ID, CODEX_DRIVER, [
      effortModel("gpt-5.4", { isDefault: true }),
      effortModel("gpt-5.5"),
    ]),
    makeProvider(CLAUDE_ID, CLAUDE_DRIVER, [effortModel("claude-sonnet-4", { isDefault: true })]),
  ];
  return {
    environmentId: ENV_ID,
    projectIds: null,
    target: { kind: "server", threadRef: scopeThreadRef(ENV_ID, THREAD_ID) },
    shell: makeShell(),
    projection: null,
    entries: deriveProviderInstanceEntries(providers),
    liveProviders: providers,
    settings: DEFAULT_UNIFIED_SETTINGS,
    hasLiveSettings: true,
    project: { id: PROJECT_ID, workspaceRoot: "C:/repo" },
    draftSnapshot: makeDraftSnapshot({ prompt: "Keep me" }),
    canOperateThread: true,
    multipleModelSelections: null,
    nowMs: NOW_MS,
    ...overrides,
  };
}

describe("resolveConsoleModelState", () => {
  it("requires a new pick for an explicit draft whose provider was removed", () => {
    const work = ProviderInstanceId.make("codex_work");
    const restore = (modelSelectionExplicit: boolean) =>
      resolveConsoleModelState(
        makeInput({
          draftSnapshot: makeDraftSnapshot({
            prompt: "Keep this draft",
            modelState: {
              activeProvider: work,
              modelSelectionByProvider: { [work]: createModelSelection(work, "gpt-5.4") },
              modelSelectionExplicit,
            },
          }),
        }),
      );

    expect(restore(false).selection?.instanceId).toBe(CODEX_ID);
    const restored = restore(true);
    expect(restored.draft).toBe("Keep this draft");
    expect(restored.canSelect).toBe(true);
    expect(restored.selection).toBeNull();
  });

  it("resolves started thread selection over non-explicit seed, and honors explicit draft pick", () => {
    const startedShell = makeShell({ itemCount: 2 });
    const nonExplicit = resolveConsoleModelState(
      makeInput({
        shell: startedShell,
        draftSnapshot: makeDraftSnapshot({
          prompt: "Next turn",
          modelState: {
            activeProvider: CLAUDE_ID,
            modelSelectionByProvider: {
              [CLAUDE_ID]: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
            },
            modelSelectionExplicit: false,
          },
        }),
      }),
    );
    expect(nonExplicit.selection).toMatchObject({ instanceId: CODEX_ID, model: "gpt-5.4" });
    expect(nonExplicit.draft).toBe("Next turn");
    expect(nonExplicit.canSelect).toBe(true);

    const explicitLocked = resolveConsoleModelState(
      makeInput({
        shell: startedShell,
        draftSnapshot: makeDraftSnapshot({
          prompt: "Next turn",
          modelState: {
            activeProvider: CLAUDE_ID,
            modelSelectionByProvider: {
              [CLAUDE_ID]: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
            },
            modelSelectionExplicit: true,
          },
        }),
      }),
    );
    expect(explicitLocked.selection).toMatchObject({ instanceId: CODEX_ID, model: "gpt-5.4" });

    const explicitHandoff = resolveConsoleModelState(
      makeInput({
        shell: startedShell,
        projection: makeProjection({
          hasRun: true,
          supportsHandoff: true,
          activeProviderInstanceId: CODEX_ID,
        }),
        draftSnapshot: makeDraftSnapshot({
          prompt: "Next turn",
          modelState: {
            activeProvider: CLAUDE_ID,
            modelSelectionByProvider: {
              [CLAUDE_ID]: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
            },
            modelSelectionExplicit: true,
          },
        }),
      }),
    );
    expect(explicitHandoff.selection).toMatchObject({
      instanceId: CLAUDE_ID,
      model: "claude-sonnet-4",
    });
  });

  it("applies quota fallback for unstarted draft and client model preferences when server settings are absent", () => {
    const providers = [
      makeProvider(CODEX_ID, CODEX_DRIVER, [effortModel("gpt-5.4", { isDefault: true })], {
        usageLimits: {
          checkedAt: "2026-12-18T19:59:00.000Z",
          windows: [
            { id: "primary", kind: "session", label: "5h", usedPercent: 100, resetsAt: FUTURE_ISO },
          ],
        },
      }),
      makeProvider(CLAUDE_ID, CLAUDE_DRIVER, [
        effortModel("claude-sonnet-4", { isDefault: true }),
        effortModel("claude-opus-4"),
      ]),
    ];
    const settings = mergeEnvironmentSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        defaultModelSelection: createModelSelection(CODEX_ID, "gpt-5.4"),
        fallbackModelSelection: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
        providerModelPreferences: null,
      },
      {
        ...DEFAULT_CLIENT_SETTINGS,
        providerModelPreferences: {
          [CLAUDE_ID]: { hiddenModels: ["claude-opus-4"], modelOrder: [] },
        },
      },
    );
    const state = resolveConsoleModelState(
      makeInput({
        target: { kind: "draft", draftId: DRAFT_ID },
        shell: null,
        entries: deriveProviderInstanceEntries(providers),
        liveProviders: providers,
        settings,
        draftSnapshot: makeDraftSnapshot({
          draftSession: makeDraftSession(),
          prompt: "Hello draft",
        }),
      }),
    );
    expect(state.selection).toMatchObject({ instanceId: CLAUDE_ID, model: "claude-sonnet-4" });
    expect(state.draft).toBe("Hello draft");

    const hiddenApply = validateConsoleModelApply({
      ...makeInput({
        target: { kind: "draft", draftId: DRAFT_ID },
        shell: null,
        entries: deriveProviderInstanceEntries(providers),
        liveProviders: providers,
        settings,
        draftSnapshot: makeDraftSnapshot({ draftSession: makeDraftSession() }),
      }),
      selection: createModelSelection(CLAUDE_ID, "claude-opus-4"),
    });
    expect(hiddenApply.ok).toBe(false);
    if (!hiddenApply.ok) expect(hiddenApply.message).toMatch(/hidden/i);
  });

  it("offers the workspace cwd's models, keeps the thread's model and preserves no-selection as null", () => {
    const cwdProvider = makeProvider(CODEX_ID, CODEX_DRIVER, [effortModel("gpt-5.4")], {
      workspaceSnapshots: [
        {
          cwd: "C:/repo/wt",
          checkedAt: "2026-12-18T19:59:00.000Z",
          models: [effortModel("workspace-model", { isDefault: true })],
          skills: [],
          slashCommands: [],
        },
      ],
    });
    const state = resolveConsoleModelState(
      makeInput({
        shell: makeShell({ worktreePath: "C:/repo/wt" }),
        entries: deriveProviderInstanceEntries([cwdProvider]),
        liveProviders: [cwdProvider],
      }),
    );
    expect(state.entries.map((entry) => entry.models.map((model) => model.slug))).toEqual([
      ["workspace-model"],
    ]);
    expect(state.selection).toMatchObject({ instanceId: CODEX_ID, model: "gpt-5.4" });

    const empty = resolveConsoleModelState(makeInput({ entries: [], liveProviders: [] }));
    expect(empty.selection).toBeNull();
    expect(empty.canSelect).toBe(false);
  });

  it.each([
    [
      "no chat",
      { target: null, shell: null, draftSnapshot: makeDraftSnapshot({ prompt: "x" }) },
      "",
    ],
    [
      "cross-env server thread",
      { target: { kind: "server" as const, threadRef: scopeThreadRef(OTHER_ENV_ID, THREAD_ID) } },
      "",
    ],
    [
      "discarded draft",
      {
        target: { kind: "draft" as const, draftId: DRAFT_ID },
        shell: null,
        draftSnapshot: makeDraftSnapshot({ prompt: "stale" }),
      },
      "",
    ],
    ["deleted thread", { shell: makeShell({ deletedAt: "2026-12-18T19:59:00.000Z" }) }, ""],
    ["other project on the same machine", { projectIds: [ProjectId.make("project-2")] }, ""],
    [
      "draft from another checkout",
      {
        projectIds: [ProjectId.make("sibling")],
        target: { kind: "draft" as const, draftId: DRAFT_ID },
        shell: null,
        draftSnapshot: makeDraftSnapshot({ draftSession: makeDraftSession(), prompt: "Keep me" }),
      },
      "",
    ],
    ["no remaining checkout on the selected machine", { projectIds: [] }, ""],
    ["unknown project while loading", { projectIds: [PROJECT_ID], shell: null }, ""],
    [
      "stale shell after a project change",
      {
        projectIds: [PROJECT_ID],
        shell: makeShell({ projectId: ProjectId.make("other") }),
        projection: makeProjection({}),
      },
      "",
    ],
    ["unloaded server thread", { shell: null, projection: null }, "Keep me"],
    [
      "promoting draft without shell",
      {
        target: { kind: "draft" as const, draftId: DRAFT_ID },
        shell: null,
        projection: null,
        draftSnapshot: makeDraftSnapshot({
          draftSession: makeDraftSession({ promotedTo: scopeThreadRef(ENV_ID, THREAD_ID) }),
        }),
      },
      "",
    ],
    ["mismatched shell thread id", { shell: makeShell({ id: ThreadId.make("other-thread") }) }, ""],
  ])("blocks invalid target: %s", (_label, overrides, expectedDraft) => {
    const input = makeInput(overrides);
    const state = resolveConsoleModelState(input);
    expect(state.resolvedTarget.kind).not.toBe("server");
    expect(state.canSelect).toBe(false);
    expect(state.selection).toBeNull();
    expect(state.draft).toBe(expectedDraft);
    const result = validateConsoleModelApply({
      ...input,
      selection: createModelSelection(CODEX_ID, "gpt-5.5"),
    });
    expect(result.ok).toBe(false);
  });

  it("blocks apply without permission or during multiselect while keeping selection visible", () => {
    const noPermission = makeInput({ canOperateThread: false });
    expect(resolveConsoleModelState(noPermission).canSelect).toBe(false);
    expect(resolveConsoleModelState(noPermission).selection).toMatchObject({
      instanceId: CODEX_ID,
      model: "gpt-5.4",
    });
    expect(
      validateConsoleModelApply({
        ...noPermission,
        selection: createModelSelection(CODEX_ID, "gpt-5.5"),
      }).ok,
    ).toBe(false);

    const multiselect = makeInput({
      multipleModelSelections: [
        createModelSelection(CODEX_ID, "gpt-5.4"),
        createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
      ],
    });
    expect(resolveConsoleModelState(multiselect).canSelect).toBe(false);
    expect(resolveConsoleModelState(multiselect).selection).toMatchObject({
      instanceId: CODEX_ID,
      model: "gpt-5.4",
    });
    expect(
      validateConsoleModelApply({
        ...multiselect,
        selection: createModelSelection(CODEX_ID, "gpt-5.5"),
      }).ok,
    ).toBe(false);
  });
});

describe("validateConsoleModelApply", () => {
  it("enforces managed policy, project disable overrides, and account availability", () => {
    const managedPolicy: ManagedPolicySummary = {
      organization: "Acme",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: [CODEX_DRIVER] } },
    };
    const policyBlocked = validateConsoleModelApply({
      ...makeInput({ managedPolicy }),
      selection: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
    });
    expect(policyBlocked.ok).toBe(false);
    if (!policyBlocked.ok) expect(policyBlocked.message).toContain("Acme");

    const projectSettings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      projectSettingsOverrides: {
        [PROJECT_ID]: {
          providerInstances: { [CLAUDE_ID]: { enabled: false } },
        },
      },
    };
    const projectBlocked = validateConsoleModelApply({
      ...makeInput({ settings: projectSettings }),
      selection: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
    });
    expect(projectBlocked.ok).toBe(false);
    if (!projectBlocked.ok) expect(projectBlocked.message).toMatch(/project/i);

    const fallbackProjectBlocked = validateConsoleModelApply({
      ...makeInput({ settings: projectSettings, hasLiveSettings: false, liveProviders: undefined }),
      selection: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
    });
    expect(fallbackProjectBlocked.ok).toBe(false);

    const unauth = makeProvider(CLAUDE_ID, CLAUDE_DRIVER, [effortModel("claude-sonnet-4")], {
      auth: { status: "unauthenticated" },
    });
    const unauthBlocked = validateConsoleModelApply({
      ...makeInput({
        entries: deriveProviderInstanceEntries([
          makeProvider(CODEX_ID, CODEX_DRIVER, [effortModel("gpt-5.4")]),
          unauth,
        ]),
        liveProviders: [makeProvider(CODEX_ID, CODEX_DRIVER, [effortModel("gpt-5.4")]), unauth],
      }),
      selection: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
    });
    expect(unauthBlocked.ok).toBe(false);
  });

  it("enforces started-thread locks, handoff support, and Antigravity exact-instance lock", () => {
    const lockedProjection = makeProjection({
      hasRun: true,
      supportsHandoff: false,
      activeProviderInstanceId: CODEX_ID,
    });
    const blockedSwitch = validateConsoleModelApply({
      ...makeInput({ projection: lockedProjection }),
      selection: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
    });
    expect(blockedSwitch.ok).toBe(false);

    const handoffProjection = makeProjection({
      hasRun: true,
      supportsHandoff: true,
      activeProviderInstanceId: CODEX_ID,
    });
    const allowedSwitch = validateConsoleModelApply({
      ...makeInput({ projection: handoffProjection }),
      selection: createModelSelection(CLAUDE_ID, "claude-sonnet-4"),
    });
    expect(allowedSwitch.ok).toBe(true);

    const antiProviders = [
      makeProvider(ANTIGRAVITY_ID, ANTIGRAVITY_DRIVER, [effortModel("gemini-3")]),
      makeProvider(ANTIGRAVITY_ALT_ID, ANTIGRAVITY_DRIVER, [effortModel("gemini-3")]),
    ];
    const antiBlocked = validateConsoleModelApply({
      ...makeInput({
        shell: makeShell({
          itemCount: 1,
          providerInstanceId: ANTIGRAVITY_ID,
          modelSelection: createModelSelection(ANTIGRAVITY_ID, "gemini-3"),
          runtime: {
            status: "idle",
            activeRunId: null,
            providerName: "antigravity",
            providerInstanceId: ANTIGRAVITY_ID,
          } as EnvironmentThreadShell["runtime"],
        }),
        entries: deriveProviderInstanceEntries(antiProviders),
        liveProviders: antiProviders,
      }),
      selection: createModelSelection(ANTIGRAVITY_ALT_ID, "gemini-3"),
    });
    expect(antiBlocked.ok).toBe(false);
  });

  it("rejects stale catalog models, unavailable sub-providers, invalid options, and preserves valid same-model options", () => {
    const cursorProvider = makeProvider(
      CURSOR_ID,
      CURSOR_DRIVER,
      [
        effortModel("live-model", { name: "old-name", aliases: ["old-alias"] }),
        effortModel("down-sub-model", { subProvider: "down-backend" }),
      ],
      {
        subProviders: [{ name: "down-backend", unavailableReason: "Backend signed out." }],
      },
    );
    const cursorSettings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        ...DEFAULT_UNIFIED_SETTINGS.providerInstances,
        [CURSOR_ID]: { driver: CURSOR_DRIVER, enabled: true },
      },
    };
    const base = makeInput({
      shell: makeShell({
        providerInstanceId: CURSOR_ID,
        modelSelection: createModelSelection(CURSOR_ID, "live-model", [
          { id: "effort", value: "low" },
          { id: "retired", value: "old" },
        ]),
      }),
      entries: deriveProviderInstanceEntries([cursorProvider]),
      liveProviders: [cursorProvider],
      settings: cursorSettings,
    });

    for (const staleId of ["removed-model", "old-name", "old-alias"]) {
      const result = validateConsoleModelApply({
        ...base,
        selection: createModelSelection(CURSOR_ID, staleId),
      });
      expect.soft(result.ok).toBe(false);
    }

    const subBlocked = validateConsoleModelApply({
      ...base,
      selection: createModelSelection(CURSOR_ID, "down-sub-model"),
    });
    expect(subBlocked).toEqual({ ok: false, message: "Backend signed out." });

    for (const badOptions of [
      [{ id: "effort", value: "unknown" }],
      [{ id: "effort", value: "ultrathink" }],
      [{ id: "agent", value: "plan" }],
      [{ id: "fastMode", value: "yes" }],
      [
        { id: "effort", value: "low" },
        { id: "effort", value: "high" },
      ],
    ] as ModelSelection["options"][]) {
      expect(
        validateConsoleModelApply({
          ...base,
          selection: createModelSelection(CURSOR_ID, "live-model", badOptions),
        }).ok,
      ).toBe(false);
    }

    const repick = validateConsoleModelApply({
      ...base,
      selection: { instanceId: CURSOR_ID, model: "live-model" },
    });
    expect(repick).toEqual({
      ok: true,
      draftTarget: scopeThreadRef(ENV_ID, THREAD_ID),
      selection: createModelSelection(CURSOR_ID, "live-model", [{ id: "effort", value: "low" }]),
    });

    const cleared = validateConsoleModelApply({
      ...base,
      selection: { instanceId: CURSOR_ID, model: "live-model", options: [] },
    });
    expect(cleared).toEqual({
      ok: true,
      draftTarget: scopeThreadRef(ENV_ID, THREAD_ID),
      selection: { instanceId: CURSOR_ID, model: "live-model" },
    });
  });

  it("enforces quota exhaustion and zeroSpendCap while allowing reset windows and unaffected pools", () => {
    const cursorProvider = makeProvider(
      CURSOR_ID,
      CURSOR_DRIVER,
      [effortModel("auto"), effortModel("claude-sonnet-4")],
      {
        usageLimits: {
          checkedAt: "2026-12-18T19:59:00.000Z",
          windows: [
            {
              id: "apiPercentUsed",
              kind: "monthly",
              label: "Other Models",
              usedPercent: 100,
              resetsAt: FUTURE_ISO,
            },
            {
              id: "autoPercentUsed",
              kind: "monthly",
              label: "Cursor Models",
              usedPercent: 100,
              resetsAt: PAST_ISO,
            },
          ],
        },
      },
    );
    const zeroSpend = makeProvider(CODEX_ID, CODEX_DRIVER, [effortModel("gpt-5.4")], {
      usageLimits: {
        checkedAt: "2026-12-18T19:59:00.000Z",
        zeroSpendCap: true,
        windows: [],
      },
    });
    const cursorSettings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        ...DEFAULT_UNIFIED_SETTINGS.providerInstances,
        [CURSOR_ID]: { driver: CURSOR_DRIVER, enabled: true },
      },
    };
    const base = makeInput({
      entries: deriveProviderInstanceEntries([cursorProvider, zeroSpend]),
      liveProviders: [cursorProvider, zeroSpend],
      settings: cursorSettings,
    });
    expect(
      validateConsoleModelApply({
        ...base,
        selection: createModelSelection(CURSOR_ID, "claude-sonnet-4"),
      }).ok,
    ).toBe(false);
    expect(
      validateConsoleModelApply({
        ...base,
        selection: createModelSelection(CURSOR_ID, "auto"),
      }).ok,
    ).toBe(true);
    expect(
      validateConsoleModelApply({
        ...base,
        selection: createModelSelection(CODEX_ID, "gpt-5.4"),
      }).ok,
    ).toBe(false);
  });

  it("resolves promoted draft redirects to the live server thread ref", () => {
    const promotedRef = scopeThreadRef(ENV_ID, THREAD_ID);
    const result = validateConsoleModelApply({
      ...makeInput({
        projectIds: [PROJECT_ID],
        target: { kind: "draft", draftId: DRAFT_ID },
        shell: makeShell(),
        draftSnapshot: makeDraftSnapshot({ promotedRedirect: promotedRef }),
      }),
      selection: createModelSelection(CODEX_ID, "gpt-5.5"),
    });
    expect(result).toEqual({
      ok: true,
      draftTarget: promotedRef,
      selection: createModelSelection(CODEX_ID, "gpt-5.5"),
    });
    expect(scopedThreadKey(promotedRef)).toBe(`${ENV_ID}:${THREAD_ID}`);
  });
});
