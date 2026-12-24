import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../../providerInstances";
import {
  buildRetryChoice,
  computeKeyTagLetters,
  resolveAccountOptions,
  retryChoiceAvailable,
} from "./runsAccounts.logic";
import type { RetryChoice, RunAttempt, RunItem } from "./types";

const NOW_ISO = "2026-12-18T16:14:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const PAST_ISO = "2026-12-18T15:30:00.000Z";
const FUTURE_ISO = "2026-12-18T17:00:00.000Z";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const WORK_ID = ProviderInstanceId.make("claude_work");
const MAIN_ID = ProviderInstanceId.make("claude_main");
const CODEX_ID = ProviderInstanceId.make("codex_main");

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
  availability?: ServerProvider["availability"];
  auth?: ServerProvider["auth"];
  models?: readonly ServerProviderModel[];
  subProviders?: ServerProvider["subProviders"];
  usageLimits?: ServerProvider["usageLimits"];
  modelsRetained?: boolean;
  unavailableReason?: string;
}): ProviderInstanceEntry {
  const snapshot: ServerProvider = {
    instanceId: input.instanceId,
    driver: input.driver ?? CLAUDE_DRIVER,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    enabled: input.enabled ?? true,
    installed: input.installed ?? true,
    version: null,
    status: input.status ?? "ready",
    ...(input.availability ? { availability: input.availability } : {}),
    ...(input.unavailableReason ? { unavailableReason: input.unavailableReason } : {}),
    auth: input.auth ?? { status: "authenticated" },
    checkedAt: NOW_ISO,
    models: input.models ?? [
      makeModel("claude-opus-4", { name: "Opus 4", isDefault: true }),
      makeModel("claude-sonnet-4", { name: "Sonnet 4" }),
    ],
    ...(input.subProviders ? { subProviders: input.subProviders } : {}),
    ...(input.modelsRetained !== undefined ? { modelsRetained: input.modelsRetained } : {}),
    ...(input.usageLimits ? { usageLimits: input.usageLimits } : {}),
    slashCommands: [],
    skills: [],
  };
  return deriveProviderInstanceEntries([snapshot])[0]!;
}

function makeAttempt(
  entry: ProviderInstanceEntry,
  overrides: Partial<RunAttempt> = {},
): RunAttempt {
  const threadId = ThreadId.make("thread-1");
  const messageId = MessageId.make("msg-1");
  const environmentId = EnvironmentId.make("env-1");
  return {
    row: {
      run: {
        threadId,
        messageId,
        instanceId: entry.instanceId,
        model: entry.models[0]?.slug ?? "claude-opus-4",
      },
      ref: { environmentId, threadId },
      result: {
        runId: RunId.make("run-1"),
        status: "failed",
        prompt: "Build room picker",
        answer: "",
        startedAt: PAST_ISO,
        elapsedMs: null,
        inputTokens: null,
        outputTokens: null,
        filesReported: true,
        files: [],
        moreFiles: 0,
        checks: [],
      },
      shell: null,
      entry,
      label: entry.displayName,
      agent: entry.displayName,
      model: entry.models[0]?.name ?? "Opus 4",
      version: null,
    },
    status: "needs",
    reason: "Plan limit reached",
    limited: false,
    resetAt: null,
    canResume: true,
    checkpointAt: PAST_ISO,
    lastFile: "RoomCard.tsx",
    steps: [],
    pending: [],
    ...overrides,
  };
}

function makeItem(
  entry: ProviderInstanceEntry | undefined,
  overrides: Partial<RunItem> & { attemptOverrides?: Partial<RunAttempt> } = {},
): RunItem {
  const fallbackEntry = entry ?? makeEntry({ instanceId: WORK_ID, displayName: "Claude Work" });
  const attempt =
    overrides.current !== undefined
      ? overrides.current
      : makeAttempt(fallbackEntry, overrides.attemptOverrides);
  const shell = {
    environmentId: EnvironmentId.make("env-1"),
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("proj-1"),
    title: "Choose a room",
    branch: "rooms/claude",
    modelSelection: {
      instanceId: fallbackEntry.instanceId,
      model: fallbackEntry.models[0]?.slug ?? "claude-opus-4",
    },
  } as unknown as EnvironmentThreadShell;

  return {
    key: "env-1:thread-1",
    shell,
    agent: fallbackEntry.displayName,
    model: fallbackEntry.models[0]?.name ?? "Opus 4",
    entry,
    status: "needs",
    limited: false,
    resetAt: null,
    attempts: attempt ? [attempt] : [],
    current: attempt,
    picked: false,
    ...overrides,
  };
}

function setup() {
  const work = makeEntry({
    instanceId: WORK_ID,
    displayName: "Claude Work",
    auth: { status: "authenticated", label: "Team" },
  });
  const main = makeEntry({
    instanceId: MAIN_ID,
    displayName: "Claude Main",
    auth: { status: "authenticated" },
    usageLimits: {
      checkedAt: NOW_ISO,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: 32,
          resetsAt: FUTURE_ISO,
        },
      ],
    },
  });
  const codex = makeEntry({
    instanceId: CODEX_ID,
    driver: CODEX_DRIVER,
    displayName: "Codex Main",
    models: [makeModel("gpt-5", { name: "GPT 5", isDefault: true })],
  });
  return { work, main, codex };
}

describe("retryChoiceAvailable", () => {
  it("rejects cross-driver entries and unknown drivers", () => {
    const { work, codex } = setup();
    const item = makeItem(work);
    const crossDriver: RetryChoice = {
      entry: codex,
      selection: { instanceId: codex.instanceId, model: "gpt-5" },
    };
    expect(retryChoiceAvailable(item, [work, codex], crossDriver, NOW_MS)).toBe(false);

    const unknownDriverItem = makeItem(undefined);
    expect(retryChoiceAvailable(unknownDriverItem, [codex], crossDriver, NOW_MS)).toBe(false);
  });

  it("uses live entries state instead of a stale staged choice snapshot", () => {
    const { work, main } = setup();
    const item = makeItem(work);
    const staged: RetryChoice = {
      entry: main,
      selection: { instanceId: main.instanceId, model: "claude-opus-4" },
    };
    expect(retryChoiceAvailable(item, [work, main], staged, NOW_MS)).toBe(true);

    const disabledMain = makeEntry({
      instanceId: MAIN_ID,
      displayName: "Claude Main",
      enabled: false,
      status: "ready",
    });
    expect(retryChoiceAvailable(item, [work, disabledMain], staged, NOW_MS)).toBe(false);
    expect(retryChoiceAvailable(item, [work], staged, NOW_MS)).toBe(false);
  });

  it("blocks the original instance when limited until a verifiable reset passes", () => {
    const { work, main } = setup();
    const choiceWork: RetryChoice = {
      entry: work,
      selection: { instanceId: work.instanceId, model: "claude-opus-4" },
    };
    const choiceMain: RetryChoice = {
      entry: main,
      selection: { instanceId: main.instanceId, model: "claude-opus-4" },
    };

    const futureReset = makeItem(work, { limited: true, resetAt: FUTURE_ISO });
    expect(retryChoiceAvailable(futureReset, [work, main], choiceWork, NOW_MS)).toBe(false);
    expect(retryChoiceAvailable(futureReset, [work, main], choiceMain, NOW_MS)).toBe(true);

    const missingReset = makeItem(work, { limited: true, resetAt: null });
    expect(retryChoiceAvailable(missingReset, [work, main], choiceWork, NOW_MS)).toBe(false);

    const invalidReset = makeItem(work, { limited: true, resetAt: "not-a-date" });
    expect(retryChoiceAvailable(invalidReset, [work, main], choiceWork, NOW_MS)).toBe(false);

    const currentOnlyLimit = makeItem(work, {
      limited: false,
      resetAt: null,
      attemptOverrides: { limited: true, resetAt: FUTURE_ISO },
    });
    expect(retryChoiceAvailable(currentOnlyLimit, [work, main], choiceWork, NOW_MS)).toBe(false);

    const passedReset = makeItem(work, { limited: true, resetAt: PAST_ISO });
    expect(retryChoiceAvailable(passedReset, [work, main], choiceWork, NOW_MS)).toBe(true);

    const passedItemStillExhaustedLive = makeEntry({
      instanceId: WORK_ID,
      displayName: "Claude Work",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 100,
            resetsAt: FUTURE_ISO,
          },
        ],
      },
    });
    expect(
      retryChoiceAvailable(passedReset, [passedItemStillExhaustedLive, main], choiceWork, NOW_MS),
    ).toBe(false);
  });

  it("enforces health, availability, auth, spend cap, model existence, and sub-provider availability", () => {
    const { work } = setup();
    const item = makeItem(work);

    const checks: readonly [string, ProviderInstanceEntry, string, boolean][] = [
      ["disabled", makeEntry({ instanceId: MAIN_ID, enabled: false }), "claude-opus-4", false],
      [
        "status disabled",
        makeEntry({ instanceId: MAIN_ID, status: "disabled" }),
        "claude-opus-4",
        false,
      ],
      [
        "not installed",
        makeEntry({ instanceId: MAIN_ID, installed: false }),
        "claude-opus-4",
        false,
      ],
      [
        "unavailable",
        makeEntry({ instanceId: MAIN_ID, availability: "unavailable" }),
        "claude-opus-4",
        false,
      ],
      [
        "unauthenticated",
        makeEntry({ instanceId: MAIN_ID, auth: { status: "unauthenticated" } }),
        "claude-opus-4",
        false,
      ],
      [
        "error without retained models",
        makeEntry({ instanceId: MAIN_ID, status: "error", modelsRetained: false }),
        "claude-opus-4",
        false,
      ],
      [
        "error with retained models",
        makeEntry({ instanceId: MAIN_ID, status: "error", modelsRetained: true }),
        "claude-opus-4",
        true,
      ],
      [
        "zero spend cap",
        makeEntry({
          instanceId: MAIN_ID,
          usageLimits: { checkedAt: NOW_ISO, windows: [], zeroSpendCap: true },
        }),
        "claude-opus-4",
        false,
      ],
      ["unknown model", makeEntry({ instanceId: MAIN_ID }), "invented-model", false],
    ];

    for (const [label, candidate, model, expected] of checks) {
      const choice: RetryChoice = {
        entry: candidate,
        selection: { instanceId: candidate.instanceId, model },
      };
      expect(retryChoiceAvailable(item, [work, candidate], choice, NOW_MS), label).toBe(expected);
    }

    const withSubProviders = makeEntry({
      instanceId: MAIN_ID,
      status: "warning",
      subProviders: [{ name: "Gateway" }, { name: "Offline", unavailableReason: "Signed out." }],
      models: [
        makeModel("gateway-model", { subProvider: "Gateway" }),
        makeModel("offline-model", { subProvider: "Offline" }),
        makeModel("missing-backend-model", { subProvider: "Missing" }),
      ],
    });
    expect(
      retryChoiceAvailable(
        item,
        [work, withSubProviders],
        { entry: withSubProviders, selection: { instanceId: MAIN_ID, model: "gateway-model" } },
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      retryChoiceAvailable(
        item,
        [work, withSubProviders],
        { entry: withSubProviders, selection: { instanceId: MAIN_ID, model: "offline-model" } },
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      retryChoiceAvailable(
        item,
        [work, withSubProviders],
        {
          entry: withSubProviders,
          selection: { instanceId: MAIN_ID, model: "missing-backend-model" },
        },
        NOW_MS,
      ),
    ).toBe(false);
  });

  it("rejects non-resumable items, mismatched selection instanceId, and invalid option overrides", () => {
    const { work } = setup();
    const withOptions = makeEntry({
      instanceId: MAIN_ID,
      displayName: "Claude Main",
      models: [
        makeModel("claude-opus-4", {
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                label: "Effort",
                type: "select",
                options: [
                  { id: "low", label: "Low" },
                  { id: "high", label: "High" },
                ],
              },
              { id: "fast", label: "Fast", type: "boolean" },
            ],
          },
        }),
      ],
    });
    const item = makeItem(work);

    expect(
      retryChoiceAvailable(
        makeItem(work, { attemptOverrides: { canResume: false } }),
        [work, withOptions],
        { entry: withOptions, selection: { instanceId: MAIN_ID, model: "claude-opus-4" } },
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      retryChoiceAvailable(
        makeItem(work, { current: null }),
        [work, withOptions],
        { entry: withOptions, selection: { instanceId: MAIN_ID, model: "claude-opus-4" } },
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      retryChoiceAvailable(
        item,
        [work, withOptions],
        { entry: withOptions, selection: { instanceId: WORK_ID, model: "claude-opus-4" } },
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      retryChoiceAvailable(
        item,
        [work, withOptions],
        {
          entry: withOptions,
          selection: {
            instanceId: MAIN_ID,
            model: "claude-opus-4",
            options: [
              { id: "effort", value: "high" },
              { id: "fast", value: true },
            ],
          },
        },
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      retryChoiceAvailable(
        item,
        [work, withOptions],
        {
          entry: withOptions,
          selection: {
            instanceId: MAIN_ID,
            model: "claude-opus-4",
            options: [{ id: "effort", value: "turbo" }],
          },
        },
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      retryChoiceAvailable(
        item,
        [work, withOptions],
        {
          entry: withOptions,
          selection: {
            instanceId: MAIN_ID,
            model: "claude-opus-4",
            options: [{ id: "fast", value: "yes" }],
          },
        },
        NOW_MS,
      ),
    ).toBe(false);
  });
});

describe("resolveAccountOptions and buildRetryChoice", () => {
  it("lists only same-driver accounts, keeps plan labels honest, and preserves model-scoped limits", () => {
    const { work, codex } = setup();
    const opusLimited = makeEntry({
      instanceId: MAIN_ID,
      displayName: "Claude Main",
      usageLimits: {
        checkedAt: NOW_ISO,
        windows: [
          {
            id: "opus_limit",
            kind: "weekly",
            label: "Opus",
            modelIds: ["claude-opus-4"],
            usedPercent: 100,
            resetsAt: FUTURE_ISO,
          },
        ],
      },
    });
    const item = makeItem(work, { limited: true, resetAt: FUTURE_ISO });

    const model = resolveAccountOptions(item, [codex, opusLimited, work], NOW_MS);
    expect(model.accounts.map((account) => account.entry.instanceId)).toEqual([WORK_ID, MAIN_ID]);
    expect(model.accounts[0]?.status).toBe("limited");
    expect(model.accounts[0]?.planLabel).toBe("Team");
    expect(model.accounts[0]?.usedPercent).toBeNull();
    expect(model.accounts[0]?.resetAt).toBe(FUTURE_ISO);
    expect(model.accounts[1]?.selectable).toBe(true);
    expect(model.accounts[1]?.planLabel).toBeNull();
    expect(model.accounts[1]?.hasKnownRoom).toBe(false);
    expect(model.accounts[1]?.models.map((entry) => [entry.model.slug, entry.available])).toEqual([
      ["claude-opus-4", false],
      ["claude-sonnet-4", true],
    ]);

    const built = buildRetryChoice(
      item,
      [codex, opusLimited, work],
      opusLimited,
      undefined,
      null,
      NOW_MS,
    );
    expect(built?.selection).toEqual({ instanceId: MAIN_ID, model: "claude-sonnet-4" });
    for (const slug of ["claude-opus-4", "removed-model"]) {
      expect(
        buildRetryChoice(item, [work, opusLimited], opusLimited, slug, null, NOW_MS),
      ).toBeNull();
    }
  });

  it("reports known room only when usage limits are reported and unexhausted, and computes key tags", () => {
    const { work, main } = setup();
    const tags = computeKeyTagLetters([work, main]);
    expect(tags.get(WORK_ID)).toBe("W");
    expect(tags.get(MAIN_ID)).toBe("M");

    const item = makeItem(work);
    const resolved = resolveAccountOptions(item, [work, main], NOW_MS);
    const workOpt = resolved.accounts.find((account) => account.entry.instanceId === WORK_ID);
    const mainOpt = resolved.accounts.find((account) => account.entry.instanceId === MAIN_ID);
    expect(workOpt?.hasKnownRoom).toBe(false);
    expect(mainOpt?.hasKnownRoom).toBe(true);
    expect(mainOpt?.remainingPercent).toBe(68);
  });

  it.each([{}, null, { optionDescriptors: [] }])(
    "drops undeclared options and rejects stale retries for the same model with capabilities %j",
    (capabilities) => {
      const { work } = setup();
      const item = makeItem(work);
      const model = "claude-opus-4";
      const main = makeEntry({
        instanceId: MAIN_ID,
        models: [makeModel(model, { capabilities })],
      });
      const options = [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ];
      const current = { entry: work, selection: { instanceId: WORK_ID, model, options } };
      const entries = [work, main];
      const staged = buildRetryChoice(item, entries, main, model, current, NOW_MS);
      expect.soft(staged?.selection).toEqual({ instanceId: MAIN_ID, model });
      expect(
        retryChoiceAvailable(
          item,
          entries,
          { entry: main, selection: { instanceId: MAIN_ID, model, options } },
          NOW_MS,
        ),
      ).toBe(false);
    },
  );

  it("filters incompatible options when staging a different model", () => {
    const { work } = setup();
    const main = makeEntry({
      instanceId: MAIN_ID,
      displayName: "Claude Main",
      models: [
        makeModel("claude-sonnet-4", {
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                label: "Effort",
                type: "select",
                options: [{ id: "low", label: "Low" }],
              },
            ],
          },
        }),
      ],
    });
    const item = makeItem(work);
    const currentChoice: RetryChoice = {
      entry: work,
      selection: {
        instanceId: WORK_ID,
        model: "claude-opus-4",
        options: [
          { id: "effort", value: "low" },
          { id: "unsupported", value: true },
        ],
      },
    };
    const staged = buildRetryChoice(
      item,
      [work, main],
      main,
      "claude-sonnet-4",
      currentChoice,
      NOW_MS,
    );
    expect(staged?.selection).toEqual({
      instanceId: MAIN_ID,
      model: "claude-sonnet-4",
      options: [{ id: "effort", value: "low" }],
    });
  });
});
