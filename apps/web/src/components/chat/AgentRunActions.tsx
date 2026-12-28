import {
  AuthOrchestrationOperateScope,
  canStopNativeSubagent,
  isOrchestrationV2WorkActive,
} from "@t3tools/contracts";
import { useGT, plural, part, n } from "gt-react";
import { ArrowLeftIcon, ListTreeIcon, PlusIcon, PencilIcon, SquareIcon } from "lucide-react";
import { useContext, useState } from "react";
import { createPortal } from "react-dom";
import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentRunsContext, type AgentActions } from "./AgentRuns";
import { sideQuestionAction } from "./agentFamily.logic";
import { runMark } from "./AgentRunStrip";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import "./AgentRunActions.css";

function StopNativeRun({ family }: { family: AgentActions }) {
  const gt = useGT();
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const [stopping, setStopping] = useState(false);
  const { main, selected } = family;
  const canOperate = useEnvironmentScope(main.environmentId, AuthOrchestrationOperateScope);
  const agent = selected?.agent;
  if (
    !canOperate ||
    !selected ||
    !agent?.startedAt ||
    !canStopNativeSubagent(agent) ||
    !isOrchestrationV2WorkActive(agent.status) ||
    !isOrchestrationV2WorkActive(selected.status)
  )
    return null;
  const stop = async () => {
    if (stopping || !readEnvironmentScope(main.environmentId, AuthOrchestrationOperateScope))
      return;
    setStopping(true);
    const result = await interrupt({
      environmentId: main.environmentId,
      input: { threadId: main.threadId, subagentId: agent.id },
    });
    setStopping(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop subagent` });
    }
  };
  return (
    <Button size="xs" variant="outline" disabled={stopping} onClick={() => void stop()}>
      <SquareIcon />
      {gt`Stop this run`}
    </Button>
  );
}

function MainDraft({ family }: { family: AgentActions }) {
  const gt = useGT();
  const present = useThreadHasUnsentDraft(family.main);
  return present ? (
    <span data-run-main-draft="">
      <PencilIcon size={12} />
      {gt`Main draft kept`}
    </span>
  ) : null;
}

export function AgentRunActions({
  sideOpen,
  onMainSideQuestion,
  strip,
}: {
  sideOpen: boolean;
  onMainSideQuestion: (() => void) | null;
  /** Where Side question goes while the live strip shows, so it takes no row of its own. */
  strip: HTMLElement | null;
}) {
  const family = useContext(AgentRunsContext);
  const gt = useGT();
  const onSideQuestion = sideQuestionAction(family, onMainSideQuestion, sideOpen);
  const selected = family?.selected;
  if (!selected && !onSideQuestion) return null;
  const sideQuestion = onSideQuestion && (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size={strip ? "xs" : "sm-pill"}
            variant={strip ? "ghost-muted" : "outline"}
            onClick={onSideQuestion}
          />
        }
      >
        <PlusIcon aria-hidden />
        <span data-label="">{gt`Side question`}</span>
      </TooltipTrigger>
      <TooltipPopup>
        {selected
          ? gt`Start a separate chat from Main with a link to this run.`
          : gt`Ask a side question in a new side chat`}
      </TooltipPopup>
    </Tooltip>
  );
  const docked = sideQuestion && strip && createPortal(sideQuestion, strip);
  if (!selected && docked) return docked;
  return (
    <div data-run-actions="">
      {selected && (
        <>
          <Button type="button" size="xs" variant="ghost" onClick={family.onMain}>
            <ArrowLeftIcon />
            {gt`Back to main chat`}
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={family.onInspect}>
            <ListTreeIcon />
            {gt`Run details`}
          </Button>
          <StopNativeRun family={family} />
        </>
      )}
      {docked || sideQuestion}
      {selected && <MainDraft family={family} />}
    </div>
  );
}

export function AgentWorkspaceStatus({
  family,
  inspecting,
}: {
  family: AgentActions;
  inspecting: boolean;
}) {
  const gt = useGT();
  const { selected, runs } = family;
  const needs = runs.filter((run) => run.needs);
  const done = runs.filter((run) => run.status === "completed").length;
  const target =
    needs.find((run) => run.ref) ??
    runs.find((run) => run.ref && isOrchestrationV2WorkActive(run.status)) ??
    runs.find((run) => run.ref && run.agent.id === family.lastVisitedId) ??
    runs.find((run) => run.ref);
  const title =
    selected?.title ??
    gt`${plural(
      { count: runs.length },
      {
        one: part`${n} run`,
        other: part`${n} runs`,
      },
    )}`;
  const state = selected
    ? runMark(selected.needs ?? selected.status, gt).label
    : needs.length
      ? gt`${plural(
          { count: needs.length },
          {
            one: part`${n} needs you`,
            other: part`${n} need you`,
          },
        )}`
      : gt`${{ count: done }} of ${{ total: runs.length }} done`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-agent-workspace=""
            aria-label={gt`${{ name: title }} · ${{ status: state }}`}
            data-needs={!!(selected ? selected.needs : needs.length) || undefined}
            aria-pressed={selected ? inspecting : undefined}
            disabled={!target && !selected}
            onClick={selected ? family.onInspect : () => target && family.onFollow(target)}
          />
        }
      >
        {selected ? (
          <ProviderInstanceIcon
            driverKind={selected.agent.driver}
            displayName={selected.provider}
            iconClassName="size-4"
          />
        ) : (
          <ListTreeIcon size={14} />
        )}
        <strong>{title}</strong>
        <span>{state}</span>
      </TooltipTrigger>
      <TooltipPopup>
        {selected ? gt`Run details` : target ? gt`Follow ${{ name: target.title }}` : title}
      </TooltipPopup>
    </Tooltip>
  );
}
