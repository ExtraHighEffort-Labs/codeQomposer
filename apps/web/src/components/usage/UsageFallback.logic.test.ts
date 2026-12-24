import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../../providerInstances";
import type { RetryChoice, RunAttempt, RunItem } from "../runs/types";
import type { ConsoleAccount } from "./consoleView";
import {
  buildCountdownParts,
  buildFallbackChoice,
  collectAlternativePairings,
  createStoppedRunAnchor,
  fileBaseName,
  isFallbackChoiceValid,
  pickRecommendedChoice,
  resolveEffectiveSelection,
  resolveEffortDisplayLabel,
  resolveFallbackAccounts,
  resolveFileDiff,
  resolveSavedFileCount,
  resolveStoppedWindowInfo,
} from "./UsageFallback.logic";

const NOW_ISO = "2026-12-18T16:48:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const PAST_ISO = "2026-12-18T16:47:00.000Z";
const RESET_SOON_ISO = "2026-12-18T17:00:00.000Z";
const RESET_LATER_ISO = "2026-12-18T19:30:00.000Z";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");

const WORK_ID = ProviderInstanceId.make("claude_work");
const MAIN_ID = ProviderInstanceId.make("claude_main");
const ALT_ID = ProviderInstanceId.make("claude_alt");
const CODEX_ID = ProviderInstanceId.make("codex_main");
const AG_ID = ProviderInstanceId.make("antigravity_main");

function makeModel(
  slug: string,
  overrides: Partial<ServerProviderModel> = {},
): ServerProviderModel {
  return {
    slug,
    name: slug,
    isCustom: false,
    capabilities: {},
    ...overrides,
  };
}

function makeEntry(input: {
  instanceId: ProviderInstanceId;
  driver?: ProviderDriverKind;
  displayName?: string;
  enabled?: boolean;
  installed?: boolean;
  status?: ServerProvider["status"];
  auth?: ServerProvider["auth"];
  models?: readonly ServerProviderModel[];
  usageLimits?: ServerProvider["usageLimits"];
  continuationGroupKey?: string;
}): ProviderInstanceEntry {
  const snapshot: ServerProvider = {
    instanceId: input.instanceId,
    driver: input.driver ?? CLAUDE_DRIVER,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    enabled: input.enabled ?? true,
    installed: input.installed ?? true,
    version: null,
    status: input.status ?? "ready",
    auth: input.auth ?? { status: "authenticated" },
    checkedAt: NOW_ISO,
    models: input.models ?? [
      makeModel("claude-opus-5-5", {
        name: "Opus 5.5",
        isDefault: true,
        capabilities: {
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "high", label: "High" },
                { id: "max", label: "Max" },
              ],
            },
          ],
        },
      }),
      makeModel("claude-sonnet-4-6", { name: "Sonnet 4.6" }),
    ],
    ...(input.usageLimits ? { usageLimits: input.usageLimits } : {}),
    ...(input.continuationGroupKey
      ? { continuation: { groupKey: input.continuationGroupKey } }
      : {}),
    slashCommands: [],
    skills: [],
  };
  return deriveProviderInstanceEntries([snapshot])[0]!;
}

function makeRunItem(
  entry: ProviderInstanceEntry,
  overrides: {
    limited?: boolean;
    resetAt?: string | null;
    canResume?: boolean;
    runId?: RunId;
    branch?: string | null;
    worktreePath?: string | null;
    modelSlug?: string;
    lastFile?: string | null;
    filesReported?: boolean;
    files?: readonly { path: string; additions: number | null; deletions: number | null }[];
    moreFiles?: number;
    currentNull?: boolean;
  } = {},
): RunItem {
  const environmentId = EnvironmentId.make("env-1");
  const projectId = ProjectId.make("proj-1");
  const threadId = ThreadId.make("thread-1");
  const messageId = MessageId.make("msg-1");
  const runId = overrides.runId ?? RunId.make("run-1");
  const modelSlug = overrides.modelSlug ?? entry.models[0]?.slug ?? "claude-opus-5-5";
  const limited = overrides.limited ?? true;
  const resetAt = overrides.resetAt === undefined ? RESET_SOON_ISO : overrides.resetAt;
  const attempt: RunAttempt = {
    row: {
      run: { threadId, messageId, instanceId: entry.instanceId, model: modelSlug },
      ref: { environmentId, threadId },
      result: {
        runId,
        status: "failed",
        prompt: "Keep total visible on phones",
        answer: "",
        startedAt: PAST_ISO,
        elapsedMs: null,
        inputTokens: null,
        outputTokens: null,
        filesReported: overrides.filesReported ?? true,
        files: overrides.files ?? [
          { path: "src/components/BookingBar.tsx", additions: 38, deletions: 6 },
        ],
        moreFiles: overrides.moreFiles ?? 0,
        checks: [],
      },
      shell: null,
      entry,
      label: entry.displayName,
      agent: entry.displayName,
      model: modelSlug,
      version: null,
    },
    status: limited ? "needs" : "stopped",
    reason: limited ? "Reached usage limit" : "Interrupted",
    limited,
    resetAt,
    canResume: overrides.canResume ?? true,
    checkpointAt: PAST_ISO,
    lastFile:
      overrides.lastFile === undefined ? "src/components/BookingBar.tsx" : overrides.lastFile,
    steps: [],
    pending: [],
  };
  const shell = {
    id: threadId,
    environmentId,
    projectId,
    title: "Mobile booking",
    providerInstanceId: entry.instanceId,
    modelSelection: {
      instanceId: entry.instanceId,
      model: modelSlug,
      options: [{ id: "reasoningEffort", value: "high" }],
    },
    branch: overrides.branch === undefined ? "rooms/claude" : overrides.branch,
    worktreePath: overrides.worktreePath === undefined ? null : overrides.worktreePath,
    latestRun: { runId },
    archivedAt: null,
    deletedAt: null,
  } as unknown as EnvironmentThreadShell;

  return {
    key: "run-key-1",
    shell,
    agent: entry.displayName,
    model: modelSlug,
    entry,
    status: limited ? "needs" : "stopped",
    limited,
    resetAt,
    attempts: overrides.currentNull ? [] : [attempt],
    current: overrides.currentNull ? null : attempt,
    picked: false,
  };
}

function makeProjection(
  sourceInstanceId: ProviderInstanceId,
  supportsHandoff: boolean,
): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: ThreadId.make("thread-1"),
      projectId: ProjectId.make("proj-1"),
      activeProviderThreadId: "pt-1",
      providerInstanceId: sourceInstanceId,
      modelSelection: { instanceId: sourceInstanceId, model: "claude-opus-5-5" },
      historyOrigin: "native",
    },
    runs: [{ id: RunId.make("run-1"), status: "failed" }],
    providerThreads: [
      {
        id: "pt-1",
        appThreadId: ThreadId.make("thread-1"),
        providerInstanceId: sourceInstanceId,
        providerSessionId: "ps-1",
      },
    ],
    providerSessions: [
      {
        id: "ps-1",
        status: "idle",
        capabilities: {
          sessions: { supportsProviderSwitchingViaHandoff: supportsHandoff },
          turns: {
            supportsActiveSteering: false,
            supportsInterrupt: true,
            supportsSteeringByInterruptRestart: false,
          },
        },
      },
    ],
  } as unknown as OrchestrationV2ThreadProjection;
}

describe("UsageFallback.logic", () => {
  it("excludes cross-driver switches and enforces handoff support per continuation group", () => {
    const work = makeEntry({
      instanceId: WORK_ID,
      displayName: "Claude Work",
      continuationGroupKey: "group-a",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 100,
            resetsAt: RESET_SOON_ISO,
          },
        ],
      },
    });
    const main = makeEntry({
      instanceId: MAIN_ID,
      displayName: "Claude Main",
      continuationGroupKey: "group-b",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 32,
            resetsAt: RESET_LATER_ISO,
          },
        ],
      },
    });
    const sameGroup = makeEntry({
      instanceId: ALT_ID,
      displayName: "Claude Backup",
      continuationGroupKey: "group-a",
    });
    const codex = makeEntry({
      instanceId: CODEX_ID,
      driver: CODEX_DRIVER,
      displayName: "Codex Main",
      models: [makeModel("gpt-5", { name: "GPT-5", isDefault: true })],
    });
    const item = makeRunItem(work);
    const entries = [work, main, sameGroup, codex];

    const blockedHandoff = resolveFallbackAccounts(
      item,
      entries,
      makeProjection(WORK_ID, false),
      NOW_MS,
      true,
    );
    expect(blockedHandoff.otherDriverCount).toBe(1);
    expect(blockedHandoff.accounts.map((a) => a.entry.instanceId)).toEqual([
      WORK_ID,
      MAIN_ID,
      ALT_ID,
    ]);
    expect(blockedHandoff.accounts.find((a) => a.entry.instanceId === MAIN_ID)?.selectable).toBe(
      false,
    );
    expect(blockedHandoff.accounts.find((a) => a.entry.instanceId === MAIN_ID)?.reasonCode).toBe(
      "handoff_unsupported",
    );
    expect(blockedHandoff.accounts.find((a) => a.entry.instanceId === ALT_ID)?.selectable).toBe(
      true,
    );

    const allowedHandoff = resolveFallbackAccounts(
      item,
      entries,
      makeProjection(WORK_ID, true),
      NOW_MS,
      true,
    );
    expect(allowedHandoff.accounts.find((a) => a.entry.instanceId === MAIN_ID)?.selectable).toBe(
      true,
    );

    const noResume = resolveFallbackAccounts(
      item,
      entries,
      makeProjection(WORK_ID, true),
      NOW_MS,
      false,
    );
    expect(noResume.accounts.every((account) => !account.selectable)).toBe(true);
  });

  it("blocks Antigravity models that fail send validation", () => {
    const ag = makeEntry({
      instanceId: AG_ID,
      driver: ANTIGRAVITY_DRIVER,
      displayName: "Antigravity",
      models: [makeModel("gemini-pro", { name: "Gemini Pro", isDefault: true })],
    });
    const item = makeRunItem(ag, { limited: false, modelSlug: "gemini-pro" });
    const invalidChoice: RetryChoice = {
      entry: ag,
      selection: { instanceId: AG_ID, model: "missing-model" },
    };
    expect(
      isFallbackChoiceValid({
        item,
        entries: [ag],
        projection: null,
        choice: invalidChoice,
        scope: "run",
        canResume: true,
        canSelect: true,
        nowMs: NOW_MS,
      }),
    ).toBe(false);
  });

  it("picks the eligible alternative with most known remaining room and collects alternative chips", () => {
    const work = makeEntry({
      instanceId: WORK_ID,
      displayName: "Claude Work",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 100,
            resetsAt: RESET_SOON_ISO,
          },
        ],
      },
    });
    const main = makeEntry({
      instanceId: MAIN_ID,
      displayName: "Claude Main",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 32,
            resetsAt: RESET_LATER_ISO,
          },
        ],
      },
    });
    const spare = makeEntry({
      instanceId: ALT_ID,
      displayName: "Claude Spare",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 10,
            resetsAt: RESET_LATER_ISO,
          },
        ],
      },
    });
    const extraIds = ["claude_4", "claude_5", "claude_6"].map((id) =>
      makeEntry({
        instanceId: ProviderInstanceId.make(id),
        displayName: `Claude ${id}`,
      }),
    );
    const entries = [work, main, spare, ...extraIds];
    const item = makeRunItem(work);
    const model = resolveFallbackAccounts(item, entries, null, NOW_MS, true);
    const recommended = pickRecommendedChoice({
      item,
      entries,
      projection: null,
      model,
      canResume: true,
      nowMs: NOW_MS,
    });
    expect(recommended?.account.entry.instanceId).toBe(ALT_ID);
    expect(recommended?.choice.selection.model).toBe("claude-opus-5-5");

    const pinnedChoice = buildFallbackChoice({
      item,
      entries,
      projection: null,
      entry: extraIds[2]!,
      modelSlug: "claude-sonnet-4-6",
      canResume: true,
      nowMs: NOW_MS,
    });
    expect(pinnedChoice).not.toBeNull();

    const alternatives = collectAlternativePairings({
      item,
      entries,
      projection: null,
      model,
      excluded: recommended?.choice ?? null,
      activeChoice: pinnedChoice,
      canResume: true,
      nowMs: NOW_MS,
      maxChips: 2,
    });
    expect(alternatives.chips).toHaveLength(2);
    expect(alternatives.chips[0]?.account.entry.instanceId).toBe(extraIds[2]!.instanceId);
    expect(alternatives.hasMore).toBe(true);
    expect(
      alternatives.all.some(
        (p) =>
          p.account.entry.instanceId === ALT_ID && p.modelOption.model.slug === "claude-opus-5-5",
      ),
    ).toBe(false);
  });

  it("rejects stale anchors, missing chat-scope permission, and newly ineligible accounts", () => {
    const work = makeEntry({
      instanceId: WORK_ID,
      displayName: "Claude Work",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 100,
            resetsAt: RESET_SOON_ISO,
          },
        ],
      },
    });
    const main = makeEntry({
      instanceId: MAIN_ID,
      displayName: "Claude Main",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 32,
            resetsAt: RESET_LATER_ISO,
          },
        ],
      },
    });
    const item = makeRunItem(work);
    const entries = [work, main];
    const model = resolveFallbackAccounts(item, entries, null, NOW_MS, true);
    const recommended = pickRecommendedChoice({
      item,
      entries,
      projection: null,
      model,
      canResume: true,
      nowMs: NOW_MS,
    })!;
    const anchor = createStoppedRunAnchor(item);

    expect(
      isFallbackChoiceValid({
        item,
        entries,
        projection: null,
        choice: recommended.choice,
        scope: "chat",
        canResume: true,
        canSelect: false,
        nowMs: NOW_MS,
        anchor,
      }),
    ).toBe(false);

    const movedRun = makeRunItem(work, { runId: RunId.make("run-2") });
    const staleResult = resolveEffectiveSelection({
      item: movedRun,
      entries,
      projection: null,
      accountsModel: model,
      recommended,
      userChoice: { anchor, mode: "resume", choice: recommended.choice, scope: "run" },
      canResume: true,
      canSelect: true,
      nowMs: NOW_MS,
    });
    expect(staleResult.stale).toBe(true);
    expect(staleResult.mode).toBe("wait");
    expect(staleResult.choice).toBeNull();

    const exhaustedMain = makeEntry({
      instanceId: MAIN_ID,
      displayName: "Claude Main",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "5-hour",
            usedPercent: 100,
            resetsAt: RESET_LATER_ISO,
          },
        ],
      },
    });
    const ineligibleResult = resolveEffectiveSelection({
      item,
      entries: [work, exhaustedMain],
      projection: null,
      accountsModel: resolveFallbackAccounts(item, [work, exhaustedMain], null, NOW_MS, true),
      recommended: null,
      userChoice: { anchor, mode: "resume", choice: recommended.choice, scope: "chat" },
      canResume: true,
      canSelect: false,
      nowMs: NOW_MS,
    });
    expect(ineligibleResult.choiceIneligible).toBe(true);
    expect(ineligibleResult.scope).toBe("run");
  });

  it("reads only reported metadata without fabricating percentages, diffs, or full paths", () => {
    const work = makeEntry({ instanceId: WORK_ID, displayName: "Claude Work" });
    const item = makeRunItem(work, {
      lastFile: "C:\\Users\\demo\\src\\BookingBar.tsx",
      filesReported: false,
      files: [{ path: "C:\\Users\\demo\\src\\BookingBar.tsx", additions: null, deletions: 4 }],
    });

    expect(fileBaseName("C:\\Users\\demo\\src\\BookingBar.tsx")).toBe("BookingBar.tsx");
    expect(resolveFileDiff(item, item.current?.lastFile ?? null)).toBeNull();
    expect(resolveSavedFileCount(item)).toBeNull();
    expect(
      resolveEffortDisplayLabel(work, "claude-opus-5-5", item.shell.modelSelection.options),
    ).toBe("High");

    const consoleAccount: ConsoleAccount = {
      entry: work,
      plan: null,
      billing: "subscription",
      auth: "Signed in",
      windows: [],
      primary: null,
      weekly: null,
      usedPercent: null,
      checkedAt: null,
      stale: false,
      costUsd: null,
    };
    const info = resolveStoppedWindowInfo({
      item,
      originalEntry: work,
      accounts: [consoleAccount],
      nowMs: NOW_MS,
    });
    expect(info.usedPercent).toBeNull();
    expect(info.windowLabel).toBeNull();
    expect(info.elapsed).toBeNull();

    expect(buildCountdownParts(RESET_SOON_ISO, NOW_MS)).toEqual({ kind: "minutes", minutes: 12 });
    expect(buildCountdownParts(PAST_ISO, NOW_MS)).toEqual({ kind: "passed" });
  });
});
