import { expect, it } from "vite-plus/test";

import { ProjectId } from "./baseSchemas.ts";
import type { ProjectRole } from "./roles.ts";
import { resolveStudioRecipient, studioMentionName } from "./studioRouting.ts";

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
const outcome = (roles: readonly ProjectRole[], text: string) => {
  const sent = resolveStudioRecipient(roles, text);
  return "error" in sent ? sent.error : [sent.role.id, sent.text];
};

it.each([
  ["Fix the build", ["lead-dev", "Fix the build"]],
  ["@reviewer: check this", ["reviewer", "check this"]],
  ["@Product & QA test it", ["product-qa", "test it"]],
  ["@UI-Designer, draw it", ["ui-designer", "draw it"]],
  ["Can you @ui designer draw it?", ["ui-designer", "Can you draw it?"]],
  ["Please check, @Lead", ["lead", "Please check,"]],
  ["@Lead Dev ship it", ["lead-dev", "ship it"]],
  ["@Reviewer look again, @reviewer", ["reviewer", "look again, @reviewer"]],
  ["请@Reviewer 检查", ["reviewer", "请 检查"]],
  // Text that only looks like a mention
  ["Mail reviewer@example.com", ["lead-dev", "Mail reviewer@example.com"]],
  ["Bump @types/node", ["lead-dev", "Bump @types/node"]],
  ["Drop `@Injectable` here", ["lead-dev", "Drop `@Injectable` here"]],
  ["See https://x.test/@reviewer", ["lead-dev", "See https://x.test/@reviewer"]],
  // Never a guess
  ["@Reviewers check this", "unknown"],
  ["@reviewer-2 check this", "unknown"],
  ["@Reviewer ask @nobody", "unknown"],
  ["@Lead Dev 2 ship it", "unavailable"],
  ["@API ship it", "unavailable"],
  ["@Reviewer and @Lead Dev check this", "multiple"],
  ["@Reviewer/@Lead Dev check this", "multiple"],
  ["@Reviewer ", "empty"],
  [" \n", "empty"],
])("routes %j", (text, expected) => {
  expect(outcome(team, text)).toEqual(expected);
});

it("falls back only to an active role that can write", () => {
  const [reviewer, designer] = team as [ProjectRole, ProjectRole];
  const lead = role("lead-dev", "Lead Dev", { archived: true });
  expect(outcome([reviewer, lead, designer], "Hi")).toEqual(["ui-designer", "Hi"]);
  expect(outcome([reviewer, lead], "Hi")).toBe("unavailable");
});

it("refuses a shared name and offers a mention that reaches each namesake", () => {
  const twins = [role("reviewer", "Reviewer"), role("reviewer-2", "Reviewer")];
  expect(outcome(twins, "@Reviewer check")).toBe("ambiguous");
  for (const twin of twins) {
    expect(outcome(twins, `@${studioMentionName(twins, twin)} check`)).toEqual([twin.id, "check"]);
  }
  expect(studioMentionName(team, team[4]!)).toBe("Product & QA");
});
