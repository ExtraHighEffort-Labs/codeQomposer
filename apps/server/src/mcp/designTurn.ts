import type { RunDesign, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { unavailable } from "./threadAccess.ts";

/** `run` is null between turns. A turn keeps its own `design` while the user moves the pill. */
export const readDesignTurn = Effect.fn("mcp.readDesignTurn")(function* (
  threads: Pick<
    ThreadManagement.ThreadManagementService["Service"],
    "getThreadShell" | "getThreadRecords"
  >,
  threadId: ThreadId,
) {
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  if (shell?.design === undefined) return { pill: undefined, run: null };
  const { activeRunId } = shell;
  if (activeRunId === null) return { pill: shell.design.mode, run: null };
  const { runs } = yield* threads
    .getThreadRecords(threadId, ["runs"], { runIds: [activeRunId] })
    .pipe(Effect.mapError(unavailable));
  const run = runs.find(({ id }) => id === activeRunId);
  if (run === undefined) return yield* unavailable();
  const design: RunDesign | undefined = run.design;
  return { pill: shell.design.mode, run: { design } };
});
