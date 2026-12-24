import { Menu } from "@base-ui/react/menu";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Eye,
  EyeOff,
  FileSearch,
  Files,
  Folder,
  FolderOpen,
  FolderTree,
  Keyboard,
  Layers,
  ListFilter,
  MessageSquareText,
  Pencil,
  Pin,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { useResizeDrag } from "~/hooks/useResizeDrag";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { FileMark, Numbers, Tool } from "./ChangesShared";
import { groupName } from "./changesNavigator.logic";
import type { ChangeFile, ChangeGrouping } from "./changesTypes";
import { formatReviewPinRange, type ReviewPin } from "./reviewPins";

interface NavigatorProps {
  loading: boolean;
  files: readonly ChangeFile[];
  active: string | null;
  pins: readonly ReviewPin[];
  tab: "files" | "pins";
  narrow: boolean;
  width: number;
  maxWidth: number;
  group: ChangeGrouping;
  query: string;
  search: boolean;
  hideReviewed: boolean;
  onSelect: (key: string) => void;
  onTab: (tab: "files" | "pins") => void;
  onPin: (pin: ReviewPin, edit: boolean) => void;
  onDelete: (id: string) => void;
  onReview: () => void;
  onWidth: (width: number) => void;
  onGroup: (group: ChangeGrouping) => void;
  onQuery: (query: string) => void;
  onSearch: (enabled: boolean) => void;
  onHideReviewed: () => void;
  onClear: () => void;
  onClose: () => void;
  onKeys: () => void;
}

function ResizeHandle({
  width,
  maxWidth,
  onWidth,
}: Pick<NavigatorProps, "width" | "maxWidth" | "onWidth">) {
  const gt = useGT();
  const min = 225;
  const {
    refresh,
    cancel: _cancel,
    ...handlers
  } = useResizeDrag<HTMLDivElement>((event) => {
    const tree = event.currentTarget.parentElement;
    if (!tree) return null;
    return {
      width,
      edge: tree.matches(":dir(rtl)") ? "left" : "right",
      bounds: { min, max: maxWidth },
      resize(next) {
        tree.style.setProperty("--cr-width", next + "px");
        return next;
      },
      finish(next, moved) {
        if (moved) onWidth(Math.round(next));
      },
      cleanup() {
        tree.style.removeProperty("--cr-width");
      },
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reapply the active drag when a window resize changes its bounds
  useLayoutEffect(() => refresh({ min, max: maxWidth }), [refresh, maxWidth]);
  return (
    <div
      {...handlers}
      className="cr-handle"
      role="separator"
      tabIndex={0}
      aria-label={gt`Resize Changes files`}
      aria-orientation="vertical"
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={maxWidth}
      onDoubleClick={() => onWidth(Math.min(238, maxWidth))}
      onKeyDown={(event) => {
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        const step = event.currentTarget.matches(":dir(rtl)") ? -16 : 16;
        const next = {
          ArrowLeft: width - step,
          ArrowRight: width + step,
          Home: min,
          End: maxWidth,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        onWidth(Math.min(maxWidth, Math.max(min, next)));
      }}
    />
  );
}

function OrganizeFiles({
  container,
  group,
  onGroup,
  onSearch,
  onCollapse,
}: Pick<NavigatorProps, "group" | "onGroup" | "onSearch"> & {
  container: RefObject<HTMLElement | null>;
  onCollapse: (collapsed: boolean) => void;
}) {
  const gt = useGT();
  const find = useRef(false);
  const choices = [
    { value: "feature", icon: Layers, label: gt`Feature` },
    { value: "folder", icon: FolderTree, label: gt`Folder` },
    { value: "flat", icon: Files, label: gt`Flat list` },
  ] as const;
  return (
    <Menu.Root>
      <Tooltip>
        <TooltipTrigger
          render={<Menu.Trigger className="cr-icon" aria-label={gt`Organize files`} />}
        >
          <ListFilter size={16} aria-hidden />
        </TooltipTrigger>
        <TooltipPopup>{gt`Organize files`}</TooltipPopup>
      </Tooltip>
      <Menu.Portal container={container}>
        <Menu.Positioner
          className="cr-organize-anchor"
          align="end"
          sideOffset={6}
          data-slot="menu-positioner"
        >
          <Menu.Popup
            className="cr-organize motion-popup"
            data-slot="menu-popup"
            aria-label={gt`Organize files`}
            finalFocus={() => {
              if (!find.current) return true;
              find.current = false;
              return (
                container.current?.querySelector<HTMLInputElement>(".cr-tree-search input") ?? true
              );
            }}
          >
            <div className="cr-organize-heading">{gt`Group files by`}</div>
            <Menu.RadioGroup value={group} onValueChange={onGroup}>
              {choices.map(({ value, icon: Icon, label }) => (
                <Menu.RadioItem value={value} key={value} label={label} closeOnClick>
                  <Icon size={16} aria-hidden />
                  {label}
                  <Menu.RadioItemIndicator className="cr-end">
                    <Check size={15} aria-hidden />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
            <Menu.Separator />
            <Menu.Item
              onClick={() => {
                find.current = true;
                onSearch(true);
              }}
            >
              <Search size={16} aria-hidden />
              {gt`Find a file`}
              <kbd className="cr-end" aria-hidden>
                /
              </kbd>
            </Menu.Item>
            {group !== "flat" && (
              <>
                <Menu.Item onClick={() => onCollapse(true)}>
                  <ChevronsDownUp size={16} aria-hidden />
                  {gt`Collapse all folders`}
                </Menu.Item>
                <Menu.Item onClick={() => onCollapse(false)}>
                  <ChevronsUpDown size={16} aria-hidden />
                  {gt`Expand all folders`}
                </Menu.Item>
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function navigateFiles(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !["ArrowUp", "ArrowDown", "ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key) ||
    !(event.target instanceof HTMLButtonElement)
  )
    return;
  const button = event.target;
  const items = Array.from(event.currentTarget.querySelectorAll("button"));
  const index = items.indexOf(button);
  const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[
    event.key
  ];
  if (next !== undefined) {
    items[next]?.focus();
  } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const expand = (event.key === "ArrowRight") !== button.matches(":dir(rtl)");
    if (button.hasAttribute("aria-expanded")) {
      if (expand !== (button.getAttribute("aria-expanded") === "true")) button.click();
      else if (expand) items[index + 1]?.focus();
    } else if (!expand) {
      button.closest(".cr-group")?.querySelector<HTMLButtonElement>(".cr-group-toggle")?.focus();
    }
  } else return;
  event.preventDefault();
  event.stopPropagation();
}

function revealActiveFile(current: HTMLButtonElement | null) {
  const tree = current?.closest(".cr-tree-list");
  if (!tree || !current) return;
  const viewport = tree.getBoundingClientRect();
  const row = current.getBoundingClientRect();
  if (row.top < viewport.top || row.bottom > viewport.bottom) {
    tree.scrollTop += row.top - viewport.top - viewport.height / 3;
  }
}

function FileList({
  loading,
  groups,
  closed,
  toggle,
  active,
  group,
  onSelect,
  onClear,
}: Pick<NavigatorProps, "active" | "group" | "onSelect" | "onClear" | "loading"> & {
  groups: ReadonlyMap<string, readonly ChangeFile[]>;
  closed: ReadonlySet<string>;
  toggle: (name: string) => void;
}) {
  const gt = useGT();
  if (loading) {
    return (
      <div className="cr-tree-list" aria-busy="true">
        <div className="cr-not-found">{gt`Loading files…`}</div>
      </div>
    );
  }
  return (
    <div className="cr-tree-list" onKeyDown={navigateFiles}>
      {Array.from(groups, ([name, files]) => {
        const collapsed = closed.has(name);
        const currentGroup = collapsed && files.some((file) => file.key === active);
        const duplicates = new Set<string>();
        if (group === "feature" && !collapsed) {
          const names = new Set<string>();
          for (const file of files) {
            const base = fileBasename(file.path);
            if (names.has(base)) duplicates.add(base);
            names.add(base);
          }
        }
        const label = group === "folder" && name === "." ? gt`Project` : name;
        const Chevron = collapsed ? ChevronRight : ChevronDown;
        const FolderIcon = collapsed ? Folder : FolderOpen;
        return (
          <div key={name} className="cr-group">
            {name && (
              <button
                type="button"
                className="cr-group-toggle"
                aria-expanded={!collapsed}
                aria-current={currentGroup ? "true" : undefined}
                ref={currentGroup ? revealActiveFile : undefined}
                onClick={() => toggle(name)}
              >
                <Chevron aria-hidden />
                {group === "folder" && <FolderIcon aria-hidden />}
                <span>{label}</span>
                {files.every((file) => file.reviewed) ? (
                  <Check size={14} aria-hidden />
                ) : (
                  <small>{files.length}</small>
                )}
              </button>
            )}
            {!collapsed &&
              files.map((file) => {
                const basename = fileBasename(file.path);
                const showPath = group === "flat" || duplicates.has(basename);
                return (
                  <button
                    key={file.key}
                    type="button"
                    className="cr-node"
                    ref={file.key === active ? revealActiveFile : undefined}
                    data-read={file.reviewed}
                    aria-current={file.key === active ? "true" : undefined}
                    aria-label={file.reviewed ? gt`${{ path: file.path }} · reviewed` : file.path}
                    onClick={() => onSelect(file.key)}
                  >
                    {file.reviewed ? (
                      <span className="cr-read">
                        <Check size={12} strokeWidth={2.7} aria-hidden />
                      </span>
                    ) : (
                      <FileMark name={file.path} />
                    )}
                    <span className="cr-fname" dir="auto" data-path={showPath ? "" : undefined}>
                      {showPath ? file.path : basename}
                    </span>
                    {file.hasPins && <Pin className="cr-dot" size={13} aria-hidden />}
                    <Numbers plus={file.additions} minus={file.deletions} />
                  </button>
                );
              })}
          </div>
        );
      })}
      {!groups.size && (
        <div className="cr-not-found">
          <FileSearch size={21} aria-hidden />
          <b>{gt`No matching files`}</b>
          <button type="button" onClick={onClear}>
            {gt`Clear filters`}
          </button>
        </div>
      )}
    </div>
  );
}

function PinList({
  pins,
  onDelete,
  onReview,
  onTab,
  onPin,
}: Pick<NavigatorProps, "pins" | "onDelete" | "onReview" | "onTab" | "onPin">) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <div className="cr-notes-list">
      {!pins.length ? (
        <div className="cr-not-found">
          <span className="cr-marker">
            <Pin size={20} aria-hidden />
          </span>
          <b>{gt`No pins yet`}</b>
          <p>{gt`Click a line number or drag over a range to leave a review note.`}</p>
          <button type="button" onClick={() => onTab("files")}>
            {gt`Browse files`}
          </button>
        </div>
      ) : (
        <>
          <div className="cr-note-caption">{gt`Draft feedback · All comparisons`}</div>
          {pins.map((pin, i) => (
            <div key={pin.id} className="cr-note-link">
              <button type="button" onClick={() => onPin(pin, false)}>
                <span className="cr-row">
                  <span className="cr-pin-num">{i + 1}</span>
                  <b>{fileBasename(pin.filePath)}</b>
                </span>
                <span className="cr-pin-place">
                  {pin.sectionTitle} · {formatReviewPinRange(pin.selection, messages)}
                </span>
                <span className="cr-note-copy" dir="auto">
                  {pin.text}
                </span>
              </button>
              <div className="cr-row">
                <button type="button" onClick={() => onPin(pin, true)}>
                  <Pencil size={13} aria-hidden />
                  {gt`Edit`}
                </button>
                <button type="button" onClick={() => onDelete(pin.id)}>
                  <Trash2 size={13} aria-hidden />
                  {gt`Delete`}
                </button>
              </div>
            </div>
          ))}
          <button type="button" className="cr-ink cr-send-notes" onClick={onReview}>
            <MessageSquareText size={15} aria-hidden />
            {gt`Review pins`}
            <ArrowRight size={15} aria-hidden />
          </button>
        </>
      )}
    </div>
  );
}

export function ChangesNavigator(props: NavigatorProps) {
  const gt = useGT();
  const {
    files,
    active,
    tab,
    narrow,
    group,
    search,
    query,
    hideReviewed,
    onClose,
    onTab,
    onSearch,
    onQuery,
  } = props;
  const tree = useRef<HTMLElement>(null);
  const find = useRef<HTMLButtonElement>(null);
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const groups = new Map<string, ChangeFile[]>();
  for (const file of files) {
    const name = groupName(file.path, file.feature, group);
    const entries = groups.get(name);
    if (entries) entries.push(file);
    else groups.set(name, [file]);
  }
  const showPins = tab === "pins";
  const EyeIcon = hideReviewed ? EyeOff : Eye;
  const closeDrawer = () => {
    if (narrow) onClose();
  };
  const select = (key: string) => {
    closeDrawer();
    props.onSelect(key);
  };
  const closeSearch = () => {
    onQuery("");
    onSearch(false);
    find.current?.focus();
  };
  const toggle = (name: string) => {
    if (query) onQuery("");
    const next = new Set(closed);
    if (!next.delete(name)) next.add(name);
    setClosed(next);
  };
  const contents = (
    <aside className="cr-tree" aria-label={gt`Review navigation`} ref={tree}>
      <div className="cr-tree-head cr-row">
        <button type="button" aria-pressed={!showPins} onClick={() => onTab("files")}>
          <span>{gt`Files`}</span> {!props.loading && <small>{files.length}</small>}
        </button>
        <button type="button" aria-pressed={showPins} onClick={() => onTab("pins")}>
          <span>{gt`Pins`}</span> {props.pins.length > 0 && <small>{props.pins.length}</small>}
        </button>
        <span className="cr-end" />
        {!showPins && (
          <>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="cr-icon"
                    ref={find}
                    aria-label={gt`Find a file`}
                    aria-pressed={search}
                    onClick={() => (search ? closeSearch() : onSearch(true))}
                  />
                }
              >
                <Search size={16} aria-hidden />
              </TooltipTrigger>
              <TooltipPopup>{gt`Find a file`}</TooltipPopup>
            </Tooltip>
            <OrganizeFiles
              container={tree}
              group={group}
              onSearch={onSearch}
              onGroup={(value) => {
                setClosed(new Set());
                props.onGroup(value);
              }}
              onCollapse={(value) => {
                if (query) onQuery("");
                setClosed(new Set(value ? groups.keys() : []));
              }}
            />
          </>
        )}
        {narrow && <Tool icon={X} label={gt`Close file drawer`} onClick={onClose} />}
      </div>
      {showPins ? (
        <PinList
          pins={props.pins}
          onTab={onTab}
          onDelete={props.onDelete}
          onPin={(pin, edit) => {
            closeDrawer();
            props.onPin(pin, edit);
          }}
          onReview={() => {
            closeDrawer();
            props.onReview();
          }}
        />
      ) : (
        <>
          {search && (
            <div className="cr-tree-search cr-row">
              <Search size={15} aria-hidden />
              <input
                autoFocus
                aria-label={gt`Filter files`}
                placeholder={gt`Find a file…`}
                value={query}
                onChange={(event) => onQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeSearch();
                  }
                  if (event.key === "Enter" && files[0]) {
                    event.preventDefault();
                    event.currentTarget.blur();
                    select(files[0].key);
                  }
                }}
              />
              <Tool icon={X} label={gt`Close file search`} onClick={closeSearch} />
            </div>
          )}
          <FileList
            loading={props.loading}
            groups={groups}
            closed={query ? new Set() : closed}
            toggle={toggle}
            group={group}
            active={active}
            onSelect={select}
            onClear={() => {
              setClosed(new Set());
              props.onClear();
            }}
          />
        </>
      )}
      <div className="cr-nav-foot cr-row">
        <button
          type="button"
          className="cr-btn"
          aria-label={hideReviewed ? gt`Show reviewed files` : gt`Hide reviewed files`}
          onClick={() => {
            onTab("files");
            props.onHideReviewed();
          }}
        >
          <EyeIcon size={16} aria-hidden />
          <span>{hideReviewed ? gt`Show reviewed` : gt`Hide reviewed`}</span>
        </button>
        <Tool
          icon={Keyboard}
          className="cr-end"
          label={gt`Keyboard shortcuts`}
          onClick={() => {
            closeDrawer();
            props.onKeys();
          }}
        />
      </div>
      {!narrow && (
        <ResizeHandle width={props.width} maxWidth={props.maxWidth} onWidth={props.onWidth} />
      )}
    </aside>
  );
  if (!narrow) return contents;
  return (
    <dialog
      className="cr-dialog cr-mobile-drawer"
      aria-label={gt`Review navigation`}
      ref={openDrawer}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {contents}
    </dialog>
  );
}

function openDrawer(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  dialog.showModal();
  dialog.querySelector<HTMLInputElement>(".cr-tree-search input")?.focus();
  const active = dialog.querySelector<HTMLButtonElement>('[aria-current="true"]');
  if (active) revealActiveFile(active);
  return () => dialog.close();
}
