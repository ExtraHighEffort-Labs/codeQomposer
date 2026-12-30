import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import { historyPage, historyRows, historyScope } from "./ConversationHistory.logic";

const desktop = EnvironmentId.make("desktop");
const laptop = EnvironmentId.make("laptop");
const hosts = new Map([
  [desktop, "Desk"],
  [laptop, "Travel"],
]);
const base = {
  hosts,
  projects: new Map<string, string>(),
  now: "2026-01-02T12:00:00Z",
  filter: "all",
  query: "",
  matches: [],
  isListed: () => true,
  showSettled: false,
} as const;

it("restricts older pages to each host’s physical projects, even while a saved group is unavailable", () => {
  const a = ProjectId.make("a");
  const b = ProjectId.make("b");
  const group = {
    projectKey: "repo",
    memberProjectRefs: [
      { environmentId: desktop, projectId: a },
      { environmentId: laptop, projectId: b },
    ],
  };
  const ids = [...hosts.keys()];
  expect(historyScope([group], "repo", ids).scopes).toEqual([
    { environmentId: desktop, projectIds: [a] },
    { environmentId: laptop, projectIds: [b] },
  ]);
  expect(historyScope([], "repo", ids)).toMatchObject({ members: new Set(), scopes: [] });
  expect(historyScope([], null, ids).members).toBeNull();
});

it("keeps settled threads back until asked, in a search too, then finds them below the shelf frontier", () => {
  const local = makeThreadFixture({ environmentId: desktop, settledOverride: "settled" });
  const remote = { ...local, environmentId: laptop };
  const loaded = { ...base, threads: [local, remote] };
  expect(historyRows(loaded)).toEqual({ rows: [], settledCount: 2 });
  expect(historyRows({ ...loaded, query: "desk" })).toEqual({ rows: [], settledCount: 1 });
  expect(historyRows({ ...loaded, query: "desk", filter: "settled" }).rows).toHaveLength(1);
  expect(historyRows({ ...loaded, showSettled: true }).rows).toHaveLength(2);
  expect(historyRows({ ...loaded, filter: "settled" }).rows).toHaveLength(2);
  const input = { ...loaded, showSettled: true, isListed: () => false };
  expect(historyRows(input)).toEqual({ rows: [], settledCount: 2 });
  expect(historyRows({ ...input, query: "," })).toEqual({ rows: [], settledCount: 0 });
  const hit = {
    environmentId: laptop,
    threadId: remote.id,
    projectId: remote.projectId,
    source: "assistant",
    messageId: MessageId.make("right-message"),
    snippet: "change at midnight",
    messageCreatedAt: null,
  } as const;
  const { rows } = historyRows({
    ...input,
    filter: "settled",
    query: "midnight",
    matches: [hit, { ...hit, messageId: MessageId.make("second") }],
  });
  expect(rows).toMatchObject([
    { key: "laptop:thread-test", host: "Travel", match: hit, snippet: hit.snippet },
  ]);
  expect(
    historyRows({
      ...input,
      query: "midnight",
      matches: [{ ...hit, projectId: ProjectId.make("wrong") }],
    }).rows,
  ).toEqual([]);
  const latest = {
    id: MessageId.make("latest"),
    role: "assistant",
    text: "Café ready",
    updatedAt: remote.source.updatedAt,
  } as const;
  const byHost = historyRows({
    ...input,
    threads: [local, { ...remote, source: { ...remote.source, latestVisibleMessage: latest } }],
    query: "travel, cafe,",
  });
  expect(byHost.settledCount).toBe(1);
  expect(byHost.rows).toMatchObject([
    { host: "Travel", match: { messageId: latest.id, query: "cafe" } },
  ]);
});

it("lets a new question or a scheduled wake leave Snoozed, keeping the remaining rows recoverable", () => {
  const future = makeThreadFixture({
    environmentId: desktop,
    snoozedUntil: "2026-01-03T12:00:00Z",
  });
  const asking = { ...future, id: ThreadId.make("asking"), hasPendingUserInput: true };
  const awake = { ...future, id: ThreadId.make("awake"), snoozedUntil: base.now };
  const input = { ...base, threads: [future, asking, awake] };
  expect(historyRows({ ...input, filter: "snoozed" }).rows.map((row) => row.ref.threadId)).toEqual([
    future.id,
  ]);
  expect(historyRows(input).rows.find((row) => row.ref.threadId === asking.id)?.status).toBe(
    "waiting",
  );
});

it("pages two thousand threads before grouping by local midnight in either order", () => {
  const midnight = new Date(2026, 2, 9).getTime();
  const thread = makeThreadFixture({ environmentId: desktop });
  const threads = Array.from({ length: 2000 }, (_, i) => ({
    ...thread,
    id: ThreadId.make("row-" + i),
    updatedAt: new Date(midnight + (i - 1980) * 60000).toISOString(),
  }));
  const { rows } = historyRows({ ...base, threads });
  const newest = historyPage(rows, 40, false);
  expect([...newest.values()].map((day) => day.length)).toEqual([20, 20]);
  expect(newest.get(midnight)?.[0]?.ref.threadId).toBe(threads.at(-1)?.id);
  expect([...historyPage(rows, 80, false).values()].flat().slice(0, 40)).toEqual(
    [...newest.values()].flat(),
  );
  expect([...historyPage(rows, 40, true).values()].flat()[0]?.ref.threadId).toBe(threads[0]?.id);
});
