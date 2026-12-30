import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useGT, useMessages, plural, part, n } from "gt-react";
import {
  BugIcon,
  ImagesIcon,
  InboxIcon,
  MoonIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SearchIcon,
  Settings2Icon,
  SunIcon,
  WorkflowIcon,
} from "lucide-react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

import { useHiddenNavigationEntries } from "~/hooks/useHiddenNavigationEntries";
import { useTheme } from "~/hooks/useTheme";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { shortcutLabelForCommand } from "../../keybindings";
import { useQuietThreadShells } from "../../state/entities";
import { useFeatures } from "../../state/features";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { notifyThemeSaveFailure } from "../CommandPaletteThemeItems";
import { HarnessMark } from "../HarnessMark";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { isUsageLocation, isAppModalPage, useCloseAppModal } from "./mainAppLocation";
import { usePendingDecisionCount } from "./SidebarAttentionBlock";
import { holdTabBarThroughPress } from "./tabBarHold";
import { useSidebarDestinations } from "./useSidebarDestinations";
import { useWorkflowNavigation } from "./useWorkflowNavigation";
import { useWorkspaceNavigation } from "./useWorkspaceNavigation";
import { useWorkspaceExplorerOpen } from "./WorkspaceExplorer";
import {
  workspaceDestinationForLocation,
  type WorkspaceDestinationId,
} from "./WorkspaceExplorer.logic";
import { WORKSPACE_DESTINATION_COPY } from "./WorkspaceExplorerCatalog";
import "./PostcardChrome.css";
import "./SidebarRailNav.css";

function RailItem(props: {
  label: string;
  tooltip?: string;
  count?: number | string;
  warning?: boolean;
  sidebarOpen?: boolean;
  conversationTrigger?: boolean;
  current?: boolean;
  popup?: boolean;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-rail-button=""
            data-sidebar={props.sidebarOpen !== undefined ? "trigger" : undefined}
            aria-controls={props.sidebarOpen !== undefined ? "conversation-sidebar" : undefined}
            aria-expanded={props.sidebarOpen}
            aria-pressed={props.sidebarOpen}
            data-conversations-trigger={props.conversationTrigger ? "" : undefined}
            aria-current={props.current ? "page" : undefined}
            aria-haspopup={props.popup ? "dialog" : undefined}
            aria-label={props.label}
            aria-description={props.count ? props.tooltip : undefined}
            onClick={props.onClick}
          />
        }
      >
        {props.children}
        {props.count ? (
          <span data-rail-count="" aria-hidden>
            {props.count}
          </span>
        ) : null}
        {props.warning ? <span data-rail-warning="" aria-hidden /> : null}
      </TooltipTrigger>
      <TooltipPopup side="right">{props.tooltip ?? props.label}</TooltipPopup>
    </Tooltip>
  );
}

function useRailNavigation() {
  const conversationOpen = useParams({
    strict: false,
    select: (params) => resolveThreadRouteTarget(params) !== null,
  });
  const route = useLocation({
    structuralSharing: true,
    select: (location) => ({
      onHome:
        location.pathname === "/" ||
        (location.pathname.startsWith("/draft/") && location.hash === "home"),
      current: workspaceDestinationForLocation({ pathname: location.pathname, conversationOpen }),
      modal: isAppModalPage(location.pathname),
      usagePageOpen: isUsageLocation(location),
      needsYou: location.pathname === "/runs" && location.search.view === "needs-you",
    }),
  });
  const close = useCloseAppModal();
  const navigate = useWorkspaceNavigation();
  const go = (place: WorkspaceDestinationId | "explore" | "landing") => {
    if (!route.modal || place === "landing" || place === "settings") return navigate(place);
    // Resolve project and conversation actions from the page behind Settings or Usage.
    void close().then(() => navigate(place));
  };
  return { go, close, ...route };
}

export function SidebarRailNav(props: {
  threads: ReadonlyArray<EnvironmentThreadShell>;
  isElectron: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { go, close, modal, current, onHome, usagePageOpen } = useRailNavigation();
  const destinations = useSidebarDestinations();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const showsPullRequests = !hiddenEntries.includes("pullRequests");
  const showsIssues = !hiddenEntries.includes("issues");
  const features = useFeatures();
  const showsWorkflows = features.workflows && !hiddenEntries.includes("workflows");
  const workflows = useWorkflowNavigation(showsWorkflows);
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const waiting = usePendingDecisionCount(props.threads);
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const { resolvedTheme, setAppearanceMode } = useTheme();
  const dark = resolvedTheme === "dark";
  const { open, toggleSidebar } = useSidebar();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "sidebar.toggle", {
    context: { usagePageOpen },
  });
  const projects = open ? gt`Hide projects` : gt`Show projects`;
  const navigate = useNavigate();
  const copy = WORKSPACE_DESTINATION_COPY;
  const windowButtonsOverHead = props.isElectron && isMacPlatform(navigator.platform);

  return (
    <nav
      {...workspaceAreaProps(open ? "rail" : "sidebar", -1)}
      aria-label={gt`Navigation`}
      data-app-sidebar-rail=""
      className={props.isElectron ? "drag-region" : undefined}
      data-window-buttons={windowButtonsOverHead || undefined}
    >
      <RailItem
        label={gt`Home`}
        current={onHome}
        onClick={() => {
          if (!onHome) go("landing");
        }}
      >
        <HarnessMark />
      </RailItem>
      <span data-rail-divider="" aria-hidden />
      <RailItem
        label={m(copy.chat.title)}
        count={waiting}
        tooltip={
          waiting
            ? gt`Conversations · ${plural(
                { count: waiting },
                {
                  one: part`${n} decision waiting`,
                  other: part`${n} decisions waiting`,
                },
              )}`
            : m(copy.chat.title)
        }
        current={current === "runs" || (!onHome && current === "chat")}
        conversationTrigger
        onClick={() => void navigate({ to: "/runs", search: { view: "history" }, replace: modal })}
      >
        <copy.chat.icon aria-hidden />
      </RailItem>
      <RailItem label={gt`Library`} current={current === "tools"} onClick={() => go("tools")}>
        <ImagesIcon aria-hidden />
      </RailItem>
      {features.automations && (
        <RailItem
          label={m(copy.automations.title)}
          current={current === "automations"}
          onClick={() => go("automations")}
        >
          <copy.automations.icon aria-hidden />
        </RailItem>
      )}
      {(showsPullRequests || showsIssues) && (
        <RailItem
          label={gt`Source Control`}
          current={current === "pull"}
          onClick={
            showsPullRequests && (pullRequestsSupported || !issuesSupported || !showsIssues)
              ? destinations.openPullRequests
              : destinations.openIssues
          }
        >
          <copy.pull.icon aria-hidden />
        </RailItem>
      )}
      {showsWorkflows && (
        <RailItem
          label={workflows.label}
          tooltip={workflows.tooltip}
          count={workflows.badge}
          current={workflows.current}
          onClick={workflows.open}
        >
          <WorkflowIcon aria-hidden />
        </RailItem>
      )}
      <span data-rail-divider="" aria-hidden />
      <RailItem
        label={gt`Projects`}
        tooltip={shortcut ? `${projects} (${shortcut})` : projects}
        sidebarOpen={open}
        onClick={() => {
          if (modal) void close().then(toggleSidebar);
          else toggleSidebar();
        }}
      >
        {open ? <PanelLeftCloseIcon aria-hidden /> : <PanelLeftOpenIcon aria-hidden />}
      </RailItem>
      <div data-rail-foot="">
        <RailItem
          label={gt`Appearance`}
          onClick={() => {
            if (!setAppearanceMode(dark ? "light" : "dark")) notifyThemeSaveFailure(m);
          }}
        >
          {dark ? <SunIcon aria-hidden /> : <MoonIcon aria-hidden />}
        </RailItem>
        <RailItem label={gt`Report an issue`} popup onClick={destinations.reportIssue}>
          <BugIcon aria-hidden />
        </RailItem>
        <RailItem
          label={m(copy.settings.title)}
          current={current === "settings"}
          warning={hasMcpFailures}
          onClick={() => go("settings")}
        >
          <Settings2Icon aria-hidden />
        </RailItem>
      </div>
    </nav>
  );
}

function TabItem(props: {
  caption: string;
  current?: boolean;
  /** Opens a dialog rather than a page; `expanded` says whether it is showing, when known. */
  popup?: boolean;
  expanded?: boolean;
  description?: string;
  count?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="cq-tabbar-item"
      aria-current={props.current ? "page" : undefined}
      aria-haspopup={props.popup ? "dialog" : undefined}
      aria-expanded={props.expanded}
      aria-description={props.description}
      onClick={props.onClick}
    >
      {props.children}
      {props.count ? (
        <b className="mh-count-you" aria-hidden>
          {props.count}
        </b>
      ) : null}
      <span>{props.caption}</span>
    </button>
  );
}

export function WorkspaceTabBar() {
  const navigate = useNavigate();
  const gt = useGT();
  const { go, current, onHome, needsYou } = useRailNavigation();
  const explorer = useWorkspaceExplorerOpen();
  const waiting = usePendingDecisionCount(useQuietThreadShells());
  const icons = WORKSPACE_DESTINATION_COPY;
  return (
    <nav
      ref={holdTabBarThroughPress}
      aria-label={gt`Workspace`}
      className="cq-tabbar"
      data-postcard-chrome="rail"
    >
      <TabItem
        caption={gt`Home`}
        current={onHome}
        onClick={() => {
          if (!onHome) go("landing");
        }}
      >
        <HarnessMark />
      </TabItem>
      <TabItem caption={gt`Explore`} popup expanded={explorer} onClick={() => go("explore")}>
        <SearchIcon aria-hidden />
      </TabItem>
      <TabItem
        caption={gt`Chats`}
        current={!onHome && !needsYou && (current === "chat" || current === "runs")}
        onClick={() => void navigate({ to: "/runs", search: { view: "history" } })}
      >
        <icons.chat.icon aria-hidden />
      </TabItem>
      <TabItem
        caption={gt`Needs you`}
        current={needsYou}
        count={waiting}
        description={gt`Needs you: ${plural(
          { count: waiting },
          {
            one: part`${n} item`,
            other: part`${n} items`,
          },
        )}`}
        onClick={() => void navigate({ to: "/runs", search: { view: "needs-you" } })}
      >
        <InboxIcon aria-hidden />
      </TabItem>
      <TabItem
        caption={gt`Settings`}
        current={current === "settings"}
        onClick={() => go("settings")}
      >
        <Settings2Icon aria-hidden />
      </TabItem>
    </nav>
  );
}
