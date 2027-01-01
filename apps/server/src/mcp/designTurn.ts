import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
  RunDesign,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { OrchestratorV2Error } from "../orchestration-v2/Orchestrator.ts";
import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import { unavailable } from "./threadAccess.ts";

type ReadError = OrchestratorV2Error | ProjectionStoreV2Error;

/** Thread management and the projection store both fit; the MCP endpoint has only the latter. */
interface DesignThreads {
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, ReadError>;
  readonly getThreadRecords: (
    threadId: ThreadId,
    fields: ReadonlyArray<"runs">,
    filter: { readonly runIds: ReadonlyArray<RunId> },
  ) => Effect.Effect<{ readonly runs: ReadonlyArray<OrchestrationV2Run> }, ReadError>;
}

/** `run` is null between turns. A turn keeps its own `design` while the user moves the pill. */
export const readDesignTurn = Effect.fn("mcp.readDesignTurn")(function* (
  threads: DesignThreads,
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

/** The running turn keeps its access when the user moves the pill; an unreadable one is designing. */
export const isDesigning = (threads: DesignThreads, threadId: ThreadId) =>
  readDesignTurn(threads, threadId).pipe(
    Effect.map(({ pill, run }) => (run === null ? pill : run.design?.mode) === "design"),
    Effect.orElseSucceed(() => true),
  );
