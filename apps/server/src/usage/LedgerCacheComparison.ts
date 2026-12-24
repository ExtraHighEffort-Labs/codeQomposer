import type {
  UsageReportStatus,
  UsageRequestKind,
  UsageTotals,
  WorkflowUsage,
} from "@t3tools/contracts";

export type UsageSourceKind = "provider_reported" | "controlled_simulated" | "none";

export type ComparisonOriginKey =
  | "application"
  | "providerNative"
  | "localControl"
  | "unattributed_v2";

export interface ComparisonHarnessFacts {
  readonly processLaunches: {
    readonly total?: number | null | undefined;
    readonly reusedTurns?: number | null | undefined;
    readonly byReason?: Readonly<Record<string, number>> | undefined;
    readonly note?: string | undefined;
  };
  readonly fixedPrefixBytes: {
    readonly systemPromptAppendBytes?: number | null | undefined;
    readonly developerInstructionsBytes?: number | null | undefined;
    readonly mcpToolSchemaBytes?: number | null | undefined;
    readonly totalBytes?: number | null | undefined;
  };
  readonly inputAttribution: {
    readonly applicationRequests?: number | null | undefined;
    readonly providerNativeTurns?: number | null | undefined;
    readonly localControlCommands?: number | null | undefined;
    readonly serverSteers?: number | null | undefined;
    readonly taskTextChars?: number | null | undefined;
  };
  readonly scriptedQueryOpens?:
    | {
        readonly total?: number | null | undefined;
        readonly sourcePath?: string | null | undefined;
        readonly note?: string | undefined;
      }
    | undefined;
}

export interface LegacyWorkflowUsageRequestV2 {
  readonly id: string;
  readonly kind: UsageRequestKind;
  readonly operation: string;
  readonly provider?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly usageStatus: UsageReportStatus;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly outputTokens: number | null;
  readonly delivery?: { readonly chars?: number; readonly restoreChars?: number | null } | null;
}

export interface LegacyWorkflowUsageV2 {
  readonly version: 2;
  readonly threadId?: string | null | undefined;
  readonly generatedAt: string;
  readonly wallClockMs: number | null;
  readonly workflow?: Partial<UsageTotals> | undefined;
  readonly requests: ReadonlyArray<LegacyWorkflowUsageRequestV2>;
}

export interface ComparisonRunInput {
  readonly runId: string;
  readonly arm: string;
  readonly pairId?: string | null | undefined;
  readonly label?: string | undefined;
  readonly provider?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly workload?: string | null | undefined;
  readonly usageSource: UsageSourceKind;
  readonly workflowUsage: WorkflowUsage | LegacyWorkflowUsageV2 | null;
  readonly harnessFacts: ComparisonHarnessFacts;
}

export interface ComparisonInput {
  readonly title: string;
  readonly generatedAt?: string | undefined;
  readonly runs: ReadonlyArray<ComparisonRunInput>;
}

export interface ComparisonCounter {
  readonly total: number | null;
  readonly reported: number;
  readonly missing: number;
  readonly zeroCount: number;
  readonly status: "reported" | "partial" | "not_reported" | "protocol_default";
  readonly formatted: string;
}

export interface ComparisonCounterGroup {
  readonly inputTokens: ComparisonCounter;
  readonly cacheRead: ComparisonCounter;
  readonly cacheWrite: ComparisonCounter;
  readonly outputTokens: ComparisonCounter;
}

export interface ComparisonRunUsageSummary {
  readonly runId: string;
  readonly arm: string;
  readonly pairId: string | null;
  readonly label: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly workload: string | null;
  readonly usageSource: UsageSourceKind;
  readonly simulated: boolean;
  readonly schemaVersion: 2 | 3 | null;
  readonly requestCount: number;
  readonly byOrigin: Readonly<Record<ComparisonOriginKey, number>>;
  readonly statusCounts: Readonly<Record<UsageReportStatus, number>>;
  readonly totals: ComparisonCounterGroup;
  readonly byKind: Readonly<
    Record<UsageRequestKind, ComparisonCounterGroup & { readonly requests: number }>
  >;
  readonly notes: ReadonlyArray<string>;
}

export interface ComparisonLiveUsagePair {
  readonly pairId: string;
  readonly beforeRunId: string;
  readonly afterRunId: string;
  readonly inputTokensDelta: number | null;
  readonly cacheReadDelta: number | null;
  readonly cacheWriteDelta: number | null;
  readonly outputTokensDelta: number | null;
  readonly notes: ReadonlyArray<string>;
}

export interface ComparisonHarnessFactsPair {
  readonly pairId: string;
  readonly beforeRunId: string;
  readonly afterRunId: string;
  readonly beforeArm: string;
  readonly afterArm: string;
  readonly processLaunchDelta: number | null;
  readonly reusedTurnsDelta: number | null;
  readonly fixedPrefixBytesDelta: number | null;
  readonly taskTextCharsDelta: number | null;
  readonly applicationRequestsDelta: number | null;
}

export interface ComparisonExcludedPair {
  readonly pairId: string;
  readonly runIds: ReadonlyArray<string>;
  readonly arms: ReadonlyArray<string>;
  readonly reasons: ReadonlyArray<string>;
}

export interface ComparisonUnpairedRun {
  readonly runId: string;
  readonly arm: string;
  readonly usageSource: UsageSourceKind;
}

export interface ComparisonSavingsPairReason {
  readonly pairId: string;
  readonly eligible: boolean;
  readonly meetsCriteria: boolean;
  readonly reason: string;
}

export interface ComparisonReport {
  readonly title: string;
  readonly generatedAt: string | null;
  readonly providerReportedUsage: {
    readonly runs: ReadonlyArray<ComparisonRunUsageSummary>;
    readonly simulatedNotice: string | null;
    readonly codexCacheCreationNote: string | null;
    readonly livePairs: ReadonlyArray<ComparisonLiveUsagePair>;
  };
  readonly observedHarnessFacts: {
    readonly runs: ReadonlyArray<{
      readonly runId: string;
      readonly arm: string;
      readonly pairId: string | null;
      readonly workload: string | null;
      readonly harnessFacts: ComparisonHarnessFacts;
    }>;
    readonly pairs: ReadonlyArray<ComparisonHarnessFactsPair>;
  };
  readonly excludedPairs: ReadonlyArray<ComparisonExcludedPair>;
  readonly unpairedRuns: ReadonlyArray<ComparisonUnpairedRun>;
  readonly providerSavings: {
    readonly status: "unmeasured" | "not_claimed" | "measured_no_claim" | "measured_paired";
    readonly claimable: boolean;
    readonly reason: string;
    readonly liveComparablePairs: number;
    readonly claimEligiblePairs: number;
    readonly pairReasons: ReadonlyArray<ComparisonSavingsPairReason>;
  };
  readonly openQuestions: ReadonlyArray<string>;
}

interface NormalizedRequest {
  readonly kind: UsageRequestKind;
  readonly origin: ComparisonOriginKey;
  readonly provider: string | null;
  readonly model: string | null;
  readonly usageStatus: UsageReportStatus;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly outputTokens: number | null;
}

interface EvaluatedRun {
  readonly run: ComparisonRunInput;
  readonly schemaVersion: 2 | 3 | null;
  readonly requests: ReadonlyArray<NormalizedRequest>;
  readonly summary: ComparisonRunUsageSummary;
}

const REQUEST_KINDS: ReadonlyArray<UsageRequestKind> = [
  "planning",
  "implementation",
  "review",
  "helper",
  "conversation",
];

const BEFORE_ARMS = new Set(["before", "everyTask", "baseline"]);
const AFTER_ARMS = new Set(["after", "oncePerContext", "optimized"]);

const CODEX_CACHE_WRITE_ANNOTATION =
  "reported 0 by the Codex protocol (cacheWriteInputTokens defaults to 0): not a measurement of cache creation";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmptyStringOrNull = (value: string | null | undefined): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

export const isCodexProvider = (provider: string | null | undefined): boolean =>
  typeof provider === "string" && /codex/i.test(provider);

function finiteNonNegativeOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

function exactNumberDelta(
  after: number | null | undefined,
  before: number | null | undefined,
): number | null {
  const afterVal = finiteNonNegativeOrNull(after);
  const beforeVal = finiteNonNegativeOrNull(before);
  return afterVal !== null && beforeVal !== null ? afterVal - beforeVal : null;
}

function normalizeWorkflowUsageReadOnly(usage: WorkflowUsage | LegacyWorkflowUsageV2 | null): {
  readonly schemaVersion: 2 | 3 | null;
  readonly requests: ReadonlyArray<NormalizedRequest>;
} {
  if (usage === null) {
    return { schemaVersion: null, requests: [] };
  }
  const schemaVersion: 2 | 3 = usage.version === 2 ? 2 : 3;
  const requests = usage.requests.map((req): NormalizedRequest => {
    const origin: ComparisonOriginKey =
      schemaVersion === 2
        ? "unattributed_v2"
        : "origin" in req &&
            (req.origin === "application" ||
              req.origin === "providerNative" ||
              req.origin === "localControl")
          ? req.origin
          : "unattributed_v2";
    return {
      kind: req.kind,
      origin,
      provider: nonEmptyStringOrNull(req.provider),
      model: nonEmptyStringOrNull(req.model),
      usageStatus: req.usageStatus,
      inputTokens: finiteNonNegativeOrNull(req.inputTokens),
      cachedInputTokens: finiteNonNegativeOrNull(req.cachedInputTokens),
      cacheWriteTokens: finiteNonNegativeOrNull(req.cacheWriteTokens),
      outputTokens: finiteNonNegativeOrNull(req.outputTokens),
    };
  });
  return { schemaVersion, requests };
}

function computeCounter(
  requests: ReadonlyArray<NormalizedRequest>,
  field: "inputTokens" | "cachedInputTokens" | "cacheWriteTokens" | "outputTokens",
): ComparisonCounter {
  const values = requests.map((req) => (req.usageStatus === "pending" ? null : req[field]));
  const reported = values.filter((value): value is number => value !== null);
  const missing = values.length - reported.length;
  const zeroCount = reported.filter((value) => value === 0).length;
  if (reported.length === 0) {
    return {
      total: null,
      reported: 0,
      missing,
      zeroCount: 0,
      status: "not_reported",
      formatted: "not reported",
    };
  }
  const total = reported.reduce((sum, value) => sum + value, 0);
  const partialInputLowerBound =
    field === "inputTokens" && requests.some((req) => req.usageStatus === "partial");
  const isPartial = missing > 0 || partialInputLowerBound;
  return {
    total,
    reported: reported.length,
    missing,
    zeroCount,
    status: isPartial ? "partial" : "reported",
    formatted: isPartial ? `${total}+` : `${total}`,
  };
}

function withCodexProtocolDefaultCacheWrite(
  group: ComparisonCounterGroup,
  isLiveCodexRun: boolean,
): ComparisonCounterGroup {
  if (!isLiveCodexRun || group.cacheWrite.reported === 0 || group.cacheWrite.total !== 0) {
    return group;
  }
  return {
    ...group,
    cacheWrite: {
      ...group.cacheWrite,
      status: "protocol_default",
      formatted:
        group.cacheWrite.missing > 0 ? "0+ (protocol default, partial)" : "0 (protocol default)",
    },
  };
}

function computeCounterGroup(
  requests: ReadonlyArray<NormalizedRequest>,
  isLiveCodexRun: boolean,
): ComparisonCounterGroup {
  const group: ComparisonCounterGroup = {
    inputTokens: computeCounter(requests, "inputTokens"),
    cacheRead: computeCounter(requests, "cachedInputTokens"),
    cacheWrite: computeCounter(requests, "cacheWriteTokens"),
    outputTokens: computeCounter(requests, "outputTokens"),
  };
  return withCodexProtocolDefaultCacheWrite(group, isLiveCodexRun);
}

function exactDelta(after: ComparisonCounter, before: ComparisonCounter): number | null {
  if (after.status !== "reported" || before.status !== "reported") return null;
  if (after.total === null || before.total === null) return null;
  return after.total - before.total;
}

function checkRunIdentityDimension(
  runValue: string | null,
  requests: ReadonlyArray<NormalizedRequest>,
  dimension: "provider" | "model",
): {
  readonly resolved: string | null;
  readonly unknown: boolean;
  readonly mixed: boolean;
} {
  let unknown = runValue === null;
  const distinctReqValues = new Set<string>();
  for (const req of requests) {
    const val = req[dimension];
    if (val === null) {
      unknown = true;
    } else {
      distinctReqValues.add(val);
    }
  }
  const mixed =
    distinctReqValues.size > 1 ||
    (runValue !== null && [...distinctReqValues].some((val) => val !== runValue));
  return {
    resolved: runValue,
    unknown,
    mixed,
  };
}

function checkPairCompatibility(before: EvaluatedRun, after: EvaluatedRun): ReadonlyArray<string> {
  const reasons = new Set<string>();

  const beforeProvider = checkRunIdentityDimension(
    nonEmptyStringOrNull(before.run.provider),
    before.requests,
    "provider",
  );
  const afterProvider = checkRunIdentityDimension(
    nonEmptyStringOrNull(after.run.provider),
    after.requests,
    "provider",
  );
  if (beforeProvider.unknown || afterProvider.unknown) {
    reasons.add("provider-unknown");
  }
  if (beforeProvider.mixed || afterProvider.mixed) {
    reasons.add("provider-mixed");
  }
  if (
    beforeProvider.resolved !== null &&
    afterProvider.resolved !== null &&
    beforeProvider.resolved !== afterProvider.resolved
  ) {
    reasons.add("provider-mismatch");
  }

  const beforeModel = checkRunIdentityDimension(
    nonEmptyStringOrNull(before.run.model),
    before.requests,
    "model",
  );
  const afterModel = checkRunIdentityDimension(
    nonEmptyStringOrNull(after.run.model),
    after.requests,
    "model",
  );
  if (beforeModel.unknown || afterModel.unknown) {
    reasons.add("model-unknown");
  }
  if (beforeModel.mixed || afterModel.mixed) {
    reasons.add("model-mixed");
  }
  if (
    beforeModel.resolved !== null &&
    afterModel.resolved !== null &&
    beforeModel.resolved !== afterModel.resolved
  ) {
    reasons.add("model-mismatch");
  }

  const beforeKinds = new Set(before.requests.map((req) => req.kind));
  const afterKinds = new Set(after.requests.map((req) => req.kind));
  if (
    beforeKinds.size !== afterKinds.size ||
    [...beforeKinds].some((kind) => !afterKinds.has(kind))
  ) {
    reasons.add("role-mismatch");
  }

  const beforeWorkload = nonEmptyStringOrNull(before.run.workload);
  const afterWorkload = nonEmptyStringOrNull(after.run.workload);
  if (beforeWorkload === null || afterWorkload === null) {
    reasons.add("workload-unknown");
  } else if (beforeWorkload !== afterWorkload) {
    reasons.add("workload-mismatch");
  }

  if (before.run.usageSource !== after.run.usageSource) {
    reasons.add("source-mismatch");
  }

  return [...reasons];
}

function assertUniqueRunIds(runs: ReadonlyArray<{ readonly runId: string }>): void {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  const recorded = new Set<string>();
  for (const run of runs) {
    if (seen.has(run.runId)) {
      if (!recorded.has(run.runId)) {
        recorded.add(run.runId);
        duplicates.push(run.runId);
      }
    } else {
      seen.add(run.runId);
    }
  }
  if (duplicates.length > 0) {
    throw new Error(
      `Duplicate runId(s) in comparison input: ${duplicates.join(", ")}. Each run must have a unique runId.`,
    );
  }
}

function assertOptionalFiniteNumber(value: unknown, fieldPath: string): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${fieldPath} must be a non-negative finite number, null, or omitted.`);
  }
}

export function decodeComparisonInput(raw: unknown): ComparisonInput {
  if (!isRecord(raw) || typeof raw.title !== "string" || !Array.isArray(raw.runs)) {
    throw new Error("ComparisonInput requires a string title and a runs array.");
  }
  for (const [index, run] of raw.runs.entries()) {
    if (!isRecord(run)) throw new Error(`ComparisonInput.runs[${index}] must be an object.`);
    if (typeof run.runId !== "string" || typeof run.arm !== "string") {
      throw new Error(`ComparisonInput.runs[${index}] requires string runId and arm.`);
    }
    if (run.workload !== undefined && run.workload !== null && typeof run.workload !== "string") {
      throw new Error(
        `ComparisonInput.runs[${index}].workload must be a string, null, or omitted.`,
      );
    }
    if (
      run.usageSource !== "provider_reported" &&
      run.usageSource !== "controlled_simulated" &&
      run.usageSource !== "none"
    ) {
      throw new Error(
        `ComparisonInput.runs[${index}].usageSource must be provider_reported | controlled_simulated | none.`,
      );
    }
    if (!isRecord(run.harnessFacts)) {
      throw new Error(`ComparisonInput.runs[${index}].harnessFacts must be an object.`);
    }
    const hf = run.harnessFacts;
    if (!isRecord(hf.processLaunches)) {
      throw new Error(
        `ComparisonInput.runs[${index}].harnessFacts.processLaunches must be an object.`,
      );
    }
    assertOptionalFiniteNumber(
      hf.processLaunches.total,
      `ComparisonInput.runs[${index}].harnessFacts.processLaunches.total`,
    );
    assertOptionalFiniteNumber(
      hf.processLaunches.reusedTurns,
      `ComparisonInput.runs[${index}].harnessFacts.processLaunches.reusedTurns`,
    );
    if (!isRecord(hf.fixedPrefixBytes)) {
      throw new Error(
        `ComparisonInput.runs[${index}].harnessFacts.fixedPrefixBytes must be an object.`,
      );
    }
    assertOptionalFiniteNumber(
      hf.fixedPrefixBytes.totalBytes,
      `ComparisonInput.runs[${index}].harnessFacts.fixedPrefixBytes.totalBytes`,
    );
    if (!isRecord(hf.inputAttribution)) {
      throw new Error(
        `ComparisonInput.runs[${index}].harnessFacts.inputAttribution must be an object.`,
      );
    }
    assertOptionalFiniteNumber(
      hf.inputAttribution.applicationRequests,
      `ComparisonInput.runs[${index}].harnessFacts.inputAttribution.applicationRequests`,
    );
    assertOptionalFiniteNumber(
      hf.inputAttribution.providerNativeTurns,
      `ComparisonInput.runs[${index}].harnessFacts.inputAttribution.providerNativeTurns`,
    );
    assertOptionalFiniteNumber(
      hf.inputAttribution.localControlCommands,
      `ComparisonInput.runs[${index}].harnessFacts.inputAttribution.localControlCommands`,
    );
    assertOptionalFiniteNumber(
      hf.inputAttribution.serverSteers,
      `ComparisonInput.runs[${index}].harnessFacts.inputAttribution.serverSteers`,
    );
    assertOptionalFiniteNumber(
      hf.inputAttribution.taskTextChars,
      `ComparisonInput.runs[${index}].harnessFacts.inputAttribution.taskTextChars`,
    );
  }
  assertUniqueRunIds(raw.runs as ReadonlyArray<{ readonly runId: string }>);
  return raw as unknown as ComparisonInput;
}

export function compareLedgerCacheRuns(input: ComparisonInput): ComparisonReport {
  assertUniqueRunIds(input.runs);
  let codexZeroWriteRequests = 0;
  let codexTotalRequests = 0;
  let anySimulatedRun = false;

  const evaluatedRuns: EvaluatedRun[] = input.runs.map((run) => {
    const simulated = run.usageSource === "controlled_simulated";
    if (simulated) anySimulatedRun = true;
    const normalized = normalizeWorkflowUsageReadOnly(run.workflowUsage);
    const isLiveCodexRun =
      !simulated &&
      (isCodexProvider(run.provider) ||
        normalized.requests.some((req) => isCodexProvider(req.provider)));

    const byOrigin: Record<ComparisonOriginKey, number> = {
      application: 0,
      providerNative: 0,
      localControl: 0,
      unattributed_v2: 0,
    };
    const statusCounts: Record<UsageReportStatus, number> = {
      complete: 0,
      partial: 0,
      unavailable: 0,
      pending: 0,
    };
    for (const req of normalized.requests) {
      byOrigin[req.origin] += 1;
      statusCounts[req.usageStatus] += 1;
      if (!simulated && isCodexProvider(req.provider)) {
        codexTotalRequests += 1;
        if (req.cacheWriteTokens === 0) codexZeroWriteRequests += 1;
      }
    }

    const totals = computeCounterGroup(normalized.requests, isLiveCodexRun);
    const byKind = Object.fromEntries(
      REQUEST_KINDS.map((kind) => {
        const subset = normalized.requests.filter((req) => req.kind === kind);
        return [kind, { requests: subset.length, ...computeCounterGroup(subset, isLiveCodexRun) }];
      }),
    ) as Record<UsageRequestKind, ComparisonCounterGroup & { readonly requests: number }>;

    const notes: string[] = [];
    if (simulated) {
      notes.push("[SIMULATED] Controlled stand-in usage; never provider evidence.");
    }
    if (run.usageSource === "none" || normalized.schemaVersion === null) {
      notes.push("Provider usage not collected (offline harness measurement only).");
    }
    if (normalized.schemaVersion === 2) {
      notes.push("Normalized read-only from legacy v2 WorkflowUsage (origin=unattributed_v2).");
    }
    if (totals.cacheWrite.status === "protocol_default") {
      notes.push(
        `Codex cache creation ${CODEX_CACHE_WRITE_ANNOTATION} (observed ${totals.cacheWrite.zeroCount}/${totals.cacheWrite.reported} reported requests as 0).`,
      );
    }

    const summary: ComparisonRunUsageSummary = {
      runId: run.runId,
      arm: run.arm,
      pairId: nonEmptyStringOrNull(run.pairId),
      label: run.label ?? null,
      provider: nonEmptyStringOrNull(run.provider),
      model: nonEmptyStringOrNull(run.model),
      workload: nonEmptyStringOrNull(run.workload),
      usageSource: run.usageSource,
      simulated,
      schemaVersion: normalized.schemaVersion,
      requestCount: normalized.requests.length,
      byOrigin,
      statusCounts,
      totals,
      byKind,
      notes,
    };
    return {
      run,
      schemaVersion: normalized.schemaVersion,
      requests: normalized.requests,
      summary,
    };
  });

  const unpairedRuns: ComparisonUnpairedRun[] = [];
  const grouped = new Map<string, EvaluatedRun[]>();
  for (const entry of evaluatedRuns) {
    if (entry.summary.pairId === null) {
      unpairedRuns.push({
        runId: entry.summary.runId,
        arm: entry.summary.arm,
        usageSource: entry.summary.usageSource,
      });
      continue;
    }
    const list = grouped.get(entry.summary.pairId) ?? [];
    list.push(entry);
    grouped.set(entry.summary.pairId, list);
  }

  const excludedPairs: ComparisonExcludedPair[] = [];
  const compatiblePairs: Array<{
    readonly pairId: string;
    readonly before: EvaluatedRun;
    readonly after: EvaluatedRun;
  }> = [];

  for (const [pairId, list] of [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const beforeRuns = list.filter((entry) => BEFORE_ARMS.has(entry.run.arm));
    const afterRuns = list.filter((entry) => AFTER_ARMS.has(entry.run.arm));
    const unknownArmRuns = list.filter(
      (entry) => !BEFORE_ARMS.has(entry.run.arm) && !AFTER_ARMS.has(entry.run.arm),
    );
    const reasons: string[] = [];
    const seenUnknown = new Set<string>();
    for (const entry of unknownArmRuns) {
      const code = `unknown-arm:${entry.run.arm}`;
      if (!seenUnknown.has(code)) {
        seenUnknown.add(code);
        reasons.push(code);
      }
    }
    if (beforeRuns.length === 0) reasons.push("no-before-arm");
    if (beforeRuns.length > 1) reasons.push("duplicate-before-arm");
    if (afterRuns.length === 0) reasons.push("no-after-arm");
    if (afterRuns.length > 1) reasons.push("duplicate-after-arm");
    if (list.length > 2) reasons.push("extra-runs");

    if (
      reasons.length > 0 ||
      beforeRuns.length !== 1 ||
      afterRuns.length !== 1 ||
      list.length !== 2
    ) {
      excludedPairs.push({
        pairId,
        runIds: list.map((entry) => entry.run.runId),
        arms: list.map((entry) => entry.run.arm),
        reasons,
      });
      continue;
    }

    const before = beforeRuns[0]!;
    const after = afterRuns[0]!;
    const compatReasons = checkPairCompatibility(before, after);
    if (compatReasons.length > 0) {
      excludedPairs.push({
        pairId,
        runIds: [before.run.runId, after.run.runId],
        arms: [before.run.arm, after.run.arm],
        reasons: compatReasons,
      });
      continue;
    }

    compatiblePairs.push({ pairId, before, after });
  }

  const livePairs: ComparisonLiveUsagePair[] = compatiblePairs
    .filter(
      ({ before, after }) =>
        before.summary.usageSource === "provider_reported" &&
        after.summary.usageSource === "provider_reported" &&
        before.schemaVersion !== null &&
        after.schemaVersion !== null,
    )
    .map(({ pairId, before, after }) => {
      const notes: string[] = [];
      const bTotals = before.summary.totals;
      const aTotals = after.summary.totals;
      if (
        bTotals.cacheWrite.status === "protocol_default" ||
        aTotals.cacheWrite.status === "protocol_default"
      ) {
        notes.push(
          "cacheWriteDelta withheld: Codex protocol default 0 (cacheWriteInputTokens defaults to 0; not a measurement of cache creation).",
        );
      }
      if (bTotals.inputTokens.status !== "reported" || aTotals.inputTokens.status !== "reported") {
        notes.push("inputTokens is partial or missing; paired delta withheld.");
      }
      if (bTotals.cacheRead.status !== "reported" || aTotals.cacheRead.status !== "reported") {
        notes.push("cacheRead is partial or missing; paired delta withheld.");
      }
      if (
        (bTotals.cacheWrite.status === "partial" ||
          bTotals.cacheWrite.status === "not_reported" ||
          aTotals.cacheWrite.status === "partial" ||
          aTotals.cacheWrite.status === "not_reported") &&
        bTotals.cacheWrite.status !== "protocol_default" &&
        aTotals.cacheWrite.status !== "protocol_default"
      ) {
        notes.push("cacheWrite is partial or missing; paired delta withheld.");
      }
      if (
        bTotals.outputTokens.status !== "reported" ||
        aTotals.outputTokens.status !== "reported"
      ) {
        notes.push("outputTokens is partial or missing; paired delta withheld.");
      }
      return {
        pairId,
        beforeRunId: before.run.runId,
        afterRunId: after.run.runId,
        inputTokensDelta: exactDelta(aTotals.inputTokens, bTotals.inputTokens),
        cacheReadDelta: exactDelta(aTotals.cacheRead, bTotals.cacheRead),
        cacheWriteDelta: exactDelta(aTotals.cacheWrite, bTotals.cacheWrite),
        outputTokensDelta: exactDelta(aTotals.outputTokens, bTotals.outputTokens),
        notes,
      };
    });

  const observedRuns = evaluatedRuns.map((entry) => ({
    runId: entry.summary.runId,
    arm: entry.summary.arm,
    pairId: entry.summary.pairId,
    workload: entry.summary.workload,
    harnessFacts: entry.run.harnessFacts,
  }));

  const observedPairs: ComparisonHarnessFactsPair[] = compatiblePairs.map(
    ({ pairId, before, after }) => ({
      pairId,
      beforeRunId: before.run.runId,
      afterRunId: after.run.runId,
      beforeArm: before.run.arm,
      afterArm: after.run.arm,
      processLaunchDelta: exactNumberDelta(
        after.run.harnessFacts.processLaunches.total,
        before.run.harnessFacts.processLaunches.total,
      ),
      reusedTurnsDelta: exactNumberDelta(
        after.run.harnessFacts.processLaunches.reusedTurns,
        before.run.harnessFacts.processLaunches.reusedTurns,
      ),
      fixedPrefixBytesDelta: exactNumberDelta(
        after.run.harnessFacts.fixedPrefixBytes.totalBytes,
        before.run.harnessFacts.fixedPrefixBytes.totalBytes,
      ),
      taskTextCharsDelta: exactNumberDelta(
        after.run.harnessFacts.inputAttribution.taskTextChars,
        before.run.harnessFacts.inputAttribution.taskTextChars,
      ),
      applicationRequestsDelta: exactNumberDelta(
        after.run.harnessFacts.inputAttribution.applicationRequests,
        before.run.harnessFacts.inputAttribution.applicationRequests,
      ),
    }),
  );

  const codexCacheCreationNote =
    codexZeroWriteRequests > 0
      ? `Codex cache creation ${CODEX_CACHE_WRITE_ANNOTATION} (observed ${codexZeroWriteRequests}/${codexTotalRequests} Codex requests reporting 0).`
      : null;

  const simulatedNotice = anySimulatedRun
    ? "[SIMULATED] Report contains controlled_simulated stand-in runs. Simulated token numbers are kept separate and excluded from live provider usage and savings."
    : null;

  const pairReasons: ComparisonSavingsPairReason[] = livePairs.map((pair) => {
    const missingDeltas: string[] = [];
    if (pair.inputTokensDelta === null) missingDeltas.push("inputTokens");
    if (pair.outputTokensDelta === null) missingDeltas.push("outputTokens");
    if (pair.cacheReadDelta === null) missingDeltas.push("cacheRead");
    if (pair.cacheWriteDelta === null) missingDeltas.push("cacheWrite");
    if (missingDeltas.length > 0) {
      return {
        pairId: pair.pairId,
        eligible: false,
        meetsCriteria: false,
        reason: `ineligible: unmeasured/non-exact delta for ${missingDeltas.join(", ")}`,
      };
    }
    const failures: string[] = [];
    if (!(pair.inputTokensDelta! < 0))
      failures.push(`inputTokensDelta=${pair.inputTokensDelta} (>= 0)`);
    if (!(pair.outputTokensDelta! <= 0))
      failures.push(`outputTokensDelta=${pair.outputTokensDelta} (> 0)`);
    if (!(pair.cacheWriteDelta! <= 0))
      failures.push(`cacheWriteDelta=${pair.cacheWriteDelta} (> 0)`);
    if (failures.length > 0) {
      return {
        pairId: pair.pairId,
        eligible: true,
        meetsCriteria: false,
        reason: `eligible but failed savings criteria: ${failures.join(", ")}`,
      };
    }
    return {
      pairId: pair.pairId,
      eligible: true,
      meetsCriteria: true,
      reason:
        "eligible and meets criteria (inputTokensDelta < 0, outputTokensDelta <= 0, cacheWriteDelta <= 0)",
    };
  });

  const eligiblePairs = pairReasons.filter((p) => p.eligible);
  const liveSummaries = evaluatedRuns.filter(
    (entry) => entry.summary.usageSource === "provider_reported" && entry.schemaVersion !== null,
  );

  let providerSavings: ComparisonReport["providerSavings"];
  if (liveSummaries.length === 0) {
    providerSavings = {
      status: "unmeasured",
      claimable: false,
      reason: anySimulatedRun
        ? "No live provider_reported runs (controlled_simulated runs only; offline token savings are unmeasured)."
        : "No live provider_reported usage provided (harness-only facts measured; live token savings unmeasured).",
      liveComparablePairs: 0,
      claimEligiblePairs: 0,
      pairReasons: [],
    };
  } else if (livePairs.length === 0) {
    providerSavings = {
      status: "unmeasured",
      claimable: false,
      reason:
        "0 compatible live provider_reported pairs (all live runs were unpaired or excluded).",
      liveComparablePairs: 0,
      claimEligiblePairs: 0,
      pairReasons: [],
    };
  } else if (eligiblePairs.length === 0) {
    providerSavings = {
      status: "unmeasured",
      claimable: false,
      reason: `unmeasured for savings claim: 0/${livePairs.length} live pairs have all 4 exact counters (input, output, cacheRead, cacheWrite).`,
      liveComparablePairs: livePairs.length,
      claimEligiblePairs: 0,
      pairReasons,
    };
  } else if (eligiblePairs.length < 3) {
    providerSavings = {
      status: "not_claimed",
      claimable: false,
      reason: `underpowered (n=${eligiblePairs.length} < 3 claim-eligible live comparable pairs)`,
      liveComparablePairs: livePairs.length,
      claimEligiblePairs: eligiblePairs.length,
      pairReasons,
    };
  } else if (eligiblePairs.every((p) => p.meetsCriteria)) {
    providerSavings = {
      status: "measured_paired",
      claimable: true,
      reason: `Consistent paired live reduction criteria met across n=${eligiblePairs.length} claim-eligible pairs.`,
      liveComparablePairs: livePairs.length,
      claimEligiblePairs: eligiblePairs.length,
      pairReasons,
    };
  } else {
    providerSavings = {
      status: "measured_no_claim",
      claimable: false,
      reason: `No savings claim across n=${eligiblePairs.length} claim-eligible pairs (increases or mixed directions fail input < 0 && output <= 0 && cacheWrite <= 0).`,
      liveComparablePairs: livePairs.length,
      claimEligiblePairs: eligiblePairs.length,
      pairReasons,
    };
  }

  return {
    title: input.title,
    generatedAt: input.generatedAt ?? null,
    providerReportedUsage: {
      runs: evaluatedRuns.map((entry) => entry.summary),
      simulatedNotice,
      codexCacheCreationNote,
      livePairs,
    },
    observedHarnessFacts: {
      runs: observedRuns,
      pairs: observedPairs,
    },
    excludedPairs,
    unpairedRuns,
    providerSavings,
    openQuestions: [
      "P1/P4 live provider prompt-caching effectiveness remains OPEN and unverified offline.",
      "Live token totals, subscription quota-window impact, and live reviewer-quality outcomes remain unmeasured.",
    ],
  };
}

function formatNumOrNull(value: number | null | undefined): string {
  return value === null || value === undefined ? "unmeasured" : String(value);
}

export function formatComparisonMarkdown(report: ComparisonReport): string {
  const lines: string[] = [`# ${report.title}`];
  if (report.generatedAt !== null) {
    lines.push("", `Generated at: ${report.generatedAt}`);
  }
  if (report.providerReportedUsage.simulatedNotice !== null) {
    lines.push("", `> ${report.providerReportedUsage.simulatedNotice}`);
  }

  lines.push("", "## 1. Provider-Reported Usage");
  if (report.providerReportedUsage.codexCacheCreationNote !== null) {
    lines.push("", `> Note: ${report.providerReportedUsage.codexCacheCreationNote}`);
  }
  lines.push(
    "",
    "| Run | Arm | Workload | Source | Schema | Input | Cache Read | Cache Write | Output | Origins |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const run of report.providerReportedUsage.runs) {
    const sourceLabel = run.simulated ? "SIMULATED (controlled_simulated)" : run.usageSource;
    const schemaLabel = run.schemaVersion === null ? "none" : `v${run.schemaVersion}`;
    const origins =
      [
        run.byOrigin.application ? `app:${run.byOrigin.application}` : null,
        run.byOrigin.providerNative ? `native:${run.byOrigin.providerNative}` : null,
        run.byOrigin.localControl ? `local:${run.byOrigin.localControl}` : null,
        run.byOrigin.unattributed_v2 ? `unattributed_v2:${run.byOrigin.unattributed_v2}` : null,
      ]
        .filter(Boolean)
        .join(", ") || "none";
    lines.push(
      `| ${run.runId} | ${run.arm} | ${run.workload ?? "unknown"} | ${sourceLabel} | ${schemaLabel} | ${run.totals.inputTokens.formatted} | ${run.totals.cacheRead.formatted} | ${run.totals.cacheWrite.formatted} | ${run.totals.outputTokens.formatted} | ${origins} |`,
    );
  }
  if (report.providerReportedUsage.livePairs.length > 0) {
    lines.push(
      "",
      "### Live Paired Usage Deltas (after - before)",
      "",
      "| Pair | Before -> After | Input Delta | Cache Read Delta | Cache Write Delta | Output Delta | Notes |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const pair of report.providerReportedUsage.livePairs) {
      lines.push(
        `| ${pair.pairId} | ${pair.beforeRunId} -> ${pair.afterRunId} | ${formatNumOrNull(pair.inputTokensDelta)} | ${formatNumOrNull(pair.cacheReadDelta)} | ${formatNumOrNull(pair.cacheWriteDelta)} | ${formatNumOrNull(pair.outputTokensDelta)} | ${pair.notes.join("; ") || "-"} |`,
      );
    }
  }

  lines.push(
    "",
    "## 2. Observed Harness Facts (Non-Token)",
    "",
    "| Run | Arm | Workload | Launches | Reused Turns | Prefix Bytes | App Requests | Native Turns | Local Cmds | Server Steers | Task Chars | Query Opens |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const run of report.observedHarnessFacts.runs) {
    const hf = run.harnessFacts;
    const queryOpens = hf.scriptedQueryOpens
      ? hf.scriptedQueryOpens.total !== null && hf.scriptedQueryOpens.total !== undefined
        ? `${hf.scriptedQueryOpens.total} (${hf.scriptedQueryOpens.sourcePath ?? "recorded"})`
        : `unmeasured (${hf.scriptedQueryOpens.note ?? "none recorded"})`
      : "unmeasured";
    lines.push(
      `| ${run.runId} | ${run.arm} | ${run.workload ?? "unknown"} | ${formatNumOrNull(hf.processLaunches.total)} | ${formatNumOrNull(hf.processLaunches.reusedTurns)} | ${formatNumOrNull(hf.fixedPrefixBytes.totalBytes)} | ${formatNumOrNull(hf.inputAttribution.applicationRequests)} | ${formatNumOrNull(hf.inputAttribution.providerNativeTurns)} | ${formatNumOrNull(hf.inputAttribution.localControlCommands)} | ${formatNumOrNull(hf.inputAttribution.serverSteers)} | ${formatNumOrNull(hf.inputAttribution.taskTextChars)} | ${queryOpens} |`,
    );
  }
  if (report.observedHarnessFacts.pairs.length > 0) {
    lines.push(
      "",
      "### Paired Harness Fact Deltas (after - before)",
      "",
      "| Pair | Before -> After | Launch Delta | Reused Turns Delta | Prefix Bytes Delta | Task Chars Delta | App Requests Delta |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const pair of report.observedHarnessFacts.pairs) {
      lines.push(
        `| ${pair.pairId} | ${pair.beforeArm} -> ${pair.afterArm} | ${formatNumOrNull(pair.processLaunchDelta)} | ${formatNumOrNull(pair.reusedTurnsDelta)} | ${formatNumOrNull(pair.fixedPrefixBytesDelta)} | ${formatNumOrNull(pair.taskTextCharsDelta)} | ${formatNumOrNull(pair.applicationRequestsDelta)} |`,
      );
    }
  }

  if (report.excludedPairs.length > 0) {
    lines.push(
      "",
      "### Excluded Pairs",
      "",
      "| Pair ID | Runs | Arms | Reasons |",
      "| --- | --- | --- | --- |",
    );
    for (const excluded of report.excludedPairs) {
      lines.push(
        `| ${excluded.pairId} | ${excluded.runIds.join(", ")} | ${excluded.arms.join(", ")} | ${excluded.reasons.join(", ")} |`,
      );
    }
  }

  if (report.unpairedRuns.length > 0) {
    lines.push(
      "",
      "### Unpaired Runs",
      "",
      "| Run ID | Arm | Usage Source |",
      "| --- | --- | --- |",
    );
    for (const unpaired of report.unpairedRuns) {
      lines.push(`| ${unpaired.runId} | ${unpaired.arm} | ${unpaired.usageSource} |`);
    }
  }

  lines.push(
    "",
    "## 3. Provider Savings",
    "",
    `- **Status:** ${report.providerSavings.status}`,
    `- **Claimable:** ${report.providerSavings.claimable}`,
    `- **Live comparable pairs:** ${report.providerSavings.liveComparablePairs}`,
    `- **Claim-eligible pairs:** ${report.providerSavings.claimEligiblePairs}`,
    `- **Reason:** ${report.providerSavings.reason}`,
  );
  if (report.providerSavings.pairReasons.length > 0) {
    lines.push("", "### Per-Pair Savings Eligibility", "");
    for (const pr of report.providerSavings.pairReasons) {
      lines.push(
        `- **${pr.pairId}** (eligible=${pr.eligible}, meetsCriteria=${pr.meetsCriteria}): ${pr.reason}`,
      );
    }
  }

  lines.push("", "## Open Questions", "");
  for (const item of report.openQuestions) {
    lines.push(`- ${item}`);
  }
  lines.push("");
  return lines.join("\n");
}
