import type { ContextMenuItem } from "@t3tools/contracts";

/** In the order a role's chat lists them. `popout` is here only while it leads back from a window. */
const EVERYDAY_ACTIONS: ReadonlyArray<string> = [
  "popout",
  "find",
  "pin",
  "unpin",
  "rename",
  "snooze",
  "unsnooze",
  "copy-thread",
  "archive",
];

/** Submenus that only sort the full thread menu. */
const SECTIONS: ReadonlySet<string> = new Set(["organize", "hand-off", "more"]);

export interface RoleChatMenu<T extends string> {
  readonly everyday: ReadonlyArray<ContextMenuItem<T>>;
  readonly more: ReadonlyArray<ContextMenuItem<T>>;
}

/**
 * The thread menu as a role's chat shows it: everyday actions first, every other one behind More.
 * Only Auto-settle is left out; the command palette still has it.
 */
export function roleChatMenu<T extends string>(
  items: ReadonlyArray<ContextMenuItem<T>>,
): RoleChatMenu<T> {
  const everyday: ContextMenuItem<T>[] = [];
  const more: ContextMenuItem<T>[] = [];
  const add = (item: ContextMenuItem<T>, nested: boolean) => {
    if (item.id === "auto-settle") return;
    const promoted = EVERYDAY_ACTIONS.includes(item.id) && !(nested && item.id === "popout");
    (promoted ? everyday : more).push(item);
  };
  for (const { separatorBefore: _separator, ...item } of items) {
    const children = item.children?.map((child) =>
      item.disabled ? { ...child, disabled: true } : child,
    );
    if (children && SECTIONS.has(item.id)) {
      for (const { separatorBefore: _nested, ...child } of children) add(child, true);
    } else if (children && item.id === "copy") {
      children.filter(({ id }) => id === "copy-thread").forEach((link) => add(link, true));
      const rest = children.filter(({ id }) => id !== "copy-thread");
      if (rest.length > 0) add({ ...item, children: rest }, true);
    } else {
      add(item, false);
    }
  }
  const order = ({ id }: ContextMenuItem<T>) => EVERYDAY_ACTIONS.indexOf(id);
  return {
    everyday: everyday.sort((a, b) => order(a) - order(b)),
    more: more.map((item) => (item.destructive ? { ...item, separatorBefore: true } : item)),
  };
}

export type ThreadTitleRename =
  | { readonly action: "rename"; readonly title: string }
  | { readonly action: "noop" }
  | { readonly action: "reject-empty" };

export function resolveThreadTitleRename(input: {
  readonly title: string;
  readonly originalTitle: string;
}): ThreadTitleRename {
  const title = input.title.trim();
  if (title.length === 0) return { action: "reject-empty" };
  return title === input.originalTitle ? { action: "noop" } : { action: "rename", title };
}
