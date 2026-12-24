import "./ShortcutDock.css";

import type { KeybindingCommand } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, KeyboardIcon, XIcon } from "lucide-react";
import { lazy, Suspense, useRef, type KeyboardEvent } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import {
  canReturnFocusTo,
  requestWorkspaceFocus,
  workspaceAreaProps,
} from "../../lib/workspaceFocus";
import { getAppModalReturnThreadTarget } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { ShortcutDraft } from "./KeybindingsEditor";
import type { SettingsScopeSearch } from "./settingsScope";
import { keybindingSearchAnchorId } from "./settingsSearch";
import {
  closeShortcutDockEntry,
  resolveShortcutDockThreadKey,
  updateShortcutDock,
  showShortcutDock,
  useShortcutDockStore,
  type ShortcutDockEntry,
} from "./shortcutDockStore";

const ShortcutDockBody = lazy(() =>
  import("./ShortcutDockBody").then((module) => ({ default: module.ShortcutDockBody })),
);

type ShortcutDockPlacement = "panel" | "column";

function focusedElement() {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

/**
 * Opens the editor for `command` beside the conversation Settings covers, showing once Settings
 * closes. With no conversation behind Settings, nothing opens.
 */
export function openShortcutDock(
  command: KeybindingCommand,
  search: SettingsScopeSearch,
  draft?: ShortcutDraft,
): void {
  const threadKey = resolveShortcutDockThreadKey(getAppModalReturnThreadTarget(), (draftId) =>
    useComposerDraftStore.getState().getDraftSession(draftId),
  );
  if (threadKey === null) return;
  showShortcutDock({ threadKey, command, search, draft, opener: focusedElement() });
}

/** Opens the editor beside a conversation on screen, for that conversation's project. */
export function openShortcutDockInThread(threadKey: string, command: KeybindingCommand): void {
  showShortcutDock({
    threadKey,
    command,
    search: null,
    draft: undefined,
    opener: focusedElement(),
  });
}

/** The open shortcut editor, when it belongs to this conversation. */
export function ShortcutDock(props: {
  threadKey: string;
  placement: ShortcutDockPlacement;
  /** The scope a dock opened from the conversation starts in: the conversation's project. */
  projectSearch: SettingsScopeSearch;
}) {
  const entry = useShortcutDockStore((store) =>
    store.entry?.threadKey === props.threadKey ? store.entry : null,
  );
  if (entry === null) return null;
  return (
    <ShortcutDockFrame
      key={entry.id}
      entry={entry}
      placement={props.placement}
      projectSearch={props.projectSearch}
    />
  );
}

function ShortcutDockFrame({
  entry,
  placement,
  projectSearch,
}: {
  entry: ShortcutDockEntry;
  placement: ShortcutDockPlacement;
  projectSearch: SettingsScopeSearch;
}) {
  const gt = useGT();
  const frameRef = useRef<HTMLDivElement>(null);
  const search = entry.search ?? projectSearch;

  const close = () => {
    const hadFocus = frameRef.current?.contains(document.activeElement) === true;
    closeShortcutDockEntry(entry.id);
    if (!hadFocus) return;
    if (entry.opener && canReturnFocusTo(entry.opener)) entry.opener.focus({ preventScroll: true });
    else requestWorkspaceFocus({ area: placement === "panel" ? "panel" : "content" });
  };

  const closeOnEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    // Portalled popups bubble through React to here, and close themselves.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };

  return (
    <div
      ref={frameRef}
      {...workspaceAreaProps(
        "shortcut-dock",
        placement === "panel" ? 4 : 5,
        gt`Keyboard shortcuts`,
      )}
      data-shortcut-dock={placement}
      onKeyDown={closeOnEscape}
    >
      <div data-shortcut-dock-title="">
        <KeyboardIcon aria-hidden />
        <span>
          <T>Keyboard shortcuts</T>
        </span>
        <Link
          to="/settings/keybindings"
          // Every axis, so Settings treats a missing one as chosen rather than restoring its own.
          search={{ project: search.project, machine: search.machine, checkout: search.checkout }}
          hash={keybindingSearchAnchorId(entry.command)}
          data-shortcut-dock-link=""
          onClick={() => closeShortcutDockEntry(entry.id)}
        >
          <T>All settings</T>
          <ArrowUpRightIcon aria-hidden />
        </Link>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Close keyboard shortcuts`}
                onClick={close}
              />
            }
          >
            <XIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>
            <T>Close</T>
          </TooltipPopup>
        </Tooltip>
      </div>
      <Suspense fallback={null}>
        <ShortcutDockBody
          entry={entry}
          search={search}
          onSearchChange={(next) => updateShortcutDock(entry.id, { search: next })}
          onClose={close}
        />
      </Suspense>
    </div>
  );
}
