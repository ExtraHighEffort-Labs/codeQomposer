import {
  type ManagedPolicySummary,
  ProjectId,
  type ProjectRole,
  type RoleTeam,
  type ServerConfig,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { chatRuntimeMode, roleBlockingSend, threadRoleState } from "./roles.ts";

const ref = { projectId: ProjectId.make("project"), threadId: ThreadId.make("chat") };
const role = {
  id: "reviewer",
  projectId: ref.projectId,
  permissionMode: "read-only",
  revision: 3,
  archived: false,
} as ProjectRole;
const team = (card = role): RoleTeam => ({
  projectId: ref.projectId,
  roles: [card],
  bindings: [{ roleId: role.id, threadId: ref.threadId }],
  handoffs: [],
});

it("shows this device's save only until the live role catches up", () => {
  const saved: ProjectRole = { ...role, permissionMode: "auto", revision: 4 };
  const newer: ProjectRole = { ...role, permissionMode: "full-access", revision: 5 };
  expect(threadRoleState(team(), ref, saved)).toMatchObject({ role: saved, editable: true });
  expect(threadRoleState(team(newer), ref, saved)).toMatchObject({ role: newer });
  expect(threadRoleState({ ...team(), bindings: [] }, ref, saved)).toBeNull();
});

it("runs a role's chat with the role's permissions, never a leftover pick", () => {
  const mode = (input: Partial<Parameters<typeof chatRuntimeMode>[0]>) =>
    chatRuntimeMode({
      role: null,
      draftMode: "full-access",
      threadMode: "auto-accept-edits",
      managedPolicy: undefined,
      provider: undefined,
      ...input,
    });
  const bound = (permissionMode: ProjectRole["permissionMode"]) =>
    threadRoleState(team({ ...role, permissionMode }), ref, null);

  expect(mode({ role: bound("read-only") })).toBe("approval-required");
  expect(mode({ role: bound("auto") })).toBe("auto");
  const provider = {
    supportedRuntimeModes: ["approval-required", "full-access"],
  } as unknown as ServerProvider;
  expect(mode({ role: bound("auto"), provider })).toBe("approval-required");
  const managedPolicy = {
    organization: "Acme",
    limits: { maxRuntimeMode: "auto-accept-edits" },
  } as ManagedPolicySummary;
  expect(mode({ role: bound("full-access"), managedPolicy })).toBe("auto-accept-edits");

  expect(mode({})).toBe("full-access");
  expect(mode({ draftMode: undefined })).toBe("auto-accept-edits");
  expect(mode({ role: "loading" })).toBe("auto-accept-edits");
  expect(mode({ role: "loading", draftMode: "approval-required" })).toBe("approval-required");
});

it("holds a read-only role's message from an agent without enforced protection", () => {
  const config = (provider: object) =>
    ({
      providers: [{ instanceId: "agent", enabled: true, ...provider }],
    }) as unknown as ServerConfig;
  const checked = config({
    driver: "kiro",
    design: { available: true, protection: "checked" },
  });
  const card = (patch: Partial<ProjectRole> = {}) =>
    threadRoleState(team({ ...role, ...patch }), ref, null);

  for (const workspaceMode of ["code", "design", "swarm"] as const) {
    expect(roleBlockingSend(card({ workspaceMode }), checked, "agent")?.id).toBe(role.id);
  }
  expect(roleBlockingSend(card(), config({ driver: "kiro" }), "agent")?.id).toBe(role.id);
  // An older host leaves protection out and means enforced.
  const enforced = config({ driver: "codex", design: { available: true } });
  expect(roleBlockingSend(card(), enforced, "agent")).toBeNull();

  expect(
    roleBlockingSend(card({ permissionMode: "auto", workspaceMode: "design" }), checked, "agent"),
  ).toBeNull();
  expect(roleBlockingSend(null, checked, "agent")).toBeNull();
  expect(roleBlockingSend("loading", checked, "agent")).toBeNull();
  expect(roleBlockingSend(card(), null, "agent")).toBeNull();
});
