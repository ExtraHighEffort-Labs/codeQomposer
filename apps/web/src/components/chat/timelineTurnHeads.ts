import type { RunId } from "@t3tools/contracts";
import { useState } from "react";

import type { AgentRole } from "./AgentChip";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

/** The row a turn's head is drawn on, and the turn it names. */
export interface TurnHeadPlacement {
  readonly runId: RunId;
  readonly role: AgentRole | undefined;
}

export type TurnHeads = ReadonlyMap<string, TurnHeadPlacement>;

const NO_TURN_HEADS: TurnHeads = new Map();

/** The run an agent's row belongs to; undefined for rows that are not the agent's work. */
function agentRunId(row: MessagesTimelineRow, latestRunId: RunId | null): RunId | null | undefined {
  switch (row.kind) {
    case "message":
      return row.message.role === "assistant" ? (row.message.runId ?? null) : undefined;
    case "work":
      return row.groupedEntries[0]?.runId ?? null;
    case "work-live":
      return row.entry.runId ?? null;
    case "work-toggle":
      return row.runId ?? null;
    case "working":
    case "thinking":
      return latestRunId;
    case "turn-fold":
      return row.runId;
    case "proposed-plan":
      return row.proposedPlan.runId ?? null;
    case "event":
      return row.projectedItem.item.type === "subagent" ? row.projectedItem.item.runId : undefined;
    default:
      return undefined;
  }
}

/** A steer splits a run into folds, each named after the run and the steer. */
function sameTurn(left: RunId, right: RunId): boolean {
  return left === right || left.startsWith(`${right}:`) || right.startsWith(`${left}:`);
}

/** A turn's head goes on its first row after a message of yours, or where another run takes over. */
export function turnHeads(
  rows: ReadonlyArray<MessagesTimelineRow>,
  latestRunId: RunId | null,
): TurnHeads {
  const heads = new Map<string, TurnHeadPlacement>();
  let headRunId: RunId | null = null;
  for (const row of rows) {
    if (row.kind === "message" && row.message.role === "user") {
      headRunId = null;
      continue;
    }
    const runId = agentRunId(row, latestRunId);
    if (runId === undefined || runId === null) continue;
    if (headRunId !== null && sameTurn(runId, headRunId)) continue;
    headRunId = runId;
    heads.set(row.id, { runId, role: undefined });
  }
  return heads;
}

function sameHeads(left: TurnHeads, right: TurnHeads): boolean {
  if (left.size !== right.size) return false;
  for (const [rowId, head] of right) {
    const other = left.get(rowId);
    if (other === undefined || other.runId !== head.runId || other.role !== head.role) return false;
  }
  return true;
}

/** Keeps the previous map while no head moved, so streamed text does not re-render every row. */
export function useTurnHeads(
  rows: ReadonlyArray<MessagesTimelineRow>,
  latestRunId: RunId | null,
): TurnHeads {
  const [state, setState] = useState<{
    readonly rows: ReadonlyArray<MessagesTimelineRow> | null;
    readonly latestRunId: RunId | null;
    readonly heads: TurnHeads;
  }>({ rows: null, latestRunId: null, heads: NO_TURN_HEADS });
  if (state.rows === rows && state.latestRunId === latestRunId) return state.heads;
  const next = turnHeads(rows, latestRunId);
  const heads = sameHeads(state.heads, next) ? state.heads : next;
  setState({ rows, latestRunId, heads });
  return heads;
}
