import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  CircleIcon,
  ClockIcon,
  LoaderCircleIcon,
  PauseIcon,
  ShieldQuestionIcon,
  SquareIcon,
  WifiOffIcon,
} from "lucide-react";
import type { AgentRun } from "./AgentRuns";
import type { AgentRowStatus } from "./LiveRunDetails.logic";

export function AgentStatus({ status }: { status: AgentRowStatus }) {
  const gt = useGT();
  const label = {
    working: gt`Working`,
    waiting: gt`Waiting`,
    done: gt`Done`,
    stopped: gt`Stopped`,
    failed: gt`Failed`,
    preparing: gt`Preparing`,
    offline: gt`Disconnected`,
    idle: gt`Idle`,
    answer: gt`Needs an answer`,
    approval: gt`Needs approval`,
    settled: gt({ context: "thread status" })`Settled`,
    archived: gt`Archived`,
  }[status];
  return (
    <span className="lv-agent-state" data-status={status}>
      {status === "done" && <CheckIcon size={13} strokeWidth={2.4} aria-hidden />}
      {label}
    </span>
  );
}

export function runMark(
  state: NonNullable<AgentRun["needs"]> | AgentRun["status"] | "settled" | "offline",
  gt: ReturnType<typeof useGT>,
) {
  switch (state) {
    case "offline":
      return { label: gt`Disconnected`, Icon: WifiOffIcon };
    case "settled":
      return { label: gt({ context: "thread status" })`Settled`, Icon: CheckIcon };
    case "answer":
      return { label: gt`Needs an answer`, Icon: null };
    case "approval":
      return { label: gt`Needs approval`, Icon: ShieldQuestionIcon };
    case "idle":
      return { label: gt`Idle`, Icon: CircleIcon };
    case "pending":
      return { label: gt`Pending`, Icon: CircleDashedIcon };
    case "running":
      return { label: gt`Running`, Icon: LoaderCircleIcon };
    case "waiting":
      return { label: gt`Waiting`, Icon: ClockIcon };
    case "completed":
      return { label: gt`Completed`, Icon: CheckIcon };
    case "failed":
      return { label: gt`Failed`, Icon: CircleAlertIcon };
    case "cancelled":
      return { label: gt`Stopped`, Icon: SquareIcon };
    case "interrupted":
      return { label: gt`Interrupted`, Icon: PauseIcon };
  }
}
