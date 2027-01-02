import {
  ProjectId,
  ProjectRole,
  RoleCardDraft,
  type RoleTeam,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import {
  archivedMemoryRole,
  BLANK_ROLE,
  isCitableNote,
  patchRole,
  presetPermission,
  readableRoleMemory,
  ROLE_TEMPLATES,
  roleAvatar,
  roleDraftProblems,
  roleEditState,
  roleMemoryAfterSave,
  roleMemoryDraftState,
  roleDraft,
  roleSlug,
  sameRoleDraft,
} from "./roleCards.ts";

it("keeps the submitted role path when a roster update arrives before a retry", () => {
  const submitted = roleSlug("Reviewer", []);
  expect(roleSlug("Reviewer", ["reviewer"], submitted)).toBe("reviewer");
  expect(roleSlug("Reviewer", ["reviewer"])).toBe("reviewer-2");
});

const decodeRole = Schema.decodeUnknownSync(ProjectRole);
const encodeCard = Schema.encodeSync(RoleCardDraft);

const reviewer: ProjectRole = {
  ...BLANK_ROLE,
  id: "reviewer",
  slug: "reviewer",
  name: "Reviewer",
  shortLabel: "RV",
  instructions: "Check the work.",
  projectId: ProjectId.make("project"),
  rolePath: "cq-internal/roles/reviewer.md",
  revision: 1,
  primaryThreadId: null,
  archived: false,
  unread: 0,
};

it("renames a role from an older host without touching its cadence or its badge", () => {
  const wire = { ...reviewer, sessionCadence: "fresh-per-task" };
  const role = decodeRole(wire);
  const { change } = roleEditState(roleDraft(role), roleDraft(role), roleDraft(role));
  const renamed = change({ name: "Release Checker" }).draft;
  expect(encodeCard(renamed)).toMatchObject({
    name: "Release Checker",
    shortLabel: "RV",
    sessionCadence: "fresh-per-task",
  });
  const plain = roleDraft({ ...reviewer, shortLabel: "RE" });
  expect(roleEditState(plain, plain, plain).change({ name: "Lead Dev" }).draft.shortLabel).toBe(
    "LD",
  );
});

it("keeps the chosen avatar and gives a preset saved before avatars its own", () => {
  const saved = roleDraft(decodeRole(reviewer));
  expect(roleAvatar(saved)).toBe("owl");
  expect(roleAvatar({ ...saved, slug: "auditor" })).toBeNull();
  const chosen = patchRole(saved, { avatar: "fox" });
  expect(sameRoleDraft(saved, chosen)).toBe(false);
  expect(roleAvatar(patchRole(chosen, { name: "Auditor" }))).toBe("fox");
  expect(roleAvatar(patchRole(chosen, { avatar: "initials" }))).toBeNull();
  // A newer client's picture shows as initials here, and an edit sends it back.
  const newer = roleDraft(decodeRole({ ...reviewer, avatar: "sea-otter" }));
  expect(roleAvatar(newer)).toBeNull();
  expect(encodeCard(patchRole(newer, { name: "Auditor" })).avatar).toBe("sea-otter");
});

it("starts new roles in Auto, except a QA preset that runs the product with Full access", () => {
  expect(BLANK_ROLE.permissionMode).toBe("auto");
  expect(ROLE_TEMPLATES.map(({ id, draft }) => [id, draft.permissionMode])).toEqual([
    ["lead-dev", "auto"],
    ["product-qa", "full-access"],
    ["ui-designer", "auto"],
    ["reviewer", "auto"],
  ]);
  for (const permissionMode of ["read-only", "approval-required", "auto", "full-access"] as const) {
    const wire = { ...reviewer, id: "product-qa", slug: "product-qa", permissionMode };
    const saved = roleDraft(decodeRole(wire));
    expect(patchRole(saved, { name: "Auditor" }).permissionMode).toBe(permissionMode);
  }
});

it("never starts a preset above what its agent and organization allow", () => {
  const starts = (
    wanted: RoleCardDraft["permissionMode"],
    supportedRuntimeModes?: ReadonlyArray<RuntimeMode>,
    maxRuntimeMode?: RuntimeMode,
  ) =>
    presetPermission(wanted, {
      provider: supportedRuntimeModes && { supportedRuntimeModes },
      managedPolicy: maxRuntimeMode && {
        organization: "Northwind",
        lockedSettings: [],
        limits: { maxRuntimeMode },
      },
    });
  expect(starts("full-access")).toBe("full-access");
  // An agent that lists no modes offers all of them.
  expect(starts("full-access", [])).toBe("full-access");
  expect(starts("full-access", ["approval-required", "auto"])).toBe("auto");
  expect(starts("full-access", undefined, "auto-accept-edits")).toBe("auto-accept-edits");
  // Nothing it offers fits under the ceiling but Supervised, or nothing does.
  expect(starts("full-access", ["approval-required", "full-access"], "auto")).toBe(
    "approval-required",
  );
  expect(starts("full-access", ["full-access"], "auto")).toBe("approval-required");
  // Every other preset keeps the permission it names.
  expect(starts("auto", ["approval-required"], "auto-accept-edits")).toBe("auto");
});

it("asks about a role that changed underneath an edit, unless the change is that same edit", () => {
  const base = roleDraft(reviewer);
  const mine = { ...base, name: "Checker " };
  expect(roleEditState(base, mine, base)).toMatchObject({ dirty: true, conflict: false });
  expect(roleEditState(base, mine, { ...base, name: "Auditor" })).toMatchObject({
    shown: mine,
    conflict: true,
  });
  // The save went through and only its answer was lost.
  const landed = { ...base, name: "Checker" };
  const retried = roleEditState(base, mine, landed);
  expect(retried).toMatchObject({ shown: landed, dirty: false, conflict: false });
  expect(retried.change({ name: "Checker 2" })).toMatchObject({ base: landed });
});

it("compares tool access as a set and limits explicit choices to 64 distinct servers", () => {
  const selected = patchRole(BLANK_ROLE, { allowedMcpServers: ["two", "one"] });
  const reordered = patchRole(selected, { allowedMcpServers: ["one", "two", "one"] });
  expect(sameRoleDraft(selected, reordered)).toBe(true);
  expect(sameRoleDraft(BLANK_ROLE, patchRole(selected, { allowedMcpServers: [] }))).toBe(false);
  const names = Array.from({ length: 64 }, (_, index) => String(index));
  const problems = (name: string) =>
    roleDraftProblems(patchRole(selected, { allowedMcpServers: [...names, name] }));
  expect(problems("1").allowedMcpServers).toBe(false);
  expect(problems("65").allowedMcpServers).toBe(true);
});

it("never lets a memory draft replace text saved while it was being edited", () => {
  const first = { content: "- One", revision: "1" };
  const second = { content: "- One\n- Two", revision: "2" };
  const opened = { text: first.content, base: first };
  expect(roleMemoryDraftState(opened, second)).toMatchObject({
    text: second.content,
    dirty: false,
    conflict: false,
  });
  const edited = roleMemoryDraftState(opened, first).edit("- Mine");
  expect(roleMemoryDraftState(edited, first)).toMatchObject({ conflict: false, canSave: true });
  const changed = roleMemoryDraftState(edited, second);
  expect(changed).toMatchObject({ text: "- Mine", conflict: true, canSave: false });
  expect(roleMemoryDraftState(changed.edit("- Mine too"), second).conflict).toBe(true);
  const kept = { text: "- Mine", base: second };
  expect(roleMemoryDraftState(kept, second)).toMatchObject({ conflict: false, canSave: true });
  expect(
    readableRoleMemory("Mine\n<!-- cq:auto-memory -->\n- One\n<!-- /cq:auto-memory -->\n"),
  ).toBe("Mine\n- One");
});

it("finishes only the memory text it saved, and keeps what was typed since", () => {
  const first = { content: "- One", revision: "1" };
  const saved = { content: "- Mine", revision: "2" };
  expect(roleMemoryAfterSave({ text: "- Mine", base: first }, "- Mine", "1", saved)).toBeNull();
  expect(roleMemoryAfterSave(null, "- Mine", "1", saved)).toBeNull();
  const newer = roleMemoryAfterSave({ text: "- Mine too", base: first }, "- Mine", "1", saved)!;
  expect(newer).toMatchObject({ text: "- Mine too", base: saved });
  expect(roleMemoryDraftState(newer, saved)).toMatchObject({ conflict: false, canSave: true });
  // The answer can beat the subscription, which is no conflict. A third version still is.
  expect(roleMemoryDraftState(newer, first).conflict).toBe(false);
  expect(roleMemoryDraftState(newer, { content: "- Theirs", revision: "3" }).conflict).toBe(true);
  const retried = { text: saved.content, base: first };
  expect(roleMemoryDraftState(retried, saved)).toMatchObject({ dirty: false, conflict: false });
});

it("keeps an archived role's memory to reading", () => {
  const team = (archived: boolean): RoleTeam => ({
    projectId: reviewer.projectId,
    roles: [{ ...reviewer, archived }],
    bindings: [],
    handoffs: [],
  });
  expect(archivedMemoryRole(team(true), { roleMemory: "reviewer" })?.name).toBe("Reviewer");
  expect(archivedMemoryRole(team(true), {})).toBeUndefined();
  expect(archivedMemoryRole(team(false), { roleMemory: "reviewer" })).toBeUndefined();
});

it("never lets a reply cite a role's memory, on the first page or past it", () => {
  const id = "cq-internal/roles/reviewer.memory.md";
  const note = { id, title: "Memory", summary: "", links: [], modifiedAt: 1, pinned: false };
  expect(isCitableNote({ ...note, roleMemory: "reviewer" })).toBe(false);
  expect(isCitableNote(note)).toBe(true);
  expect(isCitableNote({ id, title: "Memory" })).toBe(false);
  expect(isCitableNote({ id: "cq-internal/Roles/Reviewer.Memory.MD", title: "Memory" })).toBe(
    false,
  );
  expect(isCitableNote({ id: "cq-internal/roles/reviewer.md", title: "Reviewer" })).toBe(true);
});
