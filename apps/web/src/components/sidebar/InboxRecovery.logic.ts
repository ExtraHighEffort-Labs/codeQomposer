import type { EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { RunId } from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";

import type { MessageResolver } from "../../i18n/messages";
import { liveDockLog, liveDockWork } from "../chat/LiveComposerDock.logic";
import { liveRunActivity } from "../chat/LiveRunDetails.logic";

export type RecoveryAccess =
  | "ready"
  | "viewOnly"
  | "connecting"
  | "approval"
  | "disconnected"
  | "unsupported";

/** Whether this device can act on the run now, or what is in the way. */
export function recoveryAccess(
  connection: Pick<EnvironmentConnectionPresentation, "phase" | "awaitingApproval">,
  { attempting, viewOnly }: { readonly attempting: boolean; readonly viewOnly: boolean },
): RecoveryAccess {
  if (connection.phase === "connected") return viewOnly ? "viewOnly" : "ready";
  if (connection.phase === "unsupported") return "unsupported";
  if (connection.awaitingApproval) return "approval";
  // The phase says "reconnecting" between attempts too, when nothing is under way.
  return attempting ? "connecting" : "disconnected";
}

export interface StopRow {
  readonly id: string;
  readonly text: string;
  /** `here` is where the run ended. `stopped` is an earlier action that was cut short. */
  readonly state: "done" | "failed" | "stopped" | "here" | "next";
}

export interface StopPoint {
  readonly rows: ReadonlyArray<StopRow>;
  /** Null when the agent kept no plan, so the rows are its last actions. */
  readonly plan: {
    readonly done: number;
    readonly total: number;
    /** Counted from 1. Null unless exactly one step was under way. */
    readonly step: number | null;
  } | null;
}

const LAST_ACTIONS = 4;

/** How far the run got: its own plan, or else its last actions. Null when it recorded neither. */
export function stopPoint(
  projection: ThreadStructure,
  runId: RunId,
  visibility: ToolCallVisibility,
  resolve?: MessageResolver,
): StopPoint | null {
  const { steps } = liveRunActivity(projection, runId);
  if (steps.length > 0) {
    const under = steps.flatMap(({ status }, index) => (status === "running" ? [index + 1] : []));
    return {
      plan: {
        done: steps.filter(({ status }) => status === "completed").length,
        total: steps.length,
        step: under.length === 1 ? under[0]! : null,
      },
      rows: steps.map(({ id, text, status }) => ({
        id,
        text,
        state: status === "completed" ? "done" : status === "running" ? "here" : "next",
      })),
    };
  }
  const { rows } = liveDockLog(liveDockWork(projection, runId, visibility).rows, resolve);
  // Only what nothing finished after can be where the run ended.
  const lastEnded = rows.findLastIndex(({ state }) => state === "passed" || state === "failed");
  return rows.length === 0
    ? null
    : {
        plan: null,
        rows: rows
          .map(({ id, label, state }, index): StopRow => {
            if (index > lastEnded) return { id, text: label, state: "here" };
            const ended = state === "passed" ? "done" : state === "failed" ? "failed" : "stopped";
            return { id, text: label, state: ended };
          })
          .slice(-LAST_ACTIONS),
      };
}

/** The part of a long plan around its stop, with two steps after it. */
export function rowsNearStop(
  rows: ReadonlyArray<StopRow>,
  limit: number,
): { readonly start: number; readonly rows: ReadonlyArray<StopRow> } {
  const here = rows.findIndex(({ state }) => state === "here");
  const stop = here === -1 ? rows.findLastIndex(({ state }) => state === "done") : here;
  const start = Math.max(0, Math.min(stop + 3 - limit, rows.length - limit));
  return { start, rows: rows.slice(start, start + limit) };
}
