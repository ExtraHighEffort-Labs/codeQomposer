import { expect, it } from "vite-plus/test";

import { ProjectId } from "./baseSchemas.ts";
import { resolveStudioRecipient as resolveOn021 } from "./fixtures/studioRouting021.ts";
import type { ProjectRole } from "./roles.ts";
import { resolveStudioRecipient, studioMentionName, studioPostFor } from "./studioRouting.ts";

const role = (slug: string, name: string, patch: Partial<ProjectRole> = {}): ProjectRole => ({
  slug,
  name,
  shortLabel: "R",
  modelSelection: null,
  permissionMode: "auto",
  workspaceMode: "code",
  sessionCadence: "continuous",
  autoRefreshMemory: false,
  instructions: "Work.",
  projectId: ProjectId.make("project"),
  id: slug,
  rolePath: `cq-internal/roles/${slug}.md`,
  revision: 1,
  primaryThreadId: null,
  archived: false,
  unread: 0,
  ...patch,
});
const team = [
  role("reviewer", "Reviewer", { permissionMode: "read-only" }),
  role("ui-designer", "UI Designer"),
  role("lead", "Lead"),
  role("lead-dev", "Lead Dev"),
  role("product-qa", "Product & QA"),
  role("lead-dev-2", "Lead Dev 2", { archived: true }),
  role("api", "API", { archived: true }),
];
const outcome = (roles: readonly ProjectRole[], text: string, targetRoleId?: string) => {
  const sent = resolveStudioRecipient(roles, text, targetRoleId);
  return "error" in sent ? sent.error : [sent.role.id, sent.text];
};

it.each([
  ["Fix the build", ["lead-dev", "Fix the build"]],
  ["@reviewer: check this", ["reviewer", "check this"]],
  ["@Product & QA test it", ["product-qa", "test it"]],
  ["@UI-Designer, draw it", ["ui-designer", "draw it"]],
  ["@Lead Dev ship it", ["lead-dev", "ship it"]],
  // Only the start addresses. A teammate named later stays in the message.
  [
    "I want you to tell @ui designer to change it",
    ["lead-dev", "I want you to tell @ui designer to change it"],
  ],
  ["@lead tell @designer to\n\n  redo it", ["lead", "tell @designer to\n\n  redo it"]],
  ["@Reviewer ask @nobody", ["reviewer", "ask @nobody"]],
  ["Please check, @Lead", ["lead-dev", "Please check, @Lead"]],
  ["@Reviewer's notes are out of date", ["lead-dev", "@Reviewer's notes are out of date"]],
  // Part of a name reaches the one role it fits. A full name comes first.
  ["@designer draw it", ["ui-designer", "draw it"]],
  ["@QA, test it", ["product-qa", "test it"]],
  ["@lead plan it", ["lead", "plan it"]],
  ["@Lead Developer plan it", ["lead-dev", "plan it"]],
  // Text that only looks like a mention
  ["@types/node needs a bump", ["lead-dev", "@types/node needs a bump"]],
  ["`@Reviewer` is a decorator", ["lead-dev", "`@Reviewer` is a decorator"]],
  // Never a guess
  ["@Reviewers check this", "unknown"],
  ["@reviewer-2 check this", "unknown"],
  ["@Lead Dev 2 ship it", "unavailable"],
  ["@API ship it", "unavailable"],
  ["@Reviewer ", "empty"],
  [" \n", "empty"],
])("routes %j", (text, expected) => {
  expect(outcome(team, text)).toEqual(expected);
});

it("sends to the chosen role unless the message opens with another", () => {
  expect(outcome(team, "Ask @lead to check", "reviewer")).toEqual([
    "reviewer",
    "Ask @lead to check",
  ]);
  expect(outcome(team, "@designer draw it", "reviewer")).toEqual(["ui-designer", "draw it"]);
  // A choice that is gone is refused, never sent to someone else.
  expect(outcome(team, "Ship it", "api")).toBe("unavailable");
  expect(outcome(team, "Ship it", "deleted")).toBe("unavailable");
});

it("refuses a short name that fits two roles", () => {
  const designers = [role("ui", "UI Designer"), role("brand", "Brand Designer")];
  expect(outcome(designers, "@designer draw it")).toBe("ambiguous");
  const [ui, brand] = designers as [ProjectRole, ProjectRole];
  expect(outcome([ui, { ...brand, archived: true }], "@designer draw it")).toEqual([
    "ui",
    "draw it",
  ]);
});

it("leaves the lead's written-out name to a role that has it", () => {
  const named = role("staff", "Lead Developer");
  expect(outcome([...team, named], "@lead developer plan it")).toEqual(["staff", "plan it"]);
});

it("falls back only to an active role that can write", () => {
  const [reviewer, designer] = team as [ProjectRole, ProjectRole];
  const lead = role("lead-dev", "Lead Dev", { archived: true });
  expect(outcome([reviewer, lead, designer], "Hi")).toEqual(["ui-designer", "Hi"]);
  expect(outcome([reviewer, lead], "Hi")).toBe("unavailable");
  // A reviewer that can write answers only when nobody else can, whether its ID or name says so.
  const writers = [
    role("reviewer", "Checks", { permissionMode: "auto" }),
    role("second-pair", "Code Reviewer", { permissionMode: "full-access" }),
  ];
  expect(outcome([...writers, designer], "Hi")).toEqual(["ui-designer", "Hi"]);
  expect(outcome([...writers, lead], "Hi")).toEqual(["reviewer", "Hi"]);
  expect(outcome([...writers, designer], "Hi", "reviewer")).toEqual(["reviewer", "Hi"]);
  const previewer = role("previewer", "Previewer");
  expect(outcome([...writers, previewer], "Hi")).toEqual(["previewer", "Hi"]);
});

it("refuses a shared name and offers a mention that reaches each namesake", () => {
  const twins = [role("reviewer", "Reviewer"), role("reviewer-2", "Reviewer")];
  expect(outcome(twins, "@Reviewer check")).toBe("ambiguous");
  for (const twin of twins) {
    expect(outcome(twins, `@${studioMentionName(twins, twin)} check`)).toEqual([twin.id, "check"]);
  }
  expect(studioMentionName(team, team[4]!)).toBe("Product & QA");
});

const post = (text: string, targetRoleId: string) => ({
  projectId: ProjectId.make("project"),
  requestId: "post",
  text,
  targetRoleId,
  delivery: "steer" as const,
});

it.each([
  // What the 0.2.1 host does with the bare text, then with the text it gets now
  ["check this", "reviewer", ["lead-dev", "check this"], ["reviewer", "check this"]],
  ["tell @UI Designer to redo it", "lead", ["ui-designer", "tell to redo it"], "multiple"],
  ["tell @designer to redo it", "lead", "unknown", "unknown"],
  ["Dev builds fail", "lead", ["lead-dev", "Dev builds fail"], ["lead", "Dev builds fail"]],
  ["@designer draw it", "lead", "unknown", ["ui-designer", "draw it"]],
])("sends %j for %s to a 0.2.1 host's right role or none", (text, target, bare, sent) => {
  const on021 = (body: string) => {
    const result = resolveOn021(team, body);
    return "error" in result ? result.error : [result.role.id, result.text];
  };
  expect(on021(text)).toEqual(bare);
  const adapted = studioPostFor({ roles: team }, post(text, target));
  expect(on021(adapted?.text ?? "")).toEqual(sent);
  expect(Object.keys(adapted ?? {})).toEqual(["projectId", "requestId", "text"]);
});

it("changes nothing for a current host, and sends an older one no post without a recipient", () => {
  const input = post("tell @UI Designer to redo it", "lead");
  expect(studioPostFor({ roles: team, studioTarget: true }, input)).toBe(input);
  expect(studioPostFor({ roles: team }, post("Ship it", "api"))).toBeNull();
});
