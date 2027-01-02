import { useAtomValue } from "@effect/atom-react";
import { SidebarProjectSortOrder } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  CheckSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  ListIcon,
  ListFilterIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SquareCheckIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useStore } from "zustand";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import { textDirection } from "~/textDirection";
import { primaryServerKeybindingsAtom } from "../../state/server";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { openWorkspaceExplorer } from "./WorkspaceExplorer";
import "./PostcardChrome.css";
import {
  activeSearchResultIndex,
  searchResultElementId,
  type SearchHighlight,
} from "./SidebarSearchResults";

export type ConversationFilter = "all" | "unread" | "attention" | "working" | "draft";

interface SidebarListOptionsProps {
  filter: ConversationFilter;
  onFilter: (filter: ConversationFilter) => void;
  attentionCount: number;
  workingCount: number;
  /** Given while the list shows project folders. */
  onExpandProjects?: ((open: boolean) => void) | undefined;
}

export interface SidebarThreadHeaderProps {
  searchButtonRef?: RefObject<HTMLButtonElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchFocus: () => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultKeys: ReadonlyArray<string>;
  searchHighlight: SearchHighlight;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  searchButtonRef,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchFocus,
  onSearchKeyDown,
  isSearching,
  searchResultKeys,
  searchHighlight,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  return (
    <search className="cq-library-search" data-postcard-chrome="search">
      <div className="cq-library-input" data-filtering={Boolean(searchQuery) || undefined}>
        <button
          type="button"
          ref={searchButtonRef}
          data-workspace-search=""
          aria-label={gt`Search workspace`}
          aria-haspopup="dialog"
          onClick={openWorkspaceExplorer}
        >
          <SearchIcon aria-hidden />
          <span>{gt`Search or jump…`}</span>
          {shortcut && <kbd aria-hidden>{shortcut}</kbd>}
        </button>
        <div data-thread-filter="">
          <ListFilterIcon aria-hidden />
          <ThreadFilterInput
            inputRef={searchInputRef}
            query={searchQuery}
            onQueryChange={onSearchQueryChange}
            onFocus={onSearchFocus}
            onKeyDown={onSearchKeyDown}
            isSearching={isSearching}
            resultKeys={searchResultKeys}
            highlight={searchHighlight}
          />
        </div>
        {searchQuery ? (
          <button
            type="button"
            aria-label={gt`Clear thread search`}
            onClick={() => {
              onClearSearch();
              searchInputRef.current?.focus();
            }}
          >
            <XIcon aria-hidden />
          </button>
        ) : null}
      </div>
    </search>
  );
}

/** Every way to narrow the list, with how much each of the live ones holds. */
function useFilterLabels({
  attentionCount,
  workingCount,
}: Pick<SidebarListOptionsProps, "attentionCount" | "workingCount">) {
  const gt = useGT();
  return [
    { id: "all", label: gt`All`, count: 0 },
    { id: "attention", label: gt`Needs you`, count: attentionCount },
    { id: "working", label: gt`Working`, count: workingCount },
    { id: "unread", label: gt`Unread`, count: 0 },
    { id: "draft", label: gt`Drafts`, count: 0 },
  ] as const satisfies ReadonlyArray<{ id: ConversationFilter; label: string; count: number }>;
}

function SidebarListOptions({ onExpandProjects, ...filters }: SidebarListOptionsProps) {
  const gt = useGT();
  const filterLabels = useFilterLabels(filters);
  const grouped = useClientSettings((s) => s.projectFoldersEnabled);
  const working = useClientSettings((s) => s.sidebarWorkingShelfEnabled);
  const order = useClientSettings((s) => s.sidebarProjectSortOrder);
  const orderLabels: Record<SidebarProjectSortOrder, string> = {
    updated_at: gt`Last user message`,
    created_at: gt`Created at`,
    manual: gt`Manual`,
  };
  const save = (patch: Parameters<typeof updateClientSettings>[0]) => {
    void updateClientSettings(patch).catch(() =>
      toastManager.add({ type: "error", title: gt`Setting not saved` }),
    );
  };
  return (
    <Menu>
      <MenuTrigger
        render={
          <button type="button" className="cq-library-icon" aria-label={gt`Display and sorting`} />
        }
      >
        <SlidersHorizontalIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end" className="w-64">
        <MenuGroup>
          <MenuGroupLabel>{gt`Display and sorting`}</MenuGroupLabel>
          <MenuRadioGroup
            value={grouped}
            onValueChange={(value: boolean) => save({ projectFoldersEnabled: value })}
          >
            <MenuRadioItem value={true}>
              <span className="flex min-w-0 items-center gap-2">
                <FolderIcon aria-hidden />
                {gt`Projects`}
              </span>
            </MenuRadioItem>
            <MenuRadioItem value={false}>
              <span className="flex min-w-0 items-center gap-2">
                <ListIcon aria-hidden />
                {gt`Single list`}
              </span>
            </MenuRadioItem>
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        {grouped ? (
          <MenuGroup>
            <MenuGroupLabel>{gt`Project order`}</MenuGroupLabel>
            <MenuRadioGroup
              value={order}
              onValueChange={(value: SidebarProjectSortOrder) =>
                save({ sidebarProjectSortOrder: value })
              }
            >
              {SidebarProjectSortOrder.literals.map((value) => (
                <MenuRadioItem key={value} value={value}>
                  {orderLabels[value]}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        ) : (
          <MenuCheckboxItem
            checked={working}
            onCheckedChange={(value) => save({ sidebarWorkingShelfEnabled: value })}
          >
            {gt`Group working threads`}
          </MenuCheckboxItem>
        )}
        {onExpandProjects && (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => onExpandProjects(true)}>
              <ChevronDownIcon />
              {gt`Expand all projects`}
            </MenuItem>
            <MenuItem onClick={() => onExpandProjects(false)}>
              <ChevronRightIcon />
              {gt`Collapse all projects`}
            </MenuItem>
          </>
        )}
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{gt`Show`}</MenuGroupLabel>
          <MenuRadioGroup
            value={filters.filter}
            onValueChange={(value: ConversationFilter) => filters.onFilter(value)}
          >
            {filterLabels.map(({ id, label, count }) => (
              <MenuRadioItem key={id} value={id} closeOnClick>
                <span className="flex min-w-0 items-center justify-between gap-2">
                  {label}
                  {count > 0 && <span className="text-muted-foreground tabular-nums">{count}</span>}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

/** Names the list and holds what acts on all of it. An active filter shows here until cleared. */
export function SidebarListHeading({
  projectScope,
  projectScopeLabel,
  onNewChat,
  newChatShortcutLabel,
  newChatInProjectShortcutLabel,
  showNewChatInProjectHint,
  onAddProject,
  selectionMode,
  onSelect,
  canSelect,
  ...options
}: SidebarListOptionsProps & {
  /** The project filter's trigger. Beside the title only its chevron shows. */
  projectScope: ReactNode;
  /** The projects the list is filtered to, shown in place of the title. */
  projectScopeLabel: string;
  /** Given while the list shows no projects to start a chat in. */
  onNewChat: ((event: ReactMouseEvent) => void) | undefined;
  newChatShortcutLabel: string | null | undefined;
  newChatInProjectShortcutLabel: string | null | undefined;
  showNewChatInProjectHint: boolean;
  onAddProject: () => void;
  selectionMode: boolean;
  onSelect: () => void;
  canSelect: boolean;
}) {
  const gt = useGT();
  const grouped = useClientSettings((s) => s.projectFoldersEnabled);
  const active = useFilterLabels(options).find(({ id }) => id !== "all" && id === options.filter);
  const newChat = gt`New chat`;
  return (
    <div className="cq-library-controls" data-postcard-chrome="list" data-thread-selection-safe="">
      <div data-chrome-title="">
        <h2>{projectScopeLabel || (grouped ? gt`Projects` : gt`Threads`)}</h2>
        {projectScope}
      </div>
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            className="cq-library-icon"
            disabled={!canSelect && !selectionMode}
            aria-pressed={selectionMode}
            aria-label={gt`Select conversations`}
            onClick={onSelect}
          />
        }
        label={gt`Select conversations`}
        side="bottom"
      >
        <SquareCheckIcon aria-hidden />
      </SharedTooltipTrigger>
      {onNewChat && (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              className="cq-library-icon"
              aria-label={newChat}
              onClick={onNewChat}
            />
          }
          label={
            <>
              {newChat}
              {newChatShortcutLabel && <kbd className="ml-2">{newChatShortcutLabel}</kbd>}
              {showNewChatInProjectHint && (
                <span className="block">
                  {newChatInProjectShortcutLabel
                    ? gt`New chat in current project: Shift+click (${{ shortcut: newChatInProjectShortcutLabel }})`
                    : gt`New chat in current project: Shift+click`}
                </span>
              )}
            </>
          }
          side="bottom"
        >
          <SquarePenIcon aria-hidden />
        </SharedTooltipTrigger>
      )}
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            className="cq-library-icon"
            aria-label={gt`Add project`}
            onClick={onAddProject}
          />
        }
        label={gt`Add project`}
        side="bottom"
      >
        <PlusIcon aria-hidden />
      </SharedTooltipTrigger>
      <SidebarListOptions {...options} />
      {active && (
        <button
          type="button"
          data-chrome-filter={active.id}
          aria-description={gt`Clear filters`}
          onClick={() => options.onFilter("all")}
        >
          <span>{active.label}</span>
          {active.count > 0 && <b>{active.count}</b>}
          <XIcon aria-hidden />
        </button>
      )}
    </div>
  );
}

/** The part of the header that follows the highlighted result. */
function ThreadFilterInput({
  inputRef,
  ...props
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (value: string) => void;
  onFocus: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  resultKeys: ReadonlyArray<string>;
  highlight: SearchHighlight;
}) {
  const gt = useGT();
  const activeIndex = useStore(props.highlight, ({ key }) =>
    activeSearchResultIndex(props.resultKeys, key, !props.isSearching),
  );
  const resultsVisible = props.resultKeys.length > 0;
  return (
    <SharedTooltipTrigger
      render={
        <input
          ref={inputRef}
          type="text"
          dir={textDirection(props.query) ?? "auto"}
          value={props.query}
          onChange={(event) => props.onQueryChange(event.currentTarget.value)}
          onFocus={props.onFocus}
          onKeyDown={props.onKeyDown}
          placeholder={gt`Find a thread…`}
          aria-label={gt`Search threads`}
          aria-keyshortcuts="/"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={resultsVisible}
          aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
          aria-activedescendant={
            resultsVisible && activeIndex >= 0 ? searchResultElementId(activeIndex) : undefined
          }
        />
      }
      label={
        <>
          {gt`Search threads`} <kbd>/</kbd>
        </>
      }
      side="bottom"
      // Focus opens it. Left open, it slides over the results to the hovered one and eats the click.
      disabled={props.query !== "" || resultsVisible}
    />
  );
}

export function ConversationSelection({
  count,
  total,
  onAll,
  onDone,
  onActions,
}: {
  count: number;
  total: number;
  onAll: () => void;
  onDone: () => void;
  onActions: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  const gt = useGT();
  return (
    <div className="cq-selection" data-thread-selection-safe="">
      <div>
        <button type="button" onClick={onAll} disabled={!total}>
          {count && count === total ? gt`Clear` : gt`Select all`}
        </button>
        <strong>{gt`${{ count }} selected`}</strong>
        <button type="button" onClick={onDone}>
          {gt`Done`}
        </button>
      </div>
      <button type="button" disabled={!count} onClick={onActions} aria-haspopup="dialog">
        <CheckSquareIcon size={16} />
        {gt`Actions for selection`}
        <ChevronRightIcon size={14} />
      </button>
    </div>
  );
}
