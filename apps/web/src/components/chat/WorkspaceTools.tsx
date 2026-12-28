import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useGT, plural, part, n } from "gt-react";
import {
  Files,
  BookOpen,
  FileText,
  Orbit,
  GitBranch,
  Globe2,
  GitCompareArrows,
  PanelsTopLeft,
  PenTool,
  TerminalSquare,
  UserRound,
} from "lucide-react";
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { AgentRunsContext } from "./AgentRuns";
import { AgentWorkspaceStatus } from "./AgentRunActions";
import type { vcsEnvironment } from "../../state/vcs";
import type { RightPanelTabsProps } from "../RightPanelTabs";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  toolFor,
  workspaceTabs,
  workspaceTarget,
  type WorkspaceTool,
} from "./WorkspaceTools.logic";
import "./WorkspaceTools.css";

export interface WorkspaceInfo {
  readonly threadKey: string;
  readonly branch: string | null;
  readonly status: ReturnType<typeof vcsEnvironment.status> | null;
  readonly terminalRunning: boolean;
  readonly pullRequest: number | null;
}

export function ChangeCount({ status }: { status: NonNullable<WorkspaceInfo["status"]> }) {
  const gt = useGT();
  const count = AsyncResult.getOrElse(useAtomValue(status), () => null)?.workingTree.files.length;
  if (!count) return null;
  return (
    <span
      data-tool-count
      aria-label={gt`${plural(
        { count },
        {
          one: "One changed file",
          other: part`${n} changed files`,
        },
      )}`}
    >
      {count}
    </span>
  );
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!["Home", "End", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
  const current = buttons.findIndex((button) => button === event.target);
  if (current < 0) return;
  event.stopPropagation();
  event.preventDefault();
  const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
  const delta = (event.key === "ArrowRight") !== rtl ? 1 : -1;
  const index =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : (current + delta + buttons.length) % buttons.length;
  buttons[index]?.focus({ preventScroll: true });
  buttons[index]?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

interface MarkerSpot {
  readonly left: number;
  readonly width: number;
  readonly barWidth: number;
}

function markerSpot(marker: HTMLElement): MarkerSpot | null {
  const strip = marker.closest<HTMLElement>("[data-workspace-switcher]");
  const bar = strip?.parentElement;
  const { left, width } = marker.getBoundingClientRect();
  if (!strip || !bar || width === 0) return null;
  return {
    left: left - strip.getBoundingClientRect().left + strip.scrollLeft,
    width,
    barWidth: bar.clientWidth,
  };
}

/** Slides the active tab's underline over from the tab that had it. It rests in plain layout. */
function useGlidingMarker(current: WorkspaceTool | null) {
  const markerRef = useRef<HTMLSpanElement>(null);
  const previous = useRef<MarkerSpot | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the underline and starts its one slide before the commit that moved it paints; cancelled on change or unmount
  useLayoutEffect(() => {
    const marker = markerRef.current;
    const from = previous.current;
    const to = current && marker ? markerSpot(marker) : null;
    previous.current = to;
    // A resized bar may have laid its tabs out anew, so the old spot means nothing.
    if (!marker || !from || !to || from.barWidth !== to.barWidth) return;
    const style = getComputedStyle(marker);
    // Reduced motion sets the token to nothing.
    const duration = Number.parseFloat(style.transitionDuration) * 1000;
    if (!(duration > 0)) return;
    const slide = marker.animate(
      [
        { transform: `translateX(${from.left - to.left}px) scaleX(${from.width / to.width})` },
        { transform: "none" },
      ],
      { duration, easing: style.transitionTimingFunction },
    );
    return () => slide.cancel();
  }, [current]);
  return markerRef;
}

export function WorkspaceTools({
  panel,
  info,
  expanded,
  toggleTabs,
  renderOverflow,
}: {
  panel: RightPanelTabsProps;
  info: WorkspaceInfo;
  expanded: boolean;
  toggleTabs: () => void;
  /** Draws the menu that holds every tool without a tab. */
  renderOverflow: (tabs: readonly WorkspaceTool[]) => ReactNode;
}) {
  const gt = useGT();
  const active = panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId);
  const current = toolFor(active);
  const agents = useContext(AgentRunsContext);
  const [focused, setFocused] = useState<WorkspaceTool | null>(null);
  const [recent, setRecent] = useState<Partial<Record<WorkspaceTool, string>>>({});
  if (current && active && recent[current] !== active.id) {
    setRecent({ ...recent, [current]: active.id });
  }
  const [visited, setVisited] = useState<WorkspaceTool | null>(null);
  const markerRef = useGlidingMarker(current);
  const previewLive = panel.surfaces.some(
    (surface) =>
      surface.kind === "preview" &&
      surface.resourceId !== null &&
      panel.previewSessions[surface.resourceId]?.navStatus._tag === "Success",
  );
  // An open page keeps its button, even after its feature was turned off.
  const isOpen = (tool: WorkspaceTool) =>
    workspaceTarget(panel.surfaces, tool, undefined) !== undefined;
  const actions = [
    ...(panel.onAddTickets || isOpen("tickets") || isOpen("spec")
      ? ([
          {
            id: "tickets",
            label: gt`Swarm`,
            icon: Orbit,
            open: panel.onAddTickets ? () => panel.onAddTickets?.("tickets") : null,
          },
          {
            id: "spec",
            label: gt`Spec`,
            icon: FileText,
            open: panel.onAddTickets ? () => panel.onAddTickets?.("spec") : null,
          },
        ] as const)
      : []),
    ...(panel.onAddDesign || isOpen("design")
      ? ([
          {
            id: "design",
            label: gt({ context: "right panel tab: visual prototype" })`Design`,
            icon: PenTool,
            open: panel.onAddDesign ?? null,
          },
        ] as const)
      : []),
    ...(panel.onAddKnowledge || isOpen("knowledge")
      ? ([
          {
            id: "knowledge",
            label: gt`Knowledge`,
            icon: BookOpen,
            open: panel.onAddKnowledge ?? null,
          },
        ] as const)
      : []),
    ...(panel.onAddRole || isOpen("role")
      ? ([
          {
            id: "role",
            label: gt`Role`,
            icon: UserRound,
            open: panel.onAddRole ?? null,
          },
        ] as const)
      : []),
    {
      id: "preview",
      label: gt`Preview`,
      icon: Globe2,
      open: panel.browserAvailable ? panel.onAddBrowser : null,
      status: previewLive ? gt`Page loaded` : null,
    },
    {
      id: "files",
      label: gt`Files`,
      icon: Files,
      open: panel.filesAvailable ? panel.onAddFiles : null,
    },
    {
      id: "terminal",
      label: gt`Terminal`,
      icon: TerminalSquare,
      open: panel.terminalAvailable ? panel.onAddTerminal : null,
      status: info.terminalRunning ? gt`Running` : null,
    },
    {
      id: "diff",
      label: gt`Changes`,
      icon: GitCompareArrows,
      open: panel.diffAvailable ? panel.onAddDiff : null,
    },
  ] as const;
  const available = new Set<WorkspaceTool>(
    actions.flatMap((action) => (action.open || isOpen(action.id) ? [action.id] : [])),
  );
  if (current && current !== visited && !workspaceTabs(available, null).includes(current)) {
    setVisited(current);
  }
  const tabs = workspaceTabs(available, visited && isOpen(visited) ? visited : null);
  const entries = tabs.flatMap((tool) => {
    const action = actions.find((candidate) => candidate.id === tool);
    return action
      ? [{ ...action, target: workspaceTarget(panel.surfaces, tool, recent[tool]) }]
      : [];
  });
  const selected =
    entries.find((entry) => entry.id === focused) ??
    entries.find((entry) => entry.id === current) ??
    entries[0];
  const tabLabel = expanded ? gt`Hide open tabs` : gt`Show open tabs`;
  return (
    <>
      <div data-workspace-tool-tabs>
        <div
          data-workspace-switcher
          role="toolbar"
          aria-label={gt`Workspace tools`}
          onKeyDown={moveFocus}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
          }}
        >
          {entries.map((entry) => {
            const Icon = entry.icon;
            return (
              <Tooltip key={entry.id}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      data-workspace-tool={entry.id}
                      aria-pressed={entry.id === current}
                      aria-label={entry.label}
                      aria-description={"status" in entry ? (entry.status ?? undefined) : undefined}
                      tabIndex={entry === selected ? 0 : -1}
                      onFocus={() => setFocused(entry.id)}
                      onClick={() => {
                        if (entry.target) {
                          if (entry.target !== active) panel.onActivate(entry.target);
                        } else entry.open?.();
                      }}
                    />
                  }
                >
                  <Icon aria-hidden />
                  <span data-tool-label>{entry.label}</span>
                  {"status" in entry && entry.status && <i data-tool-live aria-hidden />}
                  {entry.id === "diff" && info.status && <ChangeCount status={info.status} />}
                  {entry.id === current && <span ref={markerRef} data-tool-marker aria-hidden />}
                </TooltipTrigger>
                <TooltipPopup>
                  {entry.label}
                  {"status" in entry && entry.status ? " · " + entry.status : ""}
                </TooltipPopup>
              </Tooltip>
            );
          })}
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-workspace-tabs-toggle
                aria-expanded={expanded}
                aria-label={tabLabel}
                onClick={toggleTabs}
              />
            }
          >
            <PanelsTopLeft aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>{tabLabel}</TooltipPopup>
        </Tooltip>
        {renderOverflow(tabs)}
      </div>
      {agents ? (
        <AgentWorkspaceStatus family={agents} inspecting={active?.kind === "agent-run"} />
      ) : (
        info.branch && (
          <span data-workspace-branch>
            <GitBranch aria-hidden />
            <span dir="auto">{info.branch}</span>
          </span>
        )
      )}
    </>
  );
}
