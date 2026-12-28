import { useAtomValue } from "@effect/atom-react";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BugIcon,
  FolderPlusIcon,
  LayersIcon,
  PanelLeftCloseIcon,
  Settings2Icon,
  SquarePenIcon,
  WorkflowIcon,
} from "lucide-react";
import {
  memo,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useClientSettings, useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import { useFeatures } from "../../state/features";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { FEATURE_OPTIONS } from "../features/featureOptions";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  resolveEnvironmentIdentificationPillLabel,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
  useSidebarStageBackdropVariant,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { conversationNavigator } from "./conversationNavigatorState";
import { SidebarAccountUsage } from "./SidebarAccountUsage";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";
import { useSidebarDestinations } from "./useSidebarDestinations";
import { useWorkflowNavigation } from "./useWorkflowNavigation";
import "./PostcardChrome.css";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
  onNewThread,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  projectScope,
  projectScopeLabel,
}: {
  isElectron: boolean;
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  /** The project filter's trigger. Beside the title only its chevron shows. */
  projectScope?: ReactNode;
  /** The projects the list is filtered to, shown in place of the title. */
  projectScopeLabel?: string | undefined;
}) {
  const { isMobile, toggleSidebar } = useSidebar();
  const stageLabel = useEnvironmentStageLabel();
  const mode = useEnvironmentIdentificationMode();
  const gt = useGT();
  const grouped = useClientSettings((s) => s.projectFoldersEnabled);
  const backdrop = useSidebarStageBackdropVariant(mode);
  const artwork = mode === "nightly-artwork" || mode === "dev-artwork" ? backdrop : null;
  const pill =
    mode === "pill" || (mode === "artwork" && backdrop !== null)
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;
  const title = grouped ? gt`Projects` : gt`Threads`;
  const newThread = gt`New chat`;
  return (
    <header
      className="cq-library-head"
      data-postcard-chrome="head"
      data-stage={artwork ?? undefined}
    >
      {artwork && <SidebarStageBackdrop variant={artwork} />}
      <div
        className={cn("cq-library-bar", isElectron && "drag-region")}
        data-window-buttons={isElectron && isMacPlatform(navigator.platform) ? "" : undefined}
      >
        <div data-chrome-title={projectScopeLabel ? "scope" : "all"}>
          <h2>{projectScopeLabel || title}</h2>
          {pill && (
            <span data-chrome-stage="">
              <Badge data-environment-identification="pill" size="sm" variant="secondary">
                {pill}
              </Badge>
            </span>
          )}
          {projectScope}
        </div>
        {isElectron && (
          <div className="cq-library-history">
            <HistoryNavigationButton direction="back" onBackdrop={artwork !== null} />
            <HistoryNavigationButton direction="forward" onBackdrop={artwork !== null} />
          </div>
        )}
        <Tooltip>
          <TooltipTrigger
            render={<button type="button" className="cq-library-new" onClick={onNewThread} />}
          >
            <SquarePenIcon aria-hidden />
            <span>{newThread}</span>
          </TooltipTrigger>
          <TooltipPopup side="bottom">
            {newThread}
            {newThreadShortcutLabel && <kbd className="ml-2">{newThreadShortcutLabel}</kbd>}
            {showNewThreadInProjectHint && (
              <span className="block">
                {newThreadInProjectShortcutLabel
                  ? gt`New chat in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                  : gt`New chat in current project: Shift+click`}
              </span>
            )}
          </TooltipPopup>
        </Tooltip>
        {isMobile && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="cq-library-icon"
                  onClick={toggleSidebar}
                  aria-label={gt`Close sidebar`}
                />
              }
            >
              <PanelLeftCloseIcon aria-hidden />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt`Close sidebar`}</TooltipPopup>
          </Tooltip>
        )}
      </div>
    </header>
  );
});

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className={cn(
            "[-webkit-app-region:no-drag]",
            onBackdrop && "relative top-auto translate-y-0",
          )}
          disabled={!enabled}
          onClick={() => navigateHistory(direction)}
          size="icon-xs"
          variant={onBackdrop ? "media-navigation" : "ghost"}
        />
      }
      label={
        <>
          {label}
          {shortcutLabel ? ` (${shortcutLabel})` : ""}
        </>
      }
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function SidebarUtilityItem({
  icon,
  label,
  tooltip,
  current = false,
  ...button
}: {
  icon: ReactNode;
  label: string;
  tooltip?: string;
  current?: boolean;
} & Pick<ComponentProps<typeof SidebarMenuButton>, "onClick" | "aria-haspopup">) {
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            aria-description={tooltip === label ? undefined : tooltip}
            aria-current={current ? "page" : undefined}
            isActive={current}
            size="icon"
            {...button}
          >
            {icon}
          </SidebarMenuButton>
        }
        label={tooltip ?? label}
      />
    </SidebarMenuItem>
  );
}

const SidebarUtilityMenu = memo(function SidebarUtilityMenu({
  phone,
  onNewProject,
  onShowTeam,
}: {
  phone: boolean;
  onNewProject: (() => void) | undefined;
  onShowTeam: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const destinations = useSidebarDestinations();
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const features = useFeatures();
  const showsWorkflows = phone && features.workflows && !hiddenEntries.includes("workflows");
  const workflows = useWorkflowNavigation(showsWorkflows);

  return (
    <>
      <div className="mh-side-nav">
        {destinations.isOnUtilityPage ? (
          <button type="button" data-chrome-action="" onClick={destinations.goBack}>
            <ArrowLeftIcon aria-hidden />
            <T>Back</T>
          </button>
        ) : (
          onNewProject && (
            <button type="button" data-chrome-action="" onClick={onNewProject}>
              <FolderPlusIcon aria-hidden />
              {gt`Add project`}
            </button>
          )
        )}
        <SidebarMenu className="min-w-max flex-1 flex-row items-center justify-end empty:hidden">
          <SidebarUpdatePill />
          <SidebarHostPressureWarning />
          {phone && onShowTeam && (
            <SidebarUtilityItem
              icon={<FEATURE_OPTIONS.roles.icon />}
              label={m(FEATURE_OPTIONS.roles.label)}
              onClick={onShowTeam}
            />
          )}
          {destinations.isOnUtilityPage && onNewProject && (
            <SidebarUtilityItem
              icon={<FolderPlusIcon />}
              label={gt`Add project`}
              onClick={onNewProject}
            />
          )}
        </SidebarMenu>
        {!hiddenEntries.includes("usage") && (
          <SidebarAccountUsage onOpenUsage={destinations.openUsage} />
        )}
      </div>
      {phone && (
        <SidebarMenu className="flex-row flex-wrap items-center justify-center">
          <SidebarUtilityItem
            icon={<LayersIcon />}
            label={gt`Conversations`}
            aria-haspopup="dialog"
            data-conversations-trigger=""
            onClick={(event) => conversationNavigator.openWithPayload(event.currentTarget)}
          />
          {pullRequestsSupported && !hiddenEntries.includes("pullRequests") ? (
            <SidebarUtilityItem
              icon={<PullRequestGlyph.pullRequest />}
              label={gt`Pull requests`}
              onClick={destinations.openPullRequests}
            />
          ) : null}
          {issuesSupported && !hiddenEntries.includes("issues") ? (
            <SidebarUtilityItem
              icon={<IssueGlyph.issue />}
              label={gt({ context: "sidebar link to the list of issues" })`Issues`}
              onClick={destinations.openIssues}
            />
          ) : null}
          {showsWorkflows && (
            <SidebarUtilityItem
              icon={
                <>
                  <WorkflowIcon aria-hidden />
                  {workflows.badge ? (
                    <b
                      aria-hidden
                      className="absolute -end-0.5 -top-0.5 min-w-4 rounded-full bg-you px-1 text-center text-3xs leading-4 text-you-ink tabular-nums"
                    >
                      {workflows.badge}
                    </b>
                  ) : null}
                </>
              }
              label={workflows.label}
              tooltip={workflows.tooltip}
              current={workflows.current}
              onClick={workflows.open}
            />
          )}
          <SidebarUtilityItem
            icon={<BugIcon />}
            label={gt`Report an issue`}
            aria-haspopup="dialog"
            onClick={destinations.reportIssue}
          />
          <SidebarUtilityItem
            icon={
              <>
                <Settings2Icon />
                {hasMcpFailures ? (
                  <span
                    aria-hidden
                    className="absolute top-1 right-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
                  />
                ) : null}
              </>
            }
            label={gt`Settings`}
            onClick={destinations.openSettings}
          />
        </SidebarMenu>
      )}
    </>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  isElectron,
  onNewProject,
  onShowTeam,
}: {
  isElectron: boolean;
  onNewProject?: (() => void) | undefined;
  /** Brings the project's Agent Team into view. The phone drawer opens scrolled to the open chat. */
  onShowTeam?: (() => void) | undefined;
}) {
  const { isMobile } = useSidebar();
  return (
    <div className="mh-side-foot" data-postcard-chrome="foot">
      <SidebarFooter className="@container">
        <SidebarThreadUndoNotice />
        <div className="flex flex-col gap-2 [--sidebar-row-content-inset:0px] [&:not(:has(button,[role=alert]))]:hidden">
          <SidebarProviderUpdatePill />
          <SidebarUpdateArchitectureWarning />
        </div>
        <div className={cn(isElectron && "drag-region")}>
          <SidebarUtilityMenu
            phone={isMobile}
            onNewProject={onNewProject}
            onShowTeam={onShowTeam}
          />
        </div>
      </SidebarFooter>
    </div>
  );
});
