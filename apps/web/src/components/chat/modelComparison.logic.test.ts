import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { it, expect } from "vite-plus/test";
import {
  agentBesideModel,
  combinationParts,
  comparisonKey,
  comparisonRows,
  comparisonThreads,
  rememberComparison,
  selectedParts,
  type Comparison,
} from "./modelComparison.logic";

const group: Comparison = {
  environmentId: EnvironmentId.make("desktop"),
  projectId: ProjectId.make("p"),
  branch: "main",
  startFromOrigin: true,
  picked: null,
  runs: ["a", "b", "c"].map((id) => ({
    threadId: ThreadId.make(id),
    messageId: MessageId.make("message-" + id),
    instanceId: ProviderInstanceId.make("codex"),
    model: "m",
  })),
};

it("lists only runs still in this machine and project without changing their launch order or group key", () => {
  const shells = group.runs
    .map((run) => ({
      id: run.threadId,
      environmentId: group.environmentId,
      projectId: group.projectId,
      title: run.threadId,
    }))
    .reverse();
  const [first, second, last] = shells;
  const wrongMachine = { ...last!, environmentId: EnvironmentId.make("laptop") };
  const wrongProject = { ...second!, projectId: ProjectId.make("another") };
  expect(comparisonRows([group], [first!, wrongProject, wrongMachine])).toEqual([]);
  expect(comparisonRows([group], [first!, second!, wrongMachine])).toEqual([
    { key: comparisonKey(group), title: "b", group: { ...group, runs: group.runs.slice(1) } },
  ]);
  expect(rememberComparison([], { ...group, runs: group.runs.slice(0, 1) })).toEqual([]);
  const pinned = { ...group, baseCommit: "a".repeat(40) };
  const partial = { ...pinned, runs: pinned.runs.slice(0, 1) };
  expect(rememberComparison([], partial)).toEqual([partial]);
  expect(rememberComparison([], { ...pinned, runs: [group.runs[0]!, group.runs[0]!] })).toEqual([]);
  expect(comparisonRows([pinned], [first!, wrongProject, wrongMachine])).toEqual([
    { key: comparisonKey(pinned), title: "c", group: { ...pinned, runs: [group.runs[2]!] } },
  ]);
  expect(comparisonRows([partial], [wrongMachine])).toEqual([]);
  expect(rememberComparison([group], group)).toEqual([group]);
});

it("keeps members the shell leaves out while the server still has them", () => {
  const live = {
    id: group.runs[0]!.threadId,
    environmentId: group.environmentId,
    projectId: group.projectId,
    title: "Live title",
  };
  const titles = new Map([
    [scopedThreadKey(scopeThreadRef(group.environmentId, group.runs[0]!.threadId)), "Stale title"],
    [scopedThreadKey(scopeThreadRef(group.environmentId, group.runs[1]!.threadId)), "Archived"],
  ]);
  const threads = comparisonThreads([group, group], [live], titles);
  expect(threads).toEqual([live, { ...live, id: group.runs[1]!.threadId, title: "Archived" }]);
  expect(comparisonRows([group], threads)[0]?.group.runs).toEqual(group.runs.slice(0, 2));
});

it("keeps paths significant, preserves a deliberate omission and excludes unselected or unavailable work", () => {
  const sources = [
    {
      label: "A",
      location: "work/a",
      answer: "private answer",
      files: ["README", "web/Layout.ts"],
    },
    {
      label: "B",
      location: "work/b",
      answer: "second answer",
      files: ["web/Layout.ts", "web/layout.ts"],
    },
    { label: "C", location: null, answer: "third answer", files: ["removed.ts"] },
  ];
  expect(combinationParts(sources)).toEqual([
    { path: "README", choices: [0] },
    { path: "web/Layout.ts", choices: [0, 1] },
    { path: "web/layout.ts", choices: [1] },
  ]);
  const selected = new Map([
    ["README", 0],
    ["web/Layout.ts", 1],
    ["removed.ts", 2],
  ]);
  expect(selectedParts(sources, selected, new Set([1]))).toEqual([
    "A\nwork/a\n• README",
    "B\nwork/b\n• web/Layout.ts\nsecond answer",
  ]);
});

it.each([
  ["Codex", "GPT-6.3-Astra", "Codex"],
  ["Claude", "Claude Opus 5.6", null],
  ["claude", "Claude Opus 5.6", null],
  ["CLAUDE", "claude-opus-5-6", null],
  ["Claude", "Claude", null],
  ["Work", "Claude Opus 5.6", "Work"],
  ["Claudette", "Claude Opus 5.6", "Claudette"],
  ["Claude", "Claudette 2", "Claude"],
  ["", "Claude Opus 5.6", null],
])("names %s beside %s as %s", (agent, model, shown) => {
  expect(agentBesideModel(agent, model)).toBe(shown);
});
