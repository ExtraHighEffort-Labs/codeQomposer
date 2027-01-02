import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  getLocalStorageItem,
  readLocalStorageValue,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import {
  flushRightPanelPersistence,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../../terminalUiStateStore";
import { THREAD_SIDEBAR_WIDTH_STORAGE_KEY } from "@t3tools/client-runtime/state/thread-sidebar-width";
import { DEFAULT_THREAD_TERMINAL_HEIGHT } from "../../types";
import type { ResolvedSettingsScope } from "./settingsScope";

const PaneWidth = Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0)));
const ConversationLayout = Schema.Struct({
  tools: Schema.Literals(["hidden", "beside", "expanded"]),
  width: PaneWidth,
  terminalHeight: Schema.Finite.check(Schema.isGreaterThan(0)),
});
export type ConversationLayout = typeof ConversationLayout.Type;

const WorkspaceLayout = Schema.Struct({
  projectsOpen: Schema.Boolean,
  projectsWidth: PaneWidth,
  conversation: Schema.NullOr(ConversationLayout),
});
export type WorkspaceLayout = typeof WorkspaceLayout.Type;
export const SavedArrangements = Schema.Array(
  Schema.Struct({
    name: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
    layout: WorkspaceLayout,
  }),
);

function toolsWidthKey(ref: ScopedThreadRef) {
  return `t3code:preview-panel-width:${scopedThreadKey(ref)}`;
}

export function matchesWorkspaceScope(
  scope: ResolvedSettingsScope,
  ref: ScopedThreadRef,
  projectId: string | undefined,
) {
  switch (scope.kind) {
    case "unavailable":
      return false;
    case "all":
      return true;
    case "environment":
      return scope.environmentId === ref.environmentId;
    case "project":
    case "checkout":
      return scope.members.some(
        (member) => member.environmentId === ref.environmentId && member.id === projectId,
      );
  }
}

export function resetWorkspaceLayout(hasConversation: boolean): WorkspaceLayout {
  return {
    projectsOpen: true,
    projectsWidth: null,
    conversation: hasConversation
      ? { tools: "beside", width: null, terminalHeight: DEFAULT_THREAD_TERMINAL_HEIGHT }
      : null,
  };
}

export function restoreArrangement(
  current: WorkspaceLayout,
  saved: WorkspaceLayout,
): WorkspaceLayout {
  return {
    ...saved,
    conversation: current.conversation && (saved.conversation ?? current.conversation),
  };
}

export function currentLayout(
  projectsOpen: boolean,
  threadRef: ScopedThreadRef | null,
): WorkspaceLayout {
  const projectsWidth = readLocalStorageValue(THREAD_SIDEBAR_WIDTH_STORAGE_KEY, null, PaneWidth);
  if (!threadRef) return { projectsOpen, projectsWidth, conversation: null };
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
  const terminal = selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    threadRef,
  );
  return {
    projectsOpen,
    projectsWidth,
    conversation: {
      tools: !panel.isOpen
        ? "hidden"
        : panel.maximized || panel.changes?.docked === false
          ? "expanded"
          : "beside",
      width: readLocalStorageValue(toolsWidthKey(threadRef), null, PaneWidth),
      terminalHeight: terminal.terminalHeight,
    },
  };
}

function saveWidth(key: string, width: number | null) {
  writeLocalStorageValue(key, width, null, PaneWidth);
  return getLocalStorageItem(key, PaneWidth) === width;
}

export function applyWorkspaceLayout(
  layout: WorkspaceLayout,
  sidebar: { open: boolean; setOpen: (open: boolean) => void },
  threadRef: ScopedThreadRef | null,
) {
  const current = currentLayout(sidebar.open, threadRef);
  let saved =
    current.projectsWidth === layout.projectsWidth ||
    saveWidth(THREAD_SIDEBAR_WIDTH_STORAGE_KEY, layout.projectsWidth);
  if (layout.projectsOpen !== sidebar.open) sidebar.setOpen(layout.projectsOpen);
  const { conversation } = layout;
  if (!threadRef || !conversation || !current.conversation) return saved;
  if (conversation.width !== current.conversation.width) {
    saved = saveWidth(toolsWidthKey(threadRef), conversation.width) && saved;
  }
  if (conversation.tools !== current.conversation.tools) {
    const panels = useRightPanelStore.getState();
    if (conversation.tools === "hidden") panels.close(threadRef);
    else {
      panels.show(threadRef);
      panels.setMaximized(threadRef, conversation.tools === "expanded");
    }
    saved = flushRightPanelPersistence().ok && saved;
  }
  if (conversation.terminalHeight !== current.conversation.terminalHeight) {
    useTerminalUiStateStore.getState().setTerminalHeight(threadRef, conversation.terminalHeight);
  }
  return saved;
}
