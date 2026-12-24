import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import { buildProjectOverview } from "./projectOverview";

const LOCAL = EnvironmentId.make("local");
const RECEIPTS = ProjectId.make("receipts");
const BILLING = ProjectId.make("billing");
const NOW = Date.parse("2026-11-27T12:00:00.000Z");

const run = (id: string, status: string, completedAt: string | null = null) =>
  ({
    runId: RunId.make(id),
    status,
    requestedAt: "2026-11-27T09:00:00.000Z",
    startedAt: "2026-11-27T09:00:05.000Z",
    completedAt,
    assistantMessageId: null,
  }) as EnvironmentThreadShell["latestRun"];

/** What the sidebar reads a conversation's state from: its runtime and the run at work. */
const runtime = (status: string, activeRunId: string | null) =>
  ({
    status,
    activeRunId: activeRunId === null ? null : RunId.make(activeRunId),
    activityStartedAt: "2026-11-27T09:00:05.000Z",
    providerInstanceId: "devReplay",
    providerName: null,
    lastError: null,
    updatedAt: "2026-11-27T09:00:05.000Z",
  }) as EnvironmentThreadShell["runtime"];

const thread = (
  id: string,
  projectId: ProjectId,
  updatedAt: string,
  extra: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell => ({
  ...makeThreadFixture({ environmentId: LOCAL, id: ThreadId.make(id), projectId, title: id }),
  updatedAt,
  ...extra,
});

describe("buildProjectOverview", () => {
  it("sorts one project's day into what needs you, what is at work and what finished", () => {
    const threads = [
      thread("receipts-plan", RECEIPTS, "2026-11-27T11:00:00.000Z", {
        latestRun: run("run-print", "running"),
        runtime: runtime("running", "run-print"),
      }),
      // At work, with a follow-up queued behind the turn: its latest run is the queued one.
      thread("fix-login", RECEIPTS, "2026-11-27T10:30:00.000Z", {
        latestRun: run("run-login-follow-up", "queued"),
        runtime: runtime("running", "run-login"),
      }),
      // A conversation that asks a question is in Needs you, not at work.
      thread("asks", RECEIPTS, "2026-11-27T10:00:00.000Z", {
        latestRun: run("run-asks", "waiting"),
        hasPendingUserInput: true,
      }),
      thread("finished", RECEIPTS, "2026-11-27T08:00:00.000Z", {
        latestRun: run("run-done", "completed", "2026-11-27T08:00:00.000Z"),
      }),
      thread("long-ago", RECEIPTS, "2026-11-01T08:00:00.000Z", {
        latestRun: run("run-old", "completed", "2026-11-01T08:00:00.000Z"),
      }),
      // Another project's work never shows here.
      thread("billing", BILLING, "2026-11-27T11:30:00.000Z", {
        latestRun: run("run-billing", "running"),
        runtime: runtime("running", "run-billing"),
        hasPendingApprovals: true,
      }),
    ];
    const overview = buildProjectOverview({
      threads,
      members: new Set([`${LOCAL}:${RECEIPTS}`]),
      lastVisitedAt: () => null,
      now: NOW,
    });

    expect(overview.needsYou.map((item) => [item.kind, item.thread.id])).toEqual([
      ["question", "asks"],
    ]);
    expect(overview.working.map((entry) => [entry.thread.id, entry.state])).toEqual([
      ["receipts-plan", "running"],
      ["fix-login", "running"],
    ]);
    expect(overview.results.map((entry) => entry.thread.id)).toEqual(["finished"]);
    expect(overview.conversations.map((item) => item.id)).toEqual([
      "receipts-plan",
      "fix-login",
      "asks",
      "finished",
      "long-ago",
    ]);
  });

  it("says nothing waits for an unknown project instead of borrowing another's work", () => {
    const overview = buildProjectOverview({
      threads: [
        thread("billing", BILLING, "2026-11-27T11:30:00.000Z", { hasPendingApprovals: true }),
      ],
      members: new Set(),
      lastVisitedAt: () => null,
      now: NOW,
    });
    expect(overview).toEqual({ conversations: [], needsYou: [], working: [], results: [] });
  });
});
