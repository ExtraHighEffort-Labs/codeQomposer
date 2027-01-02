import {
  DesignSnapshotId,
  KnowledgeNoteId,
  type OrchestrationV2Run,
  type PreviewVersion,
  ProjectId,
  type RoleHandoff,
  RunId,
  ThreadId,
  type TicketRecord,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  completionReviews,
  didFinishWork,
  finishedWork,
  isSwarmUnfinished,
  reviewRequest,
  reviewTeammates,
} from "./completionReview.ts";
import { HANDOFF_SUMMARY_LIMIT } from "./roleHandoffs.ts";

const projectId = ProjectId.make("project");
const threadId = ThreadId.make("lead-thread");
const designId = DesignSnapshotId.make("3f2504e0-4f89-41d3-9a0c-0305e82c3301");
const noteId = KnowledgeNoteId.make(`cq-internal/designs/0123456789ab/design-${designId}.md`);
const headSha = "a".repeat(40);

const role = (
  id: string,
  permissionMode: "auto" | "read-only",
  workspaceMode: "code" | "design" | "swarm",
  archived = false,
) => ({ id, slug: id, name: id, permissionMode, workspaceMode, archived });
const lead = role("lead-dev", "auto", "swarm");
const qa = role("product-qa", "auto", "code");
const reviewer = role("reviewer", "read-only", "code");

it("offers only teammates who can check work without starting a Swarm or a design", () => {
  const roles = [
    lead,
    qa,
    role("ui-designer", "auto", "design"),
    role("second-lead", "auto", "swarm"),
    role("auditor", "read-only", "swarm"),
    role("former", "read-only", "code", true),
    reviewer,
  ];
  expect(reviewTeammates(lead, roles).map(({ id }) => id)).toEqual([
    "reviewer",
    "auditor",
    "product-qa",
  ]);
  const writer = role("reviewer", "auto", "code");
  expect(reviewTeammates(lead, [qa, writer])).toEqual([writer, qa]);
  expect(reviewTeammates(lead, [lead, qa])).toEqual([qa]);
  expect(reviewTeammates(lead, [lead])).toEqual([]);
  expect(reviewTeammates(null, roles)).toEqual([]);
});

it("sends finished work for review without asking the reviewer to build its design", () => {
  const files = [{ path: "src/Checkout.tsx", added: 12, removed: 4 }];
  const work = {
    files,
    design: { id: designId, number: 1, title: "Checkout" },
    page: { version: 3, root: "", route: "/checkout", port: 5173 },
  };
  const request = {
    projectId,
    threadId,
    targetRoleId: "reviewer",
    work,
    worktreePath: null,
    noteIds: [KnowledgeNoteId.make("cq-internal/notes/plan.md"), noteId],
  };
  const git = { refName: "feat/checkout", headSha, hasWorkingTreeChanges: false };

  const committed = reviewRequest({ ...request, git });
  expect(committed).toMatchObject({ targetRoleId: "reviewer", commitSha: headSha });
  expect(committed).not.toHaveProperty("designSnapshotId");
  expect(committed.noteIds).toEqual([noteId]);
  expect(committed.summary).toContain("D1 “Checkout”");
  expect(committed.summary).toContain("Version 3, http://localhost:5173/checkout");

  // A page on screen that nobody saved still goes along.
  const open = { ...work, page: { version: null, root: "", route: "/checkout", port: 5173 } };
  expect(reviewRequest({ ...request, git, work: open }).summary).toContain(
    "Preview: http://localhost:5173/checkout",
  );

  // The last commit doesn't hold this work yet, so it must not be cited as the evidence.
  const uncommitted = reviewRequest({
    ...request,
    worktreePath: "/work/checkout",
    git: { ...git, hasWorkingTreeChanges: true },
  });
  expect(uncommitted).not.toHaveProperty("commitSha");
  expect(uncommitted.summary).toContain("not committed yet on feat/checkout");
  expect(uncommitted.summary).toContain("/work/checkout");

  const many = Array.from({ length: 200 }, (_, index) => ({
    path: `src/some/long/folder/File${index}.tsx`,
    added: 1,
    removed: 0,
  }));
  const { summary } = reviewRequest({ ...request, git, work: { ...work, files: many } });
  expect(summary.length).toBeLessThanOrEqual(HANDOFF_SUMMARY_LIMIT);
  expect(summary).toMatch(/- and \d+ more$/);
});

it("offers a review again once newer work replaces what was reviewed", () => {
  const request = reviewRequest({
    projectId,
    threadId,
    targetRoleId: "reviewer",
    work: { files: [{ path: "a.ts", added: 1, removed: 0 }], design: null, page: null },
    git: null,
    worktreePath: null,
    noteIds: [],
  });
  const sent: RoleHandoff = {
    ...request,
    id: "sent",
    sourceRoleId: lead.id,
    origin: "human",
    status: "sent",
    targetThreadId: ThreadId.make("reviewer-thread"),
    createdAt: "2026-12-30T10:05:00.000Z",
    read: false,
  };
  const other = { ...sent, id: "other", summary: "What is the port of the API?" };
  const handoffs = [sent, other];
  const reviews = (since: string) =>
    completionReviews(handoffs, threadId, since, [reviewer]).map(({ id }) => id);
  expect(reviews("2026-12-30T10:00:00.000Z")).toEqual(["sent"]);
  expect(reviews("2026-12-30T10:10:00.000Z")).toEqual([]);
  handoffs.push({
    ...sent,
    id: "revised",
    origin: "agent",
    status: "pending",
    targetThreadId: null,
    createdAt: "2026-12-30T10:01:00.000Z",
    updatedAt: "2026-12-30T10:12:00.000Z",
    revision: 2,
  });
  expect(reviews("2026-12-30T10:00:00.000Z")).toEqual(["revised", "sent"]);
  expect(reviews("2026-12-30T10:10:00.000Z")).toEqual(["revised"]);
  expect(reviews("2026-12-30T10:15:00.000Z")).toEqual([]);
});

it("finds the newest finished work, and none while a later change is unfinished", () => {
  const run = (ordinal: number, status: "completed" | "running" | "cancelled") => ({
    id: RunId.make(`run-${ordinal}`),
    ordinal,
    status,
    requestedAt: DateTime.makeUnsafe(`2026-12-30T10:0${ordinal}:00.000Z`),
  });
  const changed = (ordinal: number) => ({
    runId: RunId.make(`run-${ordinal}`),
    status: "ready" as const,
    files: [{ path: "a.ts", kind: "modified", additions: 1, deletions: 0 }],
  });
  const find = (
    runs: Parameters<typeof finishedWork>[0]["runs"],
    checkpoints: Parameters<typeof finishedWork>[0]["checkpoints"],
    pages: ReadonlyMap<string, PreviewVersion> | null = null,
  ) => finishedWork({ runs, checkpoints, pages, designs: [] })?.runId ?? null;

  expect(find([run(1, "completed"), run(2, "completed")], [changed(1)])).toBe("run-1");
  expect(find([run(1, "completed"), run(2, "running")], [changed(1)])).toBeNull();
  expect(find([run(1, "completed"), run(2, "cancelled")], [changed(1), changed(2)])).toBeNull();
  expect(find([run(1, "completed")], [])).toBeNull();

  // Teammates share a checkout, so a reviewer's turn can show the files another role changed.
  const work = { files: [{ path: "a.ts", added: 1, removed: 0 }], design: null, page: null };
  expect(didFinishWork(reviewer, work)).toBe(false);
  expect(didFinishWork(role("reviewer", "auto", "code"), work)).toBe(false);
  expect(didFinishWork(lead, work)).toBe(true);
});

it("keeps a Swarm build's design for review until other work begins", () => {
  const run = (ordinal: number, design?: OrchestrationV2Run["design"]) => ({
    id: RunId.make(`run-${ordinal}`),
    ordinal,
    status: "completed" as const,
    requestedAt: DateTime.makeUnsafe(`2026-12-30T10:0${ordinal}:00.000Z`),
    ...(design && { design }),
  });
  const build = run(1, { mode: "code", referenceSnapshotId: designId, swarm: true });
  const reviewed = (runs: readonly ReturnType<typeof run>[], swarmRunId?: RunId) =>
    finishedWork({
      runs,
      checkpoints: [
        {
          runId: runs.at(-1)!.id,
          status: "ready",
          files: [{ path: "a.ts", kind: "modified", additions: 1, deletions: 0 }],
        },
      ],
      pages: null,
      designs: [{ id: designId, number: 2, name: "Checkout" }],
      swarmRunId,
    })?.design ?? null;

  // The Lead resumes, then a worker's report starts the turn that changes the files.
  const turns = [build, run(2), run(3)];
  expect(reviewed(turns, build.id)).toEqual({ id: designId, number: 2, title: "Checkout" });
  expect(reviewed([...turns, run(4)], RunId.make("run-4"))).toBeNull();
  expect(reviewed([...turns, run(4, { mode: "design" }), run(5)], build.id)).toBeNull();
});

it("holds the actions back while a Swarm is empty, open or was ended early", () => {
  const since = "2026-12-30T10:00:00.000Z";
  const ticket = {
    id: "T-1",
    title: "Checkout",
    description: "",
    checklist: [],
    dependsOn: [],
    mode: "code",
    isolation: "shared",
    fixes: 0,
    specVersion: 1,
    status: "verified",
    verifiedSpecVersion: 1,
  } as unknown as TicketRecord;
  const board = { spec: { version: 1, content: "Spec" }, tickets: [ticket] };
  const unfinished = (patch: Partial<Parameters<typeof isSwarmUnfinished>[0]> = {}) =>
    isSwarmUnfinished({ ...board, ...patch }, since);

  expect(isSwarmUnfinished(null, since)).toBe(false);
  expect(unfinished()).toBe(false);
  expect(unfinished({ spec: null, tickets: [] })).toBe(true);
  // Paused after its spec.
  expect(unfinished({ tickets: [] })).toBe(true);
  expect(unfinished({ tickets: [ticket, { ...ticket, status: "queued" }] })).toBe(true);
  expect(unfinished({ closedAt: "2026-12-30T10:05:00.000Z" })).toBe(true);
  // Asked for after that Swarm ended, so it isn't part of it.
  expect(unfinished({ closedAt: "2026-12-30T09:00:00.000Z" })).toBe(false);
});
