import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  type ExecutionEnvironmentCapabilities,
  ProjectId,
  ThreadId,
  MessageId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export function supportsModelComparison(
  capabilities:
    | Pick<ExecutionEnvironmentCapabilities, "requiredWorktreeBootstrap" | "modelComparison">
    | undefined,
) {
  return capabilities?.requiredWorktreeBootstrap === true && capabilities.modelComparison === true;
}

const Candidate = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  instanceId: ProviderInstanceId,
  model: Schema.String,
});

export const Comparisons = Schema.Array(
  Schema.Struct({
    environmentId: EnvironmentId,
    projectId: ProjectId,
    branch: Schema.String,
    baseCommit: Schema.optionalKey(Schema.String),
    startFromOrigin: Schema.Boolean,
    runs: Schema.Array(Candidate),
    picked: Schema.NullOr(ThreadId),
  }),
);
export type Comparison = (typeof Comparisons.Type)[number];
export type ComparisonRun = typeof Candidate.Type;

/** The agent to name beside a model, or null where the model's own name already starts with it. */
export function agentBesideModel(agent: string, model: string): string | null {
  const name = agent.trim();
  const rest = model.slice(name.length);
  return model.toLowerCase().startsWith(name.toLowerCase()) && !/^[\p{L}\p{N}]/u.test(name && rest)
    ? null
    : name;
}

/** What to call a result in a sentence: its agent, or its model where agents are not enough. */
export function resultName(
  row: { readonly agent: string; readonly model: string },
  rows: readonly { readonly agent: string }[],
) {
  return rows.filter((other) => other.agent === row.agent).length > 1 ? row.model : row.agent;
}

export function comparisonKey(group: Comparison) {
  return JSON.stringify([group.environmentId, group.projectId, group.runs[0]?.messageId]);
}

export function rememberComparison(groups: readonly Comparison[], group: Comparison) {
  if (group.runs.length < (group.baseCommit ? 1 : 2)) return groups;
  if (new Set(group.runs.map((run) => run.threadId)).size !== group.runs.length) return groups;
  return [group, ...groups.filter((other) => comparisonKey(other) !== comparisonKey(group))].slice(
    0,
    12,
  );
}

interface ComparisonThread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
}

/** `titles` names every saved member the server still has, by scoped key. */
export function comparisonThreads(
  groups: readonly Comparison[],
  live: readonly ComparisonThread[],
  titles: ReadonlyMap<string, string>,
): readonly ComparisonThread[] {
  const keyOf = (environmentId: EnvironmentId, id: ThreadId) =>
    scopedThreadKey(scopeThreadRef(environmentId, id));
  const threads = new Map<string, ComparisonThread>();
  for (const { environmentId, projectId, runs } of groups) {
    for (const { threadId: id } of runs) {
      const title = titles.get(keyOf(environmentId, id));
      if (title !== undefined)
        threads.set(keyOf(environmentId, id), { environmentId, id, projectId, title });
    }
  }
  for (const { environmentId, id } of live) threads.delete(keyOf(environmentId, id));
  return [...live, ...threads.values()];
}

export function comparisonRows(
  groups: readonly Comparison[],
  threads: readonly ComparisonThread[],
) {
  if (!groups.length) return [];
  const byThread = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  return groups.flatMap((group) => {
    const runs = group.runs.filter(
      (run) =>
        byThread.get(scopedThreadKey(scopeThreadRef(group.environmentId, run.threadId)))
          ?.projectId === group.projectId,
    );
    const first = runs[0];
    if (!first || (!group.baseCommit && runs.length < 2)) return [];
    const title =
      byThread.get(scopedThreadKey(scopeThreadRef(group.environmentId, first.threadId)))?.title ??
      "";
    return [{ key: comparisonKey(group), group: { ...group, runs }, title }];
  });
}

export interface CombinationSource {
  readonly label: string;
  readonly location: string | null;
  readonly answer: string;
  readonly files: readonly string[];
}

export function combinationParts(sources: readonly CombinationSource[]) {
  const paths = new Map<string, number[]>();
  for (const [index, source] of sources.entries()) {
    if (!source.location) continue;
    for (const path of new Set(source.files)) {
      const choices = paths.get(path);
      if (choices) choices.push(index);
      else paths.set(path, [index]);
    }
  }
  return Array.from(paths, ([path, choices]) => ({ path, choices }));
}

export function selectedParts(
  sources: readonly CombinationSource[],
  selected: ReadonlyMap<string, number>,
  answers: ReadonlySet<number>,
) {
  return sources.flatMap((source, index) => {
    const files = source.location
      ? source.files.filter((path) => selected.get(path) === index)
      : [];
    const answer = answers.has(index) ? source.answer : "";
    if (!files.length && !answer) return [];
    return [
      [
        source.label,
        files.length ? source.location : null,
        ...files.map((path) => "• " + path),
        answer,
      ]
        .filter(Boolean)
        .join("\n"),
    ];
  });
}
