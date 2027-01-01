import {
  type ManagedPolicySummary,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProjectRole,
  type RoleTeam,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  chatRuntimeMode,
  isRoleEditBlocked,
  resolveThreadRole,
  rolePermissionChoices,
  rolePermissionSave,
  roleProtection,
  roleRequirement,
  roleThreadRuntimeMode,
} from "./roles.ts";

const projectId = ProjectId.make("project-1");
const threadId = ThreadId.make("thread-1");
const role = (patch: Partial<ProjectRole> = {}): ProjectRole => ({
  slug: "engineer",
  name: "Engineer",
  shortLabel: "EN",
  modelSelection: null,
  permissionMode: "auto",
  workspaceMode: "code",
  sessionCadence: "continuous",
  autoRefreshMemory: true,
  allowedMcpServers: ["docs"],
  instructions: "Build it.",
  projectId,
  id: "engineer",
  rolePath: "roles/engineer.md" as ProjectRole["rolePath"],
  revision: 7,
  primaryThreadId: threadId,
  archived: false,
  unread: 0,
  ...patch,
});
const team = (saved: ProjectRole, archivedChat = false): RoleTeam => ({
  projectId,
  roles: [saved],
  bindings: [{ roleId: "engineer", threadId, ...(archivedChat ? { archived: true } : {}) }],
  handoffs: [],
});
const capped: ManagedPolicySummary = {
  organization: "Corp",
  lockedSettings: [],
  limits: { maxRuntimeMode: "auto-accept-edits" },
};
const noAuto = {
  driver: ProviderDriverKind.make("antigravity"),
  design: { available: true, protection: "checked" as const },
  supportedRuntimeModes: ["approval-required", "full-access"] as const,
};

describe("role permissions", () => {
  it("finds a chat's role only in its own project, and locks an archived one", () => {
    const ref = { projectId, threadId };
    expect(resolveThreadRole(team(role()), ref)?.editable).toBe(true);
    expect(resolveThreadRole(team(role({ archived: true })), ref)?.editable).toBe(false);
    expect(resolveThreadRole(team(role(), true), ref)?.editable).toBe(false);
    expect(
      resolveThreadRole(team(role()), { projectId, threadId: ThreadId.make("other") }),
    ).toBeNull();
    expect(
      resolveThreadRole(team(role()), { projectId: ProjectId.make("project-2"), threadId }),
    ).toBeNull();
  });

  it("saves only the permission, against the revision that was shown", () => {
    const { projectId: _, id: _id, ...shown } = role();
    const save = rolePermissionSave(role(), "read-only");
    expect(save.expectedRevision).toBe(7);
    expect(shown).toMatchObject({ ...save.role, permissionMode: "auto" });
    expect(save.role.permissionMode).toBe("read-only");
  });

  it.each([
    ["read-only", {}, "approval-required"],
    ["full-access", { managedPolicy: capped }, "auto-accept-edits"],
    ["auto", { provider: noAuto }, "approval-required"],
    // The capped mode is one the agent lacks too, so it narrows again.
    ["full-access", { managedPolicy: capped, provider: noAuto }, "approval-required"],
    ["full-access", { provider: noAuto }, "full-access"],
  ] as const)("runs %s without widening it", (permission, options, expected) => {
    expect(roleThreadRuntimeMode(permission, options)).toBe(expected);
  });

  it("ignores a role chat's old draft mode, and never raises a chat whose role is unknown", () => {
    const send = (
      saved: Parameters<typeof chatRuntimeMode>[0]["role"],
      draftMode: "approval-required" | "full-access",
    ) => chatRuntimeMode({ role: saved, draftMode, threadMode: "auto" });
    expect(send({ role: role(), editable: true }, "full-access")).toBe("auto");
    expect(send("loading", "full-access")).toBe("auto");
    expect(send("loading", "approval-required")).toBe("approval-required");
    expect(send(null, "full-access")).toBe("full-access");
  });

  it("rules out modes above the ceiling and read-only on an agent that can't hold it", () => {
    const unavailable = (options: Parameters<typeof rolePermissionChoices>[0]) =>
      rolePermissionChoices(options).flatMap((choice) =>
        choice.unavailable ? [[choice.mode, choice.unavailable]] : [],
      );
    const enforced = { ...noAuto, design: { available: true, protection: "enforced" as const } };
    expect(unavailable({ current: "auto", managedPolicy: capped, provider: enforced })).toEqual([
      ["auto", "policy"],
      ["full-access", "policy"],
    ]);
    // Refusing what an agent asks for doesn't lock the project. Every other permission stays open.
    expect(unavailable({ current: "read-only", provider: noAuto })).toEqual([
      ["read-only", "protection"],
    ]);
    expect(
      unavailable({ current: "auto", provider: { ...noAuto, design: { available: false } } }),
    ).toEqual([["read-only", "protection"]]);
    // An older host sends no protection and means enforced.
    const older = { ...noAuto, design: { available: true } };
    expect(unavailable({ current: "auto", provider: older })).toEqual([]);
    expect(
      unavailable({
        current: "auto",
        provider: { ...older, supportedRuntimeModes: ["full-access"] },
      }),
    ).toEqual([["read-only", "protection"]]);
    expect(unavailable({ current: "auto" })).toEqual([]);
  });
});

describe("role protection", () => {
  const provider = (
    driver: string,
    design?: ServerProvider["design"],
    supportedRuntimeModes?: ServerProvider["supportedRuntimeModes"],
  ) => ({
    driver: ProviderDriverKind.make(driver),
    ...(design && { design }),
    ...(supportedRuntimeModes && { supportedRuntimeModes }),
  });
  const checked = { available: true, protection: "checked" } as const;

  it.each([
    [provider("claudeAgent", { available: true, protection: "enforced" }), "enforced", "enforced"],
    // An older server sends no protection and means "enforced".
    [provider("claudeAgent", { available: true }), "enforced", "enforced"],
    [provider("claudeAgent", { available: true }, ["full-access"]), "unavailable", "unavailable"],
    [provider("antigravity", checked), "unavailable", "checked"],
    [provider("muse", checked), "unavailable", "checked"],
    [provider("codex", checked), "unavailable", "checked"],
    [provider("codex", { available: false, protection: "checked" }), "unavailable", "unavailable"],
    [provider("grok"), "unavailable", "unavailable"],
  ] as const)(
    "tells whether %o can hold a read-only or a design role",
    (agent, readOnly, design) => {
      expect(roleProtection(agent, "read-only")).toBe(readOnly);
      expect(roleProtection(agent, "design")).toBe(design);
    },
  );

  it("asks a read-only designer's agent for read-only, and a coding role's for nothing", () => {
    expect(roleRequirement({ permissionMode: "read-only", workspaceMode: "design" })).toBe(
      "read-only",
    );
    expect(roleRequirement({ permissionMode: "auto", workspaceMode: "design" })).toBe("design");
    expect(roleRequirement({ permissionMode: "auto", workspaceMode: "code" })).toBeNull();
  });

  it("refuses an edit that puts a read-only role on an agent without the lock, not later edits", () => {
    const agent = provider("antigravity", checked);
    const modelSelection = { instanceId: ProviderInstanceId.make("antigravity"), model: "m" };
    const reader = role({ permissionMode: "read-only", modelSelection });
    expect(isRoleEditBlocked(null, reader, agent)).toBe(true);
    expect(isRoleEditBlocked({ ...reader, permissionMode: "auto" }, reader, agent)).toBe(true);
    expect(isRoleEditBlocked({ ...reader, modelSelection: null }, reader, agent)).toBe(true);
    expect(isRoleEditBlocked(reader, { ...reader, name: "Renamed" }, agent)).toBe(false);
    expect(isRoleEditBlocked(reader, { ...reader, permissionMode: "auto" }, agent)).toBe(false);
    expect(isRoleEditBlocked(null, reader, undefined)).toBe(false);
  });
});
