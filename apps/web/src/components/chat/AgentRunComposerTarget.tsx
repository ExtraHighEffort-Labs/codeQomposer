import { resolveComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { useGT } from "gt-react";
import { SendIcon } from "lucide-react";
import { useShortcutModifierState } from "../../shortcutModifierState";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { AgentRun } from "./AgentRuns";
import "./AgentRunComposerTarget.css";

export function AgentRunComposerTarget({
  run,
  running,
  followUp,
  canSteer,
  answering,
  editing,
  unsent,
}: {
  run: AgentRun;
  running: boolean;
  followUp: "queue" | "steer";
  canSteer: boolean;
  answering: boolean;
  editing: boolean;
  unsent: boolean;
}) {
  const gt = useGT();
  const modifiers = useShortcutModifierState();
  const mode = resolveComposerDispatchMode({
    running,
    activeTurnDefault: followUp,
    canSteer,
    alternateModifier: modifiers.metaKey || modifiers.ctrlKey,
  });
  const name = run.title;
  const label = answering
    ? gt`Reply to ${{ name }}`
    : editing
      ? gt`Edit queued message for ${{ name }}`
      : mode === "queue"
        ? gt`Queue for ${{ name }}`
        : mode === "steer"
          ? gt`Steer ${{ name }}`
          : gt`Follow up with ${{ name }}`;
  return (
    <div data-agent-run-target="">
      <SendIcon size={13} aria-hidden />
      <Tooltip>
        <TooltipTrigger render={<strong />}>{label}</TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger render={<span />}>{run.provider}</TooltipTrigger>
        <TooltipPopup>{run.provider}</TooltipPopup>
      </Tooltip>
      {unsent && <small>{gt`Not sent`}</small>}
    </div>
  );
}
