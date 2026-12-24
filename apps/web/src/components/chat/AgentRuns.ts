import type { OrchestrationV2Subagent, RunId, ScopedThreadRef } from "@t3tools/contracts";
import { createContext } from "react";

export interface AgentRun {
  readonly agent: OrchestrationV2Subagent;
  readonly taskStartedAt: OrchestrationV2Subagent["startedAt"];
  readonly latestRunId: RunId | null;
  readonly title: string;
  readonly provider: string;
  readonly ref: ScopedThreadRef | null;
  readonly status: OrchestrationV2Subagent["status"];
  readonly needs: "approval" | "answer" | null;
  readonly detail: string | null;
}

export interface AgentFamily {
  readonly main: ScopedThreadRef;
  readonly mainTitle: string;
  readonly runs: readonly AgentRun[];
  readonly selected: AgentRun | null;
}

export interface AgentActions extends AgentFamily {
  readonly lastVisitedId: string | null;
  readonly onMain: () => void;
  readonly onFollow: (run: AgentRun) => void;
  readonly onFollowUp: (run: AgentRun) => void;
  readonly onSideQuestion: (() => void) | null;
  readonly onInspect: () => void;
}

export const AgentRunsContext = createContext<AgentActions | null>(null);
