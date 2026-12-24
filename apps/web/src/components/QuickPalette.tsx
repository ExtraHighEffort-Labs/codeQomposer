import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import {
  findSearchTokenRanges,
  foldSearchQuery,
  splitSearchText,
  threadRecentUse,
} from "@t3tools/shared/paletteSearch";
import { useGT, plural, part as gtPart, n } from "gt-react";
import {
  ArrowDownWideNarrowIcon,
  ArrowUpNarrowWideIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleXIcon,
  CornerDownLeftIcon,
  HistoryIcon,
  LaptopIcon,
  MessagesSquareIcon,
  MonitorIcon,
  PinIcon,
  PinOffIcon,
  RotateCwIcon,
  SearchIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { glideContentHeight } from "../lib/motion";
import { useEnvironments } from "../state/environments";
import type { useThreadSearch } from "../state/queries";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { environmentCatalog } from "../connection/catalog";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import { isThreadRoutePathname } from "../threadRoutes";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { findForMessageMatch } from "./chat/threadFindStore";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { startPaletteThreadDrag } from "./CommandPalette.drag";
import type {
  CommandPaletteActionItem,
  CommandPaletteGroup,
  CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import {
  historyKey,
  rememberSearch,
  type QuickSearchState,
  type QuickTab,
} from "./QuickPaletteHistory";
import { groupPostcard } from "./sidebar/Postcard.logic";
import { PostcardArt, postcardBackground } from "./sidebar/PostcardArt";
import { useResultsDrawer } from "./sidebar/useResultsDrawer";
import { stepWorkspaceHighlight } from "./sidebar/WorkspaceExplorer.logic";
import { SearchMatchHintLine } from "./ThreadSearchMatch";
import "./QuickPalette.css";

type Item = CommandPaletteActionItem | CommandPaletteSubmenuItem;
interface Props {
  readonly query: string;
  readonly machine: EnvironmentId | null;
  readonly tab: QuickTab;
  readonly setMachine: (machine: EnvironmentId | null) => void;
  readonly setTab: (tab: QuickTab) => void;
  readonly onQueryChange: (query: string, target: EventTarget | null) => void;
  readonly execute: (item: Item, search: QuickSearchState) => void;
  readonly onShortcut: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onClose: () => void;
  /** The user moved to a row, so later results must not reorder the list. */
  readonly onHighlight: (value: string) => void;
  readonly groups: readonly CommandPaletteGroup[];
  readonly projects: readonly CommandPaletteActionItem[];
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly recent: readonly CommandPaletteActionItem[];
  readonly threads: readonly CommandPaletteActionItem[];
  readonly messageSearch: ReturnType<typeof useThreadSearch>;
  readonly restored: QuickSearchState | undefined;
}

function Marked({ text, query }: { text: string; query: string }) {
  if (!query) return text;
  return splitSearchText(text, findSearchTokenRanges(text, foldSearchQuery(query))).map((part) =>
    part.highlighted ? <mark key={part.start}>{part.text}</mark> : part.text,
  );
}

function Stamp({ group }: { group: SidebarProjectSnapshot }) {
  const artwork = groupPostcard(group);
  return (
    <span
      data-quick-stamp=""
      data-postcard={postcardBackground(artwork, group.projectKey)}
      aria-hidden="true"
    >
      {artwork?.kind === "drawing" && <PostcardArt drawing={artwork.drawing} />}
    </span>
  );
}

function useQuickGroups(props: Props, tab: QuickTab, query: string, newestFirst: boolean) {
  const gt = useGT();
  // Whole-name matches arrive in their own `-exact` group, ahead of the section's other rows.
  const itemsOf = (...keys: readonly string[]) =>
    keys.flatMap((key) =>
      props.groups
        .filter((group) => group.value === `${key}-exact` || group.value === key)
        .flatMap((group) => group.items),
    );
  const groups: CommandPaletteGroup[] = [];
  const add = (value: string, label: string, items: readonly Item[]) => {
    if (items.length) groups.push({ value, label, items });
  };
  const actions = itemsOf("actions");
  if (tab === "all" && !query) {
    add("recent", gt`Recent chats`, props.recent.slice(0, 3));
    const quick = [
      actions.find((item) => item.value === "action:new-thread") ??
        actions.find((item) => item.value === "action:new-thread-in") ??
        actions.find((item) => item.value === "action:add-project"),
      actions.find((item) => item.value === "workspace:terminal"),
      actions.find((item) => item.value === "workspace:shortcuts"),
    ];
    add(
      "quick",
      gt`Quick actions`,
      quick.filter((item): item is Item => !!item),
    );
    return groups;
  }
  if (tab === "projects" || tab === "all")
    add("projects", gt`Projects`, query ? itemsOf("projects-search") : props.projects);
  if (tab === "chats" || tab === "all")
    add(
      "chats",
      gt`Chats`,
      query
        ? itemsOf("threads-search")
        : props.threads
            .toSorted(
              (a, b) =>
                (b.threadSearch ? threadRecentUse(b.threadSearch) : 0) -
                (a.threadSearch ? threadRecentUse(a.threadSearch) : 0),
            )
            .slice(0, 50),
    );
  if (tab === "messages" || tab === "all") {
    const hits = itemsOf("threads-message-phrases", "threads-messages");
    add(
      "messages",
      gt`Messages`,
      hits.toSorted(
        (a, b) =>
          (newestFirst ? 1 : -1) *
          (b.threadContentMatch?.createdAt ?? "").localeCompare(
            a.threadContentMatch?.createdAt ?? "",
          ),
      ),
    );
  }
  if (tab === "commands" || tab === "all") {
    for (const group of props.groups) {
      const value = group.value.replace(/-exact$/, "");
      if (
        [
          "threads-search",
          "threads-messages",
          "threads-message-phrases",
          "projects-search",
          "recent-threads",
        ].includes(value) ||
        groups.some((added) => added.value === value)
      )
        continue;
      add(value, value === "actions" ? gt`Commands` : group.label, itemsOf(value));
    }
  }
  return groups;
}

function useMachineSources(
  machine: EnvironmentId | null,
  search: Props["messageSearch"],
  rows: readonly Item[],
) {
  const { environments } = useEnvironments();
  return environments
    .filter((env) => !machine || env.environmentId === machine)
    .map((env) => {
      const id = env.environmentId;
      const response = search.sources.find((source) => source.environmentId === id);
      const status =
        env.connection.phase !== "connected"
          ? "offline"
          : (response?.status ?? (search.isPending ? "waiting" : "ready"));
      const count = rows.filter((item) => item.projectRef?.environmentId === id).length;
      return { id, label: env.label, count, status };
    });
}

type MachineSources = ReturnType<typeof useMachineSources>;
const onlyWaiting = (sources: MachineSources) =>
  sources.every(({ status }) => status === "ready" || status === "waiting");

function MachineStatus({
  search,
  sources,
}: {
  search: Props["messageSearch"];
  sources: MachineSources;
}) {
  const retry = useAtomCommand(environmentCatalog.retryNow);
  const gt = useGT();
  if (!sources.some((source) => source.status !== "ready")) return null;
  return (
    <div data-quick-machines={onlyWaiting(sources) ? "waiting" : ""} role="status">
      {sources.map(({ id, label, count, status }) => (
        <div key={id} data-source={status}>
          {status === "offline" ? <LaptopIcon /> : <MonitorIcon />}
          <strong>{label}</strong>
          <i />
          {status === "offline"
            ? gt`Offline`
            : status === "failed"
              ? gt`Search failed`
              : status === "waiting"
                ? gt`Searching…`
                : gt`${plural(
                    { count },
                    {
                      one: gtPart`${n} result`,
                      other: gtPart`${n} results`,
                    },
                  )}`}
          {(status === "failed" || status === "offline") && (
            <button
              type="button"
              aria-label={gt`Retry ${{ machine: label }}`}
              onClick={() => {
                if (status === "failed") search.retry(id);
                else void retry(id);
              }}
            >
              <RotateCwIcon />
              {gt`Retry`}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** Slides in again when it or a group above it changes, so late message hits leave the rows above still. */
function ResultGroup({
  label,
  rows,
  arrived,
  children,
}: {
  label: string;
  /** Every row from the top of the list to the end of this group. */
  rows: readonly Item[];
  /** The results changed since the palette opened, so a group that shows up now slides in too. */
  arrived: boolean;
  children: ReactNode;
}) {
  const drawer = useResultsDrawer(rows.map((item) => item.value));
  const [slidesIn] = useState(arrived);
  return (
    <div role="group" aria-label={label} data-results-drawer={drawer ?? (slidesIn ? 0 : undefined)}>
      {children}
    </div>
  );
}

export function QuickPalette(props: Props) {
  const { query, machine, messageSearch } = props;
  const [restored] = useState(props.restored);
  const gt = useGT();
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const keyboard = useRef(true);
  const pendingScroll = useRef(restored?.scroll);
  const { environments } = useEnvironments();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const forward = shortcutLabelForCommand(keybindings, "navigation.forward");
  const [newest, setNewest] = useState(restored?.newestFirst ?? true);
  const [selected, setSelected] = useState<string | null>(restored?.selected ?? null);
  const [returned, setReturned] = useState(!!restored?.last);
  const scope: QuickTab = query.startsWith(">") ? "commands" : props.tab;
  const text = (query.startsWith(">") ? query.slice(1) : query).trim();
  const tabs: Record<QuickTab, string> = {
    all: gt`All`,
    projects: gt`Projects`,
    chats: gt`Chats`,
    messages: gt`Messages`,
    commands: gt`Commands`,
  };
  const groups = useQuickGroups(props, scope, text, newest);
  const rows = groups.flatMap((group) => group.items);
  const arrived = useResultsDrawer(rows.map((item) => item.value)) !== undefined;
  const rowIndices = new Map(rows.map((item, index) => [item, index]));
  const last = returned ? restored?.last : undefined;
  const highlighted = rows.findIndex((row) => row.value === selected);
  const active = selected === null && rows.length ? 0 : highlighted;
  const byProject = new Map(
    props.projectGroups.flatMap((group) =>
      group.memberProjectRefs.map(
        (ref) => [JSON.stringify([ref.environmentId, ref.projectId]), group] as const,
      ),
    ),
  );
  const names = new Map(environments.map((env) => [env.environmentId, env.label]));
  const rowId = (index: number) => `${id}-option-${index}`;
  const showStatus = scope !== "commands";
  const sources = useMachineSources(machine, messageSearch, rows);
  const waitingFor = sources.filter((source) => source.status === "waiting");
  const previous = rows.find((item) => item.value === restored?.selected);
  const hot = rows[active];
  // Keep Enter on the same row if a slower host inserts a result above it.
  if (hot && selected === null && messageSearch.isPending) setSelected(hot.value);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore input focus and the text selection after returning from a result or a picker
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    if (restored?.selection) input.current?.setSelectionRange(...restored.selection);
  }, [restored]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the selected option visible after keyboard moves and late machine results
  useLayoutEffect(() => {
    const scroller = list.current;
    if (!scroller || active < 0 || !keyboard.current) return;
    if (pendingScroll.current !== undefined) {
      scroller.scrollTop = pendingScroll.current;
      if (!messageSearch.isPending || scroller.scrollTop >= pendingScroll.current)
        pendingScroll.current = undefined;
    }
    scroller.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, messageSearch.isPending]);

  function stopFollowingSelection() {
    pendingScroll.current = undefined;
    keyboard.current = false;
  }
  function reset() {
    pendingScroll.current = undefined;
    keyboard.current = true;
    setSelected(null);
    setReturned(false);
    if (list.current) list.current.scrollTop = 0;
  }
  function changeTab(tab: QuickTab) {
    reset();
    props.setTab(tab);
    if (query.startsWith(">")) props.onQueryChange(text, input.current);
    input.current?.focus();
  }
  function choose(item: Item) {
    if (item.disabled) return;
    const ref = item.threadRef;
    const match = item.threadContentMatch;
    const search: QuickSearchState = {
      query,
      tab: props.tab,
      machine,
      newestFirst: newest,
      selected: item.value,
      scroll: list.current?.scrollTop ?? 0,
      selection: [
        input.current?.selectionStart ?? query.length,
        input.current?.selectionEnd ?? query.length,
      ],
      ...(ref
        ? {
            last: {
              title: item.threadSearch?.title ?? "",
              message: !!match,
              time: match?.createdAt
                ? new Date(match.createdAt).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })
                : (item.timestamp ?? ""),
            },
          }
        : {}),
    };
    if (item.kind === "submenu" || item.keepOpen) {
      props.execute(item, search);
      return;
    }
    const source = historyKey(router);
    const sourceIndex = router.history.location.state.__TSR_index;
    props.execute(
      {
        ...item,
        run: async () => {
          await item.run();
          const destination = historyKey(router);
          if (ref && !isThreadRoutePathname(router.state.location.pathname, ref)) return;
          const index = router.history.location.state.__TSR_index;
          const sameThread = ref && index === sourceIndex;
          if (!sameThread && index !== sourceIndex + 1) return;
          rememberSearch({
            source: sameThread ? destination : source,
            sourceIndex,
            destination,
            search,
            ...(ref
              ? { thread: ref, ...(match ? { find: findForMessageMatch(match, match.query) } : {}) }
              : { thread: null }),
          });
        },
      },
      search,
    );
  }
  function keydown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Escape") event.stopPropagation();
      return;
    }
    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: { editableFocus: true },
    });
    if (command === "navigation.forward" && last) {
      event.preventDefault();
      event.stopPropagation();
      if (previous) choose(previous);
      return;
    }
    if (command === "thread.pin") {
      event.preventDefault();
      event.stopPropagation();
      if (hot?.kind === "action") hot.pin?.toggle();
      return;
    }
    if (
      event.key === "Enter" &&
      (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (last) props.onClose();
        else if (query.startsWith(">")) changeTab("all");
        else if (query) {
          reset();
          props.onQueryChange("", event.currentTarget);
        } else if (scope !== "all") changeTab("all");
        else if (machine) {
          reset();
          props.setMachine(null);
        } else props.onClose();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        pendingScroll.current = undefined;
        keyboard.current = true;
        const next = stepWorkspaceHighlight(
          active,
          rows.length,
          event.key === "ArrowDown" ? 1 : -1,
        );
        setSelected(rows[next]?.value ?? null);
        if (rows[next]) props.onHighlight(rows[next].value);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        if (hot && !event.repeat) choose(hot);
        return;
      }
    }
    props.onShortcut(event);
  }
  function renderRow(item: Item, section: string, index: number) {
    const ref = item.projectRef;
    const project = ref
      ? byProject.get(JSON.stringify([ref.environmentId, ref.projectId]))
      : undefined;
    const location = ref
      ? (names.get(ref.environmentId) ?? gt({ context: "machine location" })`Remote`)
      : "";
    const match = item.threadContentMatch;
    const selectedRow = active === index;
    const command = !["chats", "messages", "recent", "projects"].includes(section);
    const stamp = section === "recent" || section === "projects" || section === "chats";
    const pin = item.kind === "action" ? item.pin : undefined;
    const keys = item.shortcutCommand
      ? shortcutLabelForCommand(keybindings, item.shortcutCommand)
      : null;
    const type =
      section !== "quick"
        ? null
        : item.value === "workspace:terminal"
          ? gt`Tool`
          : item.value === "workspace:shortcuts"
            ? gt`Settings`
            : gt`Command`;
    const title =
      section === "quick" && item.value === "action:new-thread"
        ? gt`New thread`
        : (item.searchTitle ?? item.title);
    const name = project?.displayName ?? item.threadSearch?.projectTitle;
    return (
      <div key={item.value} data-quick-item="">
        <div
          role="option"
          id={rowId(index)}
          aria-selected={selectedRow}
          aria-disabled={item.disabled}
          data-highlighted={selectedRow ? "" : undefined}
          data-quick-row={command ? "command" : section}
          data-restored={last && selectedRow && previous === item ? "" : undefined}
          onPointerMove={(event) => {
            if (event.pointerType === "mouse" && (event.movementX || event.movementY)) {
              stopFollowingSelection();
              setSelected(item.value);
              props.onHighlight(item.value);
            }
          }}
          onPointerDown={(event) => {
            if (item.threadRef)
              startPaletteThreadDrag(
                event.nativeEvent,
                item.threadRef,
                item.threadSearch?.title ?? "",
              );
          }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => choose(item)}
        >
          <span data-quick-icon={stamp ? "stamp" : section} aria-hidden="true">
            {stamp && project ? (
              <Stamp group={project} />
            ) : match ? (
              match.source === "user" ? (
                <UserRoundIcon />
              ) : match.driverKind && match.agent ? (
                <ProviderInstanceIcon
                  driverKind={match.driverKind}
                  displayName={match.agent}
                  showBadge={false}
                />
              ) : (
                <BotIcon />
              )
            ) : item.threadRef ? (
              <MessagesSquareIcon />
            ) : (
              item.icon
            )}
          </span>
          <span data-quick-copy="">
            <span data-quick-title="">
              {match ? (
                <Marked text={match.snippet} query={text} />
              ) : typeof title === "string" ? (
                <Marked text={title} query={text} />
              ) : (
                title
              )}
            </span>
            {!command && ref ? (
              <span data-quick-detail="">
                {match && (
                  <span>{match.source === "user" ? gt`You` : (match.agent ?? gt`Agent`)}</span>
                )}
                {!match && item.matchHint && item.matchHint.text !== name && (
                  <SearchMatchHintLine hint={item.matchHint} />
                )}
                {section !== "projects" && name && <span>{name}</span>}
                {match && <span>{title}</span>}
                <span>
                  <MonitorIcon />
                  {location}
                </span>
              </span>
            ) : item.matchHint ? (
              <SearchMatchHintLine hint={item.matchHint} />
            ) : (
              item.description && <span data-quick-detail="">{item.description}</span>
            )}
          </span>
          <span data-quick-end="">
            {type && <span>{type}</span>}
            {keys ? (
              <kbd>{keys}</kbd>
            ) : item.kind === "submenu" ? (
              <ChevronRightIcon />
            ) : (
              item.timestamp
            )}
            {selectedRow && !command && (
              <kbd>
                {last && previous === item ? gt`Enter` : <CornerDownLeftIcon aria-hidden />}
              </kbd>
            )}
          </span>
        </div>
        {pin && (
          <button
            data-quick-pin=""
            type="button"
            onClick={pin.toggle}
            aria-pressed={pin.pinned}
            aria-label={
              pin.pinned ? gt`Unpin ${{ name: pin.name }}` : gt`Pin ${{ name: pin.name }}`
            }
          >
            {pin.pinned ? <PinOffIcon /> : <PinIcon />}
          </button>
        )}
      </div>
    );
  }
  return (
    <div data-quick-palette="" data-quick-returned={last ? "" : undefined}>
      <div data-quick-head="">
        <SearchIcon />
        <input
          ref={input}
          role="combobox"
          aria-label={gt`Search workspace`}
          aria-autocomplete="list"
          aria-expanded={rows.length > 0}
          aria-controls={id}
          aria-activedescendant={hot ? rowId(active) : undefined}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={gt`Search projects, chats, messages or commands…`}
          value={query}
          onChange={(event) => {
            reset();
            props.onQueryChange(event.target.value, event.target);
          }}
          onKeyDown={keydown}
        />
        {query && (
          <button
            type="button"
            aria-label={gt`Clear search`}
            onClick={() => {
              reset();
              props.onQueryChange("", input.current);
              input.current?.focus();
            }}
          >
            <CircleXIcon />
          </button>
        )}
        <button type="button" aria-label={gt`Close search`} onClick={props.onClose}>
          <kbd>{query || !shortcut ? gt`Esc` : shortcut}</kbd>
          <XIcon />
        </button>
      </div>
      <div data-quick-filters="">
        <div role="group" aria-label={gt`Search in`}>
          {(Object.keys(tabs) as QuickTab[]).map((tab) => (
            <button
              type="button"
              key={tab}
              aria-pressed={scope === tab}
              onClick={() => changeTab(tab)}
            >
              {tabs[tab]}
            </button>
          ))}
        </div>
        {scope !== "commands" && (
          <label data-quick-machine="">
            <MonitorIcon />
            <span>
              {machine
                ? (names.get(machine) ?? gt({ context: "machine location" })`Remote`)
                : gt`All machines`}
            </span>
            <ChevronDownIcon />
            <select
              aria-label={gt`Machine`}
              value={machine ?? ""}
              onChange={(event) => {
                reset();
                props.setMachine(
                  environments.find((env) => env.environmentId === event.target.value)
                    ?.environmentId ?? null,
                );
                input.current?.focus();
              }}
            >
              <option value="">{gt`All machines`}</option>
              {environments.map((env) => (
                <option key={env.environmentId} value={env.environmentId}>
                  {env.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div
        data-quick-scroll=""
        ref={list}
        onWheel={stopFollowingSelection}
        onTouchMove={stopFollowingSelection}
      >
        <div ref={glideContentHeight}>
          {showStatus && <MachineStatus search={messageSearch} sources={sources} />}
          <div id={id} role="listbox" aria-label={gt`Search results`}>
            {groups.map((group, index) => (
              <ResultGroup
                key={group.value}
                label={group.label}
                rows={groups.slice(0, index + 1).flatMap((shown) => shown.items)}
                arrived={arrived}
              >
                <div data-quick-label="">
                  {group.label}
                  {text && <span>{group.items.length}</span>}
                  {group.value === "messages" && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewest(!newest);
                        input.current?.focus();
                      }}
                    >
                      {newest ? <ArrowDownWideNarrowIcon /> : <ArrowUpNarrowWideIcon />}
                      {newest ? gt`Newest first` : gt`Oldest first`}
                    </button>
                  )}
                </div>
                {group.items.map((item) => renderRow(item, group.value, rowIndices.get(item)!))}
              </ResultGroup>
            ))}
          </div>
          {rows.length === 0 && (
            <p data-quick-empty="" data-results-drawer="0" role="status">
              {messageSearch.isPending
                ? gt`Searching…`
                : messageSearch.failed
                  ? gt`Search failed`
                  : scope === "messages" && !text
                    ? gt`Type to search messages`
                    : text && (scope === "all" || scope === "messages") && !messageSearch.query
                      ? gt`Type a longer word to search messages.`
                      : gt`No results`}
            </p>
          )}
        </div>
      </div>
      {last && (
        <button
          type="button"
          data-quick-last=""
          disabled={!previous}
          onClick={() => {
            if (previous) choose(previous);
          }}
        >
          <HistoryIcon />
          {gt`Last opened`}
          <strong>{last.title}</strong>
          <span>{last.time}</span>
          {previous ? (
            <>
              {forward && <kbd>{forward}</kbd>}
              {gt`Forward`}
            </>
          ) : messageSearch.isPending ? (
            gt`Searching…`
          ) : (
            gt`Result unavailable`
          )}
        </button>
      )}
      <div data-quick-footer="">
        <kbd>↑</kbd>
        <kbd>↓</kbd>
        {gt`Move`}
        <kbd>{gt`Enter`}</kbd>
        {last?.message && previous === hot ? gt`Reopen message` : text ? gt`Open result` : gt`Open`}
        <span role="status">
          {showStatus &&
            rows.length > 0 &&
            waitingFor.length > 0 &&
            onlyWaiting(sources) &&
            gt`Searching ${{ host: waitingFor.map((source) => source.label).join(", ") }}…`}
        </span>
        {scope === "all" && !last ? (
          <>
            <kbd>&gt;</kbd>
            {gt`Commands`}
          </>
        ) : (
          <>
            <kbd>{gt`Esc`}</kbd>
            {last ? gt`Close` : gt`Back`}
          </>
        )}
      </div>
    </div>
  );
}
