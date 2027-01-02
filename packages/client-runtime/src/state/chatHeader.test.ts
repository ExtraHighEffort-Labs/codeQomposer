import type { ContextMenuItem } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { roleChatMenu } from "./chatHeader.ts";

const item = (id: string, rest: Partial<ContextMenuItem> = {}): ContextMenuItem => ({
  id,
  label: id,
  ...rest,
});
const ids = (items: ReadonlyArray<ContextMenuItem>): string[] =>
  items.flatMap(({ id, children }) => [id, ...ids(children ?? [])]);

const full = [
  item("find"),
  item("pin"),
  item("settle"),
  item("snooze", { children: [item("snooze:hour"), item("snooze:custom")] }),
  item("rename", { separatorBefore: true }),
  item("organize", { children: [item("group"), item("move-workspace")] }),
  item("hand-off", {
    disabled: true,
    children: [item("continue-elsewhere"), item("share-guest")],
  }),
  item("copy", { children: [item("copy-thread"), item("copy-thread-id"), item("copy-path")] }),
  item("more", {
    children: [
      item("new-thread-on-branch"),
      item("popout"),
      item("auto-settle", {
        children: [item("auto-settle:enabled"), item("auto-settle:disabled")],
      }),
      item("usage"),
      item("project-settings"),
    ],
  }),
  item("archive", { separatorBefore: true }),
  item("delete", { destructive: true }),
];

it("keeps every thread action of a role's chat but Auto-settle", () => {
  const { everyday, more } = roleChatMenu(full);

  expect(everyday.map(({ id }) => id)).toEqual([
    "find",
    "pin",
    "rename",
    "snooze",
    "copy-thread",
    "archive",
  ]);
  const sections = ["organize", "hand-off", "more"];
  expect(ids([...everyday, ...more]).toSorted()).toEqual(
    ids(full)
      .filter((id) => !id.startsWith("auto-settle") && !sections.includes(id))
      .toSorted(),
  );
  // A section's entries leave it, so they carry its lock with them.
  expect(more.filter(({ disabled }) => disabled).map(({ id }) => id)).toEqual([
    "continue-elsewhere",
    "share-guest",
  ]);
});

it("leads with the way back while the chat is in its own window", () => {
  const { everyday } = roleChatMenu([item("popout"), item("find"), item("more", { children: [] })]);
  expect(everyday.map(({ id }) => id)).toEqual(["popout", "find"]);
});
