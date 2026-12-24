import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { archiveDrawerCount, archivedConversationRows } from "./ConversationArchive.logic";

it("scopes archived threads by machine and project, including matches from the last update", () => {
  const desktop = EnvironmentId.make("desktop");
  const laptop = EnvironmentId.make("laptop");
  const { thread } = makeThreadProjectionFixture();
  const archived: OrchestrationV2ThreadShell = {
    ...thread,
    archivedAt: DateTime.makeUnsafe("2026-02-14T12:00:00Z"),
    status: "idle",
    latestRunId: null,
    activeRunId: null,
    pendingRuntimeRequest: null,
    latestUserMessageAt: null,
    latestVisibleMessage: {
      id: MessageId.make("last"),
      role: "assistant",
      text: "Café check complete",
      updatedAt: thread.updatedAt,
    },
    hasActionableProposedPlan: false,
    itemCount: 1,
    visibleItemCount: 1,
  };
  const snapshot = {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [],
    threads: [
      { ...archived, id: ThreadId.make("old"), archivedAt: null },
      { ...archived, id: ThreadId.make("other"), projectId: ProjectId.make("other-project") },
      archived,
    ],
  };
  const input = {
    snapshots: [
      { environmentId: desktop, snapshot },
      { environmentId: laptop, snapshot },
    ],
    environments: new Map([
      [desktop, "Desk"],
      [laptop, "Travel"],
    ]),
    projectNames: new Map([[`${laptop}:${thread.projectId}`, "Studio"]]),
    query: "",
    scopedProjectKeys: new Set([`${laptop}:${thread.projectId}`]),
  };
  const rows = archivedConversationRows(input);
  expect(rows.map((row) => row.ref)).toEqual([
    { environmentId: laptop, threadId: thread.id },
    { environmentId: laptop, threadId: ThreadId.make("old") },
  ]);
  expect(archivedConversationRows({ ...input, query: "DESK" })).toEqual([]);
  expect(
    archivedConversationRows({ ...input, scopedProjectKeys: null, query: "cafe, studio," }),
  ).toEqual(rows);
});

it("never shows the server total beside an open drawer that failed to load part of it", () => {
  const closed = {
    online: true,
    requested: false,
    complete: false,
    listed: 0,
    total: 8,
  };
  const open = { ...closed, requested: true, complete: true, listed: 3 };
  expect(archiveDrawerCount(closed)).toBe(8);
  expect(archiveDrawerCount(open)).toBe(3);
  // One machine's archive request failed: the rows are a part, so neither number is true.
  expect(archiveDrawerCount({ ...open, complete: false })).toBeNull();
  expect(archiveDrawerCount({ ...closed, online: false })).toBeNull();
});
