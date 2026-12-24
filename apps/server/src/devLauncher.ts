import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { activeWork, settleFalse } from "./background/KeepAwake.ts";
import { forkParked } from "./serverActivation.ts";

const isStopMessage = Schema.is(Schema.Struct({ type: Schema.Literal("stop") }));

// Processes this server starts inherit the variable, but the launcher is not their parent.
const startedByDevLauncher = Effect.map(
  HostProcess.Environment,
  (environment) =>
    process.connected && environment["T3CODE_DEV_LAUNCHER_PID"] === String(process.ppid),
);

const sendBusy = (busy: boolean) => {
  // The callback keeps a launcher that just exited from crashing the server.
  if (process.connected) process.send?.({ type: "busy", busy }, () => undefined);
};

/** Completes when `scripts/dev.ts` asks this server to stop, which Windows cannot signal. */
export const awaitStop = Effect.fn("devLauncher.awaitStop")(function* () {
  if (!(yield* startedByDevLauncher)) return yield* Effect.never;
  return yield* Effect.callback<void>((resume) => {
    const onMessage = (message: unknown) => {
      if (isStopMessage(message)) resume(Effect.void);
    };
    process.on("message", onMessage);
    // The first report tells the launcher this server now listens for the stop message.
    sendBusy(false);
    return Effect.sync(() => process.off("message", onMessage));
  });
});

/** Tells `scripts/dev.ts` whether a restart would interrupt an agent. */
export const reportBusy = <E, R>(active: Stream.Stream<boolean, E, R>) =>
  // A queued follow-up starts moments after the run before it ends.
  settleFalse(active, "2 seconds").pipe(
    Stream.runForEach((busy) => Effect.sync(() => sendBusy(busy))),
  );

// Narrower than keep-awake: a restart cannot interrupt a pull request watch.
const hasActiveRun = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly active: number }>`
    SELECT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs
      WHERE status IN ('preparing', 'starting', 'running')
    ) AS active
  `;
  return rows[0]?.active === 1;
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!(yield* startedByDevLauncher)) return;
    yield* forkParked(reportBusy(yield* activeWork(hasActiveRun)));
  }),
);
