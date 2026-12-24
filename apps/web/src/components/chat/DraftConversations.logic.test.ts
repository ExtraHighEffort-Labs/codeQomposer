import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { draftPromptLine, recentProjectDraft } from "./DraftConversations.logic";

describe("draftPromptLine", () => {
  it.each([
    ["Fix the login timeout\nthen deploy", "Fix the login timeout"],
    ["/draft-plan i need a website\nwith a shop", "i need a website"],
    ["/draft-plan ", ""],
    ["/draft-planner crashes", "/draft-planner crashes"],
  ])("names the draft %j as its composer shows it", (prompt, line) => {
    expect(draftPromptLine({ prompt, previewAnnotations: [] })).toBe(line);
  });
});

it("offers one unsent draft on this machine and project, leaving the open draft in place", () => {
  const project = {
    environmentId: EnvironmentId.make("desktop"),
    projectId: ProjectId.make("northwind"),
  };
  const session = (day: number) => ({
    ...project,
    threadId: ThreadId.make("thread-" + day),
    createdAt: `2026-12-${day}T00:00:00.000Z`,
  });
  const drafts = {
    open: session(19),
    old: session(10),
    recent: session(12),
    pending: session(14),
    empty: session(15),
    sent: {
      ...session(16),
      promotedTo: { environmentId: project.environmentId, threadId: ThreadId.make("sent") },
    },
    remote: { ...session(17), environmentId: EnvironmentId.make("laptop") },
    other: { ...session(18), projectId: ProjectId.make("scratch") },
  };
  expect(
    recentProjectDraft(drafts, project, "open", (id) => id !== "pending" && id !== "empty"),
  ).toBe("recent");
  expect(recentProjectDraft(drafts, project, "open", (id) => id === "open")).toBe("open");
  expect(recentProjectDraft(drafts, project, "open", () => false)).toBeNull();
});
