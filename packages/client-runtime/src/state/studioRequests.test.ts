import {
  EnvironmentId,
  type HeadroomEntry,
  ProjectId,
  type ProjectRole,
  type RoleBinding,
  type RoleTeam,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { teammateAsks, teammateThreads, teammateWaits } from "./studioRequests.ts";

const projectId = ProjectId.make("project");
const id = (value: string) => ThreadId.make(value);

const role = (slug: string, extra: Partial<ProjectRole> = {}) =>
  ({
    id: slug,
    slug,
    name: slug,
    projectId,
    primaryThreadId: null,
    archived: false,
    ...extra,
  }) as ProjectRole;

const shell = (threadId: string, extra: Partial<EnvironmentThreadShell> = {}) =>
  ({
    id: id(threadId),
    environmentId: EnvironmentId.make("host"),
    projectId,
    title: threadId,
    archivedAt: null,
    deletedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...extra,
  }) as EnvironmentThreadShell;

const binding = (roleId: string, threadId: string, extra: Partial<RoleBinding> = {}) =>
  ({ roleId, threadId: id(threadId), ...extra }) as RoleBinding;

const team = (roles: ProjectRole[], bindings: RoleBinding[]): RoleTeam => ({
  projectId,
  roles,
  bindings,
  handoffs: [],
});

const asking = { hasPendingApprovals: true };

it("collects requests from every open chat of an active role, and from no other chat", () => {
  const roles = team(
    [
      role("lead", { primaryThreadId: id("lead-main") }),
      role("designer", { primaryThreadId: id("designer-main") }),
      role("retired", { primaryThreadId: id("retired-main"), archived: true }),
    ],
    [
      binding("lead", "lead-main"),
      binding("lead", "lead-room", { studio: true }),
      binding("lead", "lead-earlier"),
      binding("lead", "lead-archived", { archived: true }),
      binding("lead", "other-project"),
      // A stale binding cannot claim another role's own chat.
      binding("lead", "designer-main"),
      binding("retired", "retired-room", { studio: true }),
    ],
  );
  const threads = teammateThreads(roles, [
    shell("lead-main", { hasPendingUserInput: true }),
    shell("lead-room", asking),
    shell("lead-earlier", asking),
    shell("lead-archived", asking),
    shell("other-project", { ...asking, projectId: ProjectId.make("elsewhere") }),
    shell("designer-main", asking),
    shell("retired-main", asking),
    shell("retired-room", asking),
    shell("ordinary-chat", asking),
  ]);
  const child = shell("lead-task", { ...asking, title: "Compile" });
  const asks = teammateAsks(threads, new Map([[id("lead-main"), [child]]]));
  expect(asks.map((ask) => [ask.role.id, ask.thread.threadId, ask.child])).toEqual([
    ["lead", "lead-main", null],
    ["lead", "lead-room", null],
    ["lead", "lead-earlier", null],
    ["designer", "designer-main", null],
    ["lead", "lead-task", "Compile"],
  ]);
});

it("names the role whose chat waits for resources when another chat reports it too", () => {
  const threads = teammateThreads(
    team(
      [
        role("lead", { primaryThreadId: id("lead") }),
        role("tester", { primaryThreadId: id("tester") }),
      ],
      [],
    ),
    [shell("lead"), shell("tester")],
  );
  const entry = {
    id: "heavy:1",
    threadId: id("tester"),
    parentThreadId: id("lead"),
  } as HeadroomEntry;
  const waits = teammateWaits(
    threads,
    new Map([
      [id("lead"), [entry]],
      [id("tester"), [entry]],
    ]),
  );
  expect(waits.map((wait) => [wait.role.id, wait.entry.id])).toEqual([["tester", "heavy:1"]]);
});
