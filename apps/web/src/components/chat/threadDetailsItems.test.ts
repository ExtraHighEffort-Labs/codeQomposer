import { describe, expect, it } from "vite-plus/test";

import { threadDetailsColumnStarts } from "./threadDetailsCardLayout";
import {
  groupThreadDetailsBlocks,
  moveThreadDetailsBlock,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";

describe("thread details items", () => {
  it.each([
    { items: {}, usage: true, machineLoad: true, gitActions: true, repositories: true },
    {
      items: { usage: false, machineLoad: false, retired: false, gitActions: false },
      usage: false,
      machineLoad: false,
      gitActions: false,
      repositories: false,
    },
  ])("shows Usage, Context and Machine load until turned off: %o", (row) => {
    const visibility = resolveThreadDetailsVisibility({ threadDetailsItems: row.items });
    expect(visibility.usage).toBe(row.usage);
    expect(visibility.context).toBe(true);
    expect(visibility.machineLoad).toBe(row.machineLoad);
    expect(visibility.servers).toBe(true);
    expect(visibility.gitActions).toBe(row.gitActions);
    expect(visibility.branch).toBe(true);
    expect(visibility.changes).toBe(true);
    expect(visibility.repositories).toBe(row.repositories);
  });

  it.each([{}, { gitActions: false }, { gitActions: true, repositories: false }])(
    "keeps Repositories where it was when Git actions changes: %o",
    (items) => {
      const settings = { threadDetailsItems: items };
      const before = resolveThreadDetailsVisibility(settings);
      const gitActions = THREAD_DETAILS_ITEMS.find((item) => item.id === "gitActions")!;
      const after = resolveThreadDetailsVisibility({
        ...settings,
        threadDetailsItems: setThreadDetailsItem(settings, gitActions, !before.gitActions),
      });
      expect(after.gitActions).toBe(!before.gitActions);
      expect(after.repositories).toBe(before.repositories);
    },
  );

  it("orders blocks from the saved list, keeping unknown ids out and missing ones near their default neighbor", () => {
    expect(
      resolveThreadDetailsOrder({
        threadDetailsOrder: ["relationships", "retired", "environment", "branch", "relationships"],
      }),
    ).toEqual([
      "relationships",
      "tasks",
      "usage",
      "context",
      "machineLoad",
      "environment",
      "workspace",
      "openIn",
      "scripts",
      "branch",
      "git",
      "repositories",
      "servers",
      "automations",
    ]);
  });

  it("keeps the saved order and adjacent workspace controls together across columns", () => {
    const runs = groupThreadDetailsBlocks([
      "usage",
      "environment",
      "workspace",
      "context",
      "branch",
    ]);
    expect(runs.map((run) => run.map((block) => block.id))).toEqual([
      ["usage"],
      ["environment", "workspace"],
      ["context"],
      ["branch"],
    ]);
    expect(groupThreadDetailsBlocks(["usage", "context", "machineLoad"])).toHaveLength(2);
    const heights = [60, 60, 300, 200];
    expect([...threadDetailsColumnStarts(heights, 1)]).toEqual([]);
    expect([...threadDetailsColumnStarts(heights, 2)]).toEqual([3]);
    expect([...threadDetailsColumnStarts(heights, 3)]).toEqual([2, 3]);
    expect([...threadDetailsColumnStarts([60, 300], 4)]).toEqual([1]);
  });

  it("saves an order equal to the default as empty", () => {
    const order = resolveThreadDetailsOrder({ threadDetailsOrder: [] });
    const moved = moveThreadDetailsBlock(order, "usage", "environment");
    expect(moved[0]).toBe("usage");
    expect(
      moveThreadDetailsBlock(
        resolveThreadDetailsOrder({ threadDetailsOrder: moved }),
        "usage",
        "tasks",
      ),
    ).toEqual([]);
    expect(moveThreadDetailsBlock(order, "environment", "workspace").slice(0, 2)).toEqual([
      "workspace",
      "environment",
    ]);
  });
});
