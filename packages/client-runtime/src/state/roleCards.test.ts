import { expect, it } from "vite-plus/test";

import { BLANK_ROLE, patchRole, roleDraftProblems, roleSlug, sameRoleDraft } from "./roleCards.ts";

it("keeps the submitted role path when a roster update arrives before a retry", () => {
  const submitted = roleSlug("Reviewer", []);
  expect(roleSlug("Reviewer", ["reviewer"], submitted)).toBe("reviewer");
  expect(roleSlug("Reviewer", ["reviewer"])).toBe("reviewer-2");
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
