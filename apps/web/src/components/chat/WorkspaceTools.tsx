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
} from "lucide-react";
import { useContext, useState, type KeyboardEvent } from "react";
import { AgentRunsContext } from "./AgentRuns";
import { AgentWorkspaceStatus } from "./AgentRunActions";
import type { vcsEnvironment } from "../../state/vcs";
import type { RightPanelTabsProps } from "../RightPanelTabs";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { toolFor, workspaceTarget, type WorkspaceTool } from "./WorkspaceTools.logic";
import "./WorkspaceTools.css";

export interface WorkspaceInfo {
  readonly threadKey: string;
  readonly branch: string | null;
  readonly status: ReturnType<typeof vcsEnvironment.status> | null;
  readonly terminalRunning: boolean;
  readonly pullRequest: number | null;
}

function ChangeCount({ status }: { status: NonNullable<WorkspaceInfo["status"]> }) {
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

export function WorkspaceTools({
  panel,
  info,
  expanded,
  toggleTabs,
}: {
  panel: RightPanelTabsProps;
  info: WorkspaceInfo;
  expanded: boolean;
  toggleTabs: () => void;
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
  const previewLive = panel.surfaces.some(
    (surface) =>
      surface.kind === "preview" &&
      surface.resourceId !== null &&
      panel.previewSessions[surface.resourceId]?.navStatus._tag === "Success",
  );
  const actions = [
    ...(panel.onAddTickets || current === "tickets" || current === "spec"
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
    ...(panel.onAddDesign || current === "design"
      ? ([
          {
            id: "design",
            label: gt({ context: "right panel tab: visual prototype" })`Design`,
            icon: PenTool,
            open: panel.onAddDesign ?? null,
          },
        ] as const)
      : []),
    ...(panel.onAddKnowledge || current === "knowledge"
      ? ([
          {
            id: "knowledge",
            label: gt`Knowledge`,
            icon: BookOpen,
            open: panel.onAddKnowledge ?? null,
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
  const entries = actions.map((action) => {
    const target = workspaceTarget(panel.surfaces, action.id, recent[action.id]);
    return { ...action, target, enabled: Boolean(target || action.open) };
  });
  const selected =
    entries.find((entry) => entry.id === focused && entry.enabled) ??
    entries.find((entry) => entry.id === current && entry.enabled) ??
    entries.find((entry) => entry.enabled);
  const tabLabel = expanded ? gt`Hide open tabs` : gt`Show open tabs`;
  return (
    <>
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
                    disabled={!entry.enabled}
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
              </TooltipTrigger>
              <TooltipPopup>
                {entry.label}
                {"status" in entry && entry.status ? " · " + entry.status : ""}
              </TooltipPopup>
            </Tooltip>
          );
        })}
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
    </>
  );
}
