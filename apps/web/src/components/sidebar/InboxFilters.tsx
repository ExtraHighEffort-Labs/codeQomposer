import { useGT, plural, part, n } from "gt-react";
import { Check, ChevronDown, ListFilter } from "lucide-react";
import type { ReactNode } from "react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import type { InboxFilter, InboxPosition } from "./InboxReturn";

function Choice<Key extends string>({
  label,
  value,
  options,
  choose,
}: {
  label: string;
  value: Key;
  options: ReadonlyMap<Key, string>;
  choose: (key: Key) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={
          <button className="fi-choice" type="button" data-active={!!value && value !== "all"} />
        }
      >
        <span>{options.get(value) ?? label}</span>
        <ChevronDown size={13} aria-hidden />
      </MenuTrigger>
      <MenuPopup width="content" align="end" aria-label={label}>
        {Array.from(options, ([key, name]) => (
          <MenuItem key={key} onClick={() => choose(key)}>
            <span className="max-w-72 truncate">{name}</span>
            {value === key && <Check className="ml-auto" />}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function InboxFilters({
  state,
  count,
  projects,
  machines,
  conversations,
  reset,
  sort,
  clear,
  search,
  folders,
}: {
  state: InboxPosition;
  count: number;
  projects: ReadonlyMap<string, string>;
  machines: ReadonlyMap<string, string>;
  conversations: ReadonlyMap<string, string>;
  reset: (next: Partial<InboxPosition>) => void;
  sort: () => void;
  clear: () => void;
  search?: ReactNode;
  folders?: ReactNode;
}) {
  const gt = useGT();
  const options = new Map<InboxFilter, string>([
    ["all", gt`Any request`],
    ["approval", gt`Approvals`],
    ["question", gt`Questions`],
    ["request", gt`Guest messages`],
    ["stopped", gt`Stopped`],
  ]);
  const choices = (entries: ReadonlyMap<string, string>, label: string, selected: string) => {
    const map = new Map([["", label], ...entries]);
    if (selected && !map.has(selected)) map.set(selected, gt`No longer available`);
    return map;
  };
  const orders =
    state.view === "snoozed"
      ? [gt`Soonest first`, gt`Latest first`]
      : [gt`Newest first`, gt`Oldest first`];
  const direction = orders[state.oldest ? 1 : 0];
  const toolbar = (
    <div className="fi-count">
      {folders || (
        <strong role="status">
          {state.view === "inbox"
            ? gt`${{ count }} waiting`
            : state.view === "snoozed"
              ? gt`${{ count }} snoozed`
              : gt`${plural(
                  { count },
                  {
                    one: part`${n} decision`,
                    other: part`${n} decisions`,
                  },
                )}`}
        </strong>
      )}
      <Menu>
        <MenuTrigger render={<button className="fi-choice" type="button" />}>
          {direction}
          <ChevronDown size={13} aria-hidden />
        </MenuTrigger>
        <MenuPopup width="content" align="start">
          {orders.map((name) => (
            <MenuItem
              key={name}
              onClick={() => {
                if (name !== direction) sort();
              }}
            >
              {name}
              {name === direction && <Check className="ml-auto" />}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </div>
  );
  return (
    <div className="fi-filters" role="group" aria-label={gt`Inbox filters`}>
      {!folders && toolbar}
      <div className="fi-picks">
        {search}
        {state.filter !== "all" || state.machine || state.scope || state.conversation ? (
          <button className="fi-choice" type="button" onClick={clear}>
            {gt`Clear filters`}
          </button>
        ) : (
          !search && <ListFilter size={16} aria-hidden />
        )}
        <Choice
          label={gt`Any request`}
          value={state.filter}
          options={options}
          choose={(filter) => reset({ filter })}
        />
        <Choice
          label={gt`All projects`}
          value={state.scope}
          options={choices(projects, gt`All projects`, state.scope)}
          choose={(scope) => reset({ scope, machine: "", conversation: "" })}
        />
        <Choice
          label={gt`All machines`}
          value={state.machine}
          options={choices(machines, gt`All machines`, state.machine)}
          choose={(machine) => reset({ machine, conversation: "" })}
        />
        <Choice
          label={gt`All chats`}
          value={state.conversation}
          options={choices(conversations, gt`All chats`, state.conversation)}
          choose={(conversation) => reset({ conversation })}
        />
      </div>
      {folders && toolbar}
    </div>
  );
}
