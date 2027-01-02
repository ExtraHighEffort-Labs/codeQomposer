import { useAtomValue } from "@effect/atom-react";
import { needsSidebarStrip } from "@t3tools/client-runtime/state/workspaceNavigation";
import { useGT } from "gt-react";
import * as Schema from "effect/Schema";
import {
  lazy,
  Suspense,
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useLocation, useMatches, useRouter, type AnyRouter } from "@tanstack/react-router";

import { moveWorkspaceFocus, workspaceAreaProps } from "../lib/workspaceFocus";
import { interfaceFontSizeAtom, interfaceScale } from "../appearanceFonts";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { isElectron } from "../env";
import {
  releaseThreadUndoShortcut,
  threadUndoClaimsShortcut,
  undoLatestThreadAction,
} from "../hooks/showThreadUndoNotice";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { paneSeparatorProps } from "../hooks/useResizableWidth";
import { useEnvironmentIdentificationMode } from "../hooks/useSettings";
import {
  isRichTextBoldShortcut,
  isSidebarToggleShortcut,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isRightPanelOpen, selectActiveRightPanel, useRightPanelStore } from "../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { isMacPlatform } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import {
  PanelAnimationSuppressionProvider,
  usePanelAnimationSettings,
  usePanelNavigationSuppression,
} from "../panelAnimations";
import { BackgroundThreadAnnouncer } from "./BackgroundThreadAnnouncer";
import { HistorySwipeNavigation } from "./HistorySwipeNavigation";
import { PaneWidthReset } from "./preview/RightPanelResizeHandle";
import { RecentThreadSwitcher } from "./recentThreads/RecentThreadSwitcher";
import ThreadSidebar from "./Sidebar";
import { ConversationNavigator } from "./sidebar/ConversationNavigator";
import { InboxDialog } from "./sidebar/InboxDialog";
import { InboxHandoff } from "./sidebar/InboxReturn";
import { RequestHistory } from "./chat/RequestFrame";
import { ConversationNavigatorOpen } from "./sidebar/conversationNavigatorState";
import { isAppModalPage, isUsageLocation } from "./sidebar/mainAppLocation";
import type { SidebarRouteReveal } from "./sidebar/routeReveal";
import {
  FloatingDrawerTrigger,
  useDrawerTriggerHosted,
  WorkspaceDrawerProvider,
} from "./sidebar/WorkspaceDrawerTrigger";
import { useWorkspaceExplorerOpen } from "./sidebar/WorkspaceExplorer";
import { WorkspaceTabBar } from "./sidebar/WorkspaceTabBar";
import { backToSearch } from "./QuickPaletteHistory";
import { useOpenComparison } from "./chat/modelComparisonStore";
import {
  resolveThreadSidebarLayout,
  THREAD_SIDEBAR_COMPACT_QUERY,
  THREAD_MAIN_CONTENT_MIN_WIDTH,
  THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
} from "@t3tools/client-runtime/state/thread-sidebar-width";
import {
  Sidebar,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useMobileSidebarSheetMounted,
  useSidebar,
} from "./ui/sidebar";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerCommands, registerMenuAction } from "../shortcuts/dispatcher";
import { resolveThreadRouteRef } from "../threadRoutes";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { observeResize } from "../lib/observeResize";
import { CollapsedUpdatePill, HostUpdateBanner } from "./updates/HostUpdate";
import "./AppSidebarLayout.css";

const MACOS_TRAFFIC_LIGHTS_LEFT_INSET = "var(--desktop-window-controls-inset, 90px)";
const SidebarWidth = Schema.NullOr(Schema.Finite);

function subscribeToViewportWidth(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function readViewportWidth(): number {
  return window.innerWidth;
}

// Cache the synchronous fullscreen IPC read until subscription.
let windowFullscreenSnapshot: boolean | null = null;

function macosDesktopBridge() {
  if (!isMacPlatform(navigator.platform)) return null;
  return window.desktopBridge ?? null;
}

function subscribeToWindowFullscreen(onChange: () => void): () => void {
  const bridge = macosDesktopBridge();
  if (
    typeof bridge?.getWindowFullscreenState !== "function" ||
    typeof bridge.onWindowFullscreenStateChange !== "function"
  ) {
    return () => {};
  }
  const unsubscribe = bridge.onWindowFullscreenStateChange((fullscreen) => {
    windowFullscreenSnapshot = fullscreen;
    onChange();
  });
  // The window may have changed state between the first render and this subscription.
  windowFullscreenSnapshot = bridge.getWindowFullscreenState();
  return () => {
    unsubscribe();
    windowFullscreenSnapshot = null;
  };
}

function readWindowFullscreen(): boolean {
  if (windowFullscreenSnapshot === null) {
    const getWindowFullscreenState = macosDesktopBridge()?.getWindowFullscreenState;
    windowFullscreenSnapshot =
      typeof getWindowFullscreenState === "function" ? getWindowFullscreenState() : false;
  }
  return windowFullscreenSnapshot;
}

function readUsagePageOpen(router: AnyRouter) {
  return isUsageLocation(router.state.location);
}

function isKeybindingCaptureTarget(event: KeyboardEvent) {
  return event.target instanceof HTMLElement && event.target.closest("[data-keybinding-capture]");
}

function readRoutePanelsOpen(router: AnyRouter) {
  const routeThreadRef = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
  if (!routeThreadRef) return { terminalOpen: false, previewOpen: false, rightPanelOpen: false };
  return {
    terminalOpen: selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      routeThreadRef,
    ).terminalOpen,
    previewOpen:
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, routeThreadRef) ===
      "preview",
    rightPanelOpen: isRightPanelOpen(routeThreadRef),
  };
}

function registerNavigationHistoryCommands(router: AnyRouter): () => void {
  return registerCommands(
    {
      "navigation.back": (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!backToSearch(router)) window.history.back();
      },
      "navigation.forward": (event) => {
        // Search that was returned to goes forward to the result it opened, not through history.
        if (event.target instanceof Element && event.target.closest("[data-quick-returned]"))
          return false;
        event.preventDefault();
        event.stopPropagation();
        window.history.forward();
      },
    },
    {
      capture: true,
      when: (event) => !isKeybindingCaptureTarget(event),
      context: () => ({
        ...readRoutePanelsOpen(router),
        usagePageOpen: readUsagePageOpen(router),
      }),
    },
  );
}

// Capture phase, so F6 also leaves widgets that swallow keys, such as the terminal.
function registerWorkspaceFocusCommands(router: AnyRouter): () => void {
  const move = (direction: 1 | -1) => (event: KeyboardEvent) => {
    if (event.isComposing) return false;
    // Inside a dialog the move is refused, but the key is still consumed.
    event.preventDefault();
    event.stopPropagation();
    moveWorkspaceFocus(direction);
  };
  const disposers = [
    registerCommands(
      { "workspace.focusNext": move(1), "workspace.focusPrevious": move(-1) },
      {
        capture: true,
        when: (event) => !isKeybindingCaptureTarget(event),
        context: () => readRoutePanelsOpen(router),
      },
    ),
    // A focused desktop browser forwards the keys; its renderer focus is stale.
    registerMenuAction("workspace.focusNext", () => moveWorkspaceFocus(1, "panel")),
    registerMenuAction("workspace.focusPrevious", () => moveWorkspaceFocus(-1, "panel")),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

// Escape leaves the pull requests page when no scope (a selection, a dialog,
// a drag) claimed it, so it observes after every other scope.
function registerPullRequestsEscapeCommand(router: AnyRouter): () => void {
  return registerCommands(
    {},
    {
      observe: (event, consumed) => {
        if (consumed || event.repeat || event.isComposing || event.key !== "Escape") return;
        if (router.state.location.pathname !== "/pull-requests") return;
        event.preventDefault();
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement) activeElement.blur();
        if (router.state.location.state.__TSR_index !== 0) {
          window.history.back();
          return;
        }
        void router.navigate({ to: "/" });
      },
    },
  );
}

const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);

// A held key undoes once. Module state: undoing an archive navigates, and the
// hold must survive whatever that re-renders.
let heldUndoKey: string | null = null;

// Undoes the thread actions in the sidebar's notice. Settings and Usage own
// mod+z while open. Captured so mod+z reaches it before the composer's own
// undo handler consumes the key.
function registerThreadUndoCommands(
  router: AnyRouter,
  readSidebarVisible: () => boolean,
): () => void {
  const threadSidebarShown = () => !isAppModalPage(router.state.location.pathname);
  const unregister = registerCommands(
    {},
    {
      capture: true,
      when: threadSidebarShown,
      onKeyDown: (event) => {
        // Cancel a held key's repeats so they cannot fall through to the
        // editor's own undo, even after the last notice is gone.
        if (event.repeat) {
          if (event.code !== heldUndoKey) return false;
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
        // A modifier tapped mid-hold leaves the held key repeating.
        if (!MODIFIER_KEYS.has(event.key)) heldUndoKey = null;
        const command = resolveShortcutCommand(
          event,
          appAtomRegistry.get(primaryServerKeybindingsAtom),
          {
            matchCommand: (candidate) => candidate === "thread.undo",
            readContext: () => ({
              terminalFocus: isTerminalFocused(),
              previewFocus: isPreviewFocused(),
              ...readRoutePanelsOpen(router),
              // A collapsed sidebar hides the notice, so text fields keep their own undo.
              editableFocus:
                isEditableFocused(event.target) &&
                !(readSidebarVisible() && threadUndoClaimsShortcut()),
              modelPickerOpen: isModelPickerOpen(),
            }),
          },
        );
        if (command !== "thread.undo") {
          if (!MODIFIER_KEYS.has(event.key)) releaseThreadUndoShortcut();
          return false;
        }
        if (isCommandPaletteOpen() || isModelPickerOpen()) return false;
        if (!undoLatestThreadAction()) return false;
        heldUndoKey = event.code;
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
    },
  );
  // Pastes from a menu, dictation and drops edit text without a keypress.
  const onInput = () => {
    if (threadSidebarShown()) releaseThreadUndoShortcut();
  };
  window.addEventListener("input", onInput, true);
  return () => {
    unregister();
    window.removeEventListener("input", onInput, true);
  };
}

/** Keyboard and menu commands that live as long as the app shell. */
function registerAppShellCommands(router: AnyRouter, shellElement: Element): () => void {
  // The provider mirrors the visibility it renders onto its wrapper, so the
  // committed state is readable when a key arrives.
  const readSidebarVisible = () =>
    shellElement.closest('[data-slot="sidebar-wrapper"]')?.getAttribute("data-sidebar-state") ===
    "expanded";
  const disposers = [
    registerThreadUndoCommands(router, readSidebarVisible),
    registerNavigationHistoryCommands(router),
    registerWorkspaceFocusCommands(router),
    registerPullRequestsEscapeCommand(router),
    registerMenuAction("open-about", () => {
      void router.navigate({ to: "/settings/about" });
    }),
    registerMenuAction("open-settings", () => {
      if (!/^\/settings(\/|$)/.test(router.state.location.pathname))
        void router.navigate({ to: "/settings/general" });
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/**
 * Mirrors a part's size onto the layout, for the parts placed clear of it. Only a notice coming or
 * going changes either size, so the whole-app restyle an inherited variable causes stays rare.
 */
function mirrorSize(name: string, side: "blockSize" | "inlineSize") {
  return (node: HTMLElement | null) => {
    const wrapper = node?.closest<HTMLElement>('[data-slot="sidebar-wrapper"]');
    if (!node || !wrapper) return undefined;
    const stop = observeResize(node, (entries) => {
      const size = entries.at(-1)?.borderBoxSize[0]?.[side];
      if (size !== undefined) wrapper.style.setProperty(name, `${size}px`);
    });
    return () => {
      stop();
      wrapper.style.removeProperty(name);
    };
  };
}

const mirrorControlWidth = mirrorSize("--workspace-toggle-width", "inlineSize");
const mirrorBannerHeight = mirrorSize("--workspace-banner-height", "blockSize");

/** The one button that shows and hides the desktop sidebar. It stays mounted, so it keeps focus. */
function DesktopSidebarToggle({ shortcutLabel }: { shortcutLabel: string | null }) {
  const gt = useGT();
  const { open } = useSidebar();
  const mode = useEnvironmentIdentificationMode();
  // The sidebar's title row, which this sits over, is then a picture.
  const onArtwork = open && (mode === "nightly-artwork" || mode === "dev-artwork");
  return (
    <div ref={mirrorControlWidth} data-sidebar-toggle="" data-on-artwork={onArtwork || undefined}>
      <SharedTooltipTrigger
        render={
          <SidebarTrigger
            data-conversations-trigger=""
            aria-label={gt`Toggle main sidebar`}
            aria-controls="conversation-sidebar"
            aria-expanded={open}
          />
        }
        label={
          shortcutLabel
            ? gt`Toggle main sidebar (${{ shortcut: shortcutLabel }})`
            : gt`Toggle main sidebar`
        }
        side="bottom"
      />
      {open ? null : <CollapsedUpdatePill />}
    </div>
  );
}

function SidebarControl({ showSidebar }: { readonly showSidebar: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const usagePageOpen = useLocation({ select: isUsageLocation });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { toggleSidebar, isMobile, open } = useSidebar();
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const shortcutLabel = shortcutLabelForCommand(keybindings, "sidebar.toggle", {
    context: { usagePageOpen },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener that toggles the sidebar on its shortcut
  useEffect(() => {
    // A hidden sidebar would still save the toggle, so the shortcut does nothing without one.
    if (!showSidebar) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("[data-keybinding-capture]")
      ) {
        return;
      }
      if (
        isRichTextBoldShortcut(event, window.getSelection()) &&
        event.target instanceof HTMLElement &&
        event.target.closest('[data-composer-rich-text="true"]')
      ) {
        // The rich-text composer claims Mod+B only to bold selected text;
        // the toggle stays available everywhere else.
        return;
      }
      if (
        !isSidebarToggleShortcut(event, keybindings, {
          readContext: () => ({
            terminalFocus: isTerminalFocused(),
            previewFocus: isPreviewFocused(),
            ...readRoutePanelsOpen(router),
            usagePageOpen,
          }),
        })
      )
        return;

      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
    };

    window.addEventListener("keydown", onKeyDown, true);
    const unsubscribe = window.desktopBridge?.onMenuAction((action) => {
      if (action === "sidebar.toggle") toggleSidebar();
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      unsubscribe?.();
    };
  }, [keybindings, router, showSidebar, toggleSidebar, usagePageOpen]);

  // The control lives as long as the shell, so it carries the shell's commands. Created
  // once so re-renders never re-register them.
  const [appShellCommandsRef] = useState(
    () => (node: HTMLDivElement | null) =>
      node === null ? undefined : registerAppShellCommands(router, node),
  );

  return (
    <div
      ref={appShellCommandsRef}
      // With the sidebar away, F6 stops here instead.
      {...(showSidebar && !isMobile && !open
        ? workspaceAreaProps("sidebar", 0, gt`Navigation`)
        : {})}
      data-sidebar-control=""
      data-covered={mobileSidebarSheetMounted || undefined}
    >
      {!showSidebar ? null : isMobile ? (
        <FloatingDrawerTrigger />
      ) : (
        <DesktopSidebarToggle shortcutLabel={shortcutLabel} />
      )}
    </div>
  );
}

/** The column beside the sidebar: an update notice over the page. */
function WorkspaceMain({ showSidebar, children }: { showSidebar: boolean; children: ReactNode }) {
  const hosted = useDrawerTriggerHosted();
  return (
    <div data-workspace-main="" data-drawer-hosted={hosted || undefined}>
      {showSidebar ? (
        <>
          <div
            ref={mirrorBannerHeight}
            data-workspace-banner=""
            className={isElectron ? "drag-region" : undefined}
          >
            <HostUpdateBanner />
          </div>
          <CollapsedSidebarStrip />
        </>
      ) : null}
      {children}
    </div>
  );
}

/** Keeps the collapsed sidebar's button off pages whose own header leaves no room for it. */
function CollapsedSidebarStrip() {
  const needed = useLocation({ select: ({ pathname }) => needsSidebarStrip(pathname) });
  return needed ? (
    <div data-sidebar-strip="" className={isElectron ? "drag-region" : undefined} />
  ) : null;
}

function PhoneTabBar() {
  const { isMobile } = useSidebar();
  return isMobile ? <WorkspaceTabBar /> : null;
}

const ModelComparison = lazy(() => import("./chat/ModelComparison"));

export function AppSidebarLayout({
  children,
  showSidebar: sidebarEnabled = true,
}: {
  children: ReactNode;
  showSidebar?: boolean;
}) {
  const gt = useGT();
  const comparison = useOpenComparison();
  const explorerOpen = useWorkspaceExplorerOpen();
  const [sidebarRouteReveal] = useState<SidebarRouteReveal>(() => ({
    observedKey: null,
    pendingKey: null,
  }));
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  // The rendered route, not the location: a navigation moves the location one commit before
  // its route renders, and suppressing from there rendered the outgoing thread once more.
  const animationKey = useMatches({
    select: (matches) => (panelAnimationsActive ? (matches.at(-1)?.pathname ?? "") : null),
  });
  const panelAnimationsSuppressed = usePanelNavigationSuppression(animationKey);
  const routePanelAnimationsActive = panelAnimationsActive && !panelAnimationsSuppressed;
  const isMacosDesktop = macosDesktopBridge() !== null;
  const [savedWidth, setSavedWidth] = useLocalStorage(
    THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
    null,
    SidebarWidth,
  );
  const viewportWidth = useSyncExternalStore(subscribeToViewportWidth, readViewportWidth);
  const resetWidth = () => setSavedWidth(null);
  const showSidebar = sidebarEnabled;
  const phone = viewportWidth < 768;
  const sidebarArea = workspaceAreaProps("sidebar", 0, phone ? gt`Projects` : gt`Threads`);
  const interfaceFontSize = useAtomValue(interfaceFontSizeAtom);
  const { minWidth, maxWidth, width } = resolveThreadSidebarLayout(
    viewportWidth,
    savedWidth,
    interfaceScale(interfaceFontSize),
  );
  const isWindowFullscreen = useSyncExternalStore(
    subscribeToWindowFullscreen,
    readWindowFullscreen,
  );
  const windowControlsInsetStyle = (
    isMacosDesktop && !isWindowFullscreen
      ? { "--workspace-controls-left": MACOS_TRAFFIC_LIGHTS_LEFT_INSET }
      : {}
  ) as CSSProperties;
  const [navigatorOpen, setNavigatorOpen] = useState(false);
  const sidebarProviderStyle = {
    // No rail stays beside the sidebar or in its place.
    "--sidebar-width-icon": "0px",
    "--sidebar-width": `${width}px`,
    "--panel-animation-duration": `${panelAnimationDurationMs}ms`,
    ...windowControlsInsetStyle,
  } as CSSProperties;

  return (
    <PanelAnimationSuppressionProvider value={panelAnimationsSuppressed}>
      <RequestHistory>
        <SidebarProvider
          className="h-dvh! min-h-0!"
          data-panel-animations={routePanelAnimationsActive ? "true" : "false"}
          data-window-fullscreen={isWindowFullscreen ? "" : undefined}
          storageKey="chat_thread_sidebar_open"
          compactQuery={THREAD_SIDEBAR_COMPACT_QUERY}
          data-browser-workspace={showSidebar && !phone ? "" : undefined}
          data-workspace-tabs={showSidebar ? "" : undefined}
          style={sidebarProviderStyle}
        >
          <WorkspaceDrawerProvider>
            {/* First, so Tab reaches it before the sidebar whose title row it sits in. */}
            <SidebarControl showSidebar={showSidebar} />
            {showSidebar ? (
              <>
                <Sidebar
                  id="conversation-sidebar"
                  side="left"
                  collapsible="offcanvas"
                  className="max-md:w-[min(21rem,84vw)]"
                  data-app-sidebar=""
                  {...sidebarArea}
                  role="navigation"
                  resizable={{
                    collapseOnResize: true,
                    maxWidth,
                    minWidth,
                    shouldAcceptWidth: ({ currentWidth, nextWidth, wrapper }) =>
                      nextWidth <= currentWidth ||
                      wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,
                    onResize: setSavedWidth,
                  }}
                  style={windowControlsInsetStyle}
                >
                  <ThreadSidebar routeReveal={sidebarRouteReveal} />
                  <SidebarRail
                    role="separator"
                    aria-controls="conversation-sidebar"
                    aria-orientation="vertical"
                    {...paneSeparatorProps({
                      edge: "right",
                      width,
                      minWidth,
                      maxWidth,
                      setWidth: setSavedWidth,
                      resetWidth,
                    })}
                  />
                  <PaneWidthReset
                    edge="right"
                    label={gt`Reset Projects width`}
                    onReset={resetWidth}
                  />
                </Sidebar>
                <ConversationNavigator onOpenChange={setNavigatorOpen} />
              </>
            ) : null}
            <InboxHandoff>
              {showSidebar && <InboxDialog onOpenChange={setNavigatorOpen} />}
              <ConversationNavigatorOpen value={(navigatorOpen || explorerOpen) && showSidebar}>
                <WorkspaceMain showSidebar={showSidebar}>{children}</WorkspaceMain>
              </ConversationNavigatorOpen>
              {showSidebar ? (
                <>
                  <PhoneTabBar />
                  {comparison && (
                    <Suspense fallback={null}>
                      <ModelComparison key={comparison} groupKey={comparison} />
                    </Suspense>
                  )}
                </>
              ) : null}
            </InboxHandoff>
          </WorkspaceDrawerProvider>
          <BackgroundThreadAnnouncer />
          <RecentThreadSwitcher />
          {isElectron ? <HistorySwipeNavigation /> : null}
        </SidebarProvider>
      </RequestHistory>
    </PanelAnimationSuppressionProvider>
  );
}
