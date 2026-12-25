import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { zcodeProbeEnvironment } from "./launch.ts";

/** The adapter itself gives Z.ai 8 seconds. */
const USAGE_TIMEOUT = "20 seconds";
const USAGE_REQUEST_ID = 2;

const WINDOWS: Readonly<
  Record<string, Pick<ServerProviderUsageWindow, "kind" | "label" | "windowDurationMins">>
> = {
  credit_5h: { kind: "session", label: "Session", windowDurationMins: 5 * 60 },
  credit_week: { kind: "weekly", label: "Weekly", windowDurationMins: 7 * 24 * 60 },
};

const UsageStats = Schema.Struct({
  glm: Schema.Struct({
    kind: Schema.String,
    level: Schema.optionalKey(Schema.String),
    items: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          key: Schema.String,
          usedPercent: Schema.Number,
          nextResetTime: Schema.optionalKey(Schema.NullOr(Schema.Number)),
        }),
      ),
    ),
  }),
});
const Reply = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Literal(USAGE_REQUEST_ID),
    result: Schema.optionalKey(UsageStats),
  }),
);
const decodeReply = Schema.decodeUnknownOption(Reply);

export interface ZCodeUsage {
  readonly usageLimits: ServerProviderUsageLimits;
  /** The plan's own name, such as "Pro". */
  readonly plan?: string;
}

export function zcodeUsageOf(
  stats: (typeof UsageStats)["Type"] | undefined,
  checkedAt: string,
): ZCodeUsage {
  const { kind, items = [], level } = stats?.glm ?? { kind: "unavailable" };
  const windows = items.flatMap((item): ReadonlyArray<ServerProviderUsageWindow> => {
    const window = WINDOWS[item.key];
    if (window === undefined) return [];
    const resetsAt =
      item.nextResetTime == null
        ? undefined
        : Option.map(DateTime.make(item.nextResetTime), DateTime.formatIso).pipe(
            Option.getOrUndefined,
          );
    return [
      {
        id: item.key,
        ...window,
        usedPercent: clampPercent(item.usedPercent),
        ...(resetsAt === undefined ? {} : { resetsAt }),
      },
    ];
  });
  if (kind === "success" && windows.length > 0) {
    const plan = level?.trim();
    return {
      usageLimits: makeUsageLimits({ checkedAt, windows }),
      ...(plan ? { plan: plan[0]!.toUpperCase() + plan.slice(1).toLowerCase() } : {}),
    };
  }
  return {
    usageLimits: makeUnavailableUsageLimits({
      checkedAt,
      reason: "probeFailed",
      message:
        kind === "rate_limited"
          ? "Z.ai is limiting how often the plan allowance can be read. Try again later."
          : kind === "auth_error"
            ? "Z.ai did not accept the sign-in when asked for the plan allowance. Sign in again in ZCode Desktop."
            : "Z.ai did not report the plan allowance. Check the internet connection, then try again.",
    }),
  };
}

/** The two frames an ACP v1 client sends. Only v1 has the method that reads the allowance. */
const REQUESTS = [
  {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: 1,
      clientInfo: { name: "t3-code-provider-usage", version: "0.0.0" },
      clientCapabilities: {},
    },
  },
  { jsonrpc: "2.0", id: USAGE_REQUEST_ID, method: "account/usage_stats", params: {} },
];
const FRAMES = new TextEncoder().encode(
  REQUESTS.map((request) => `${JSON.stringify(request)}\n`).join(""),
);

/**
 * Reads the 5-hour and weekly allowance. This contacts Z.ai with the Desktop sign-in, one GET that
 * generates nothing, so callers must have the user's usage access first. It opens no session.
 */
export const readZCodeUsage = Effect.fn("ZCode.readUsage")(function* (input: {
  readonly executable: string;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const reply = yield* Effect.gen(function* () {
    const child = yield* spawner.spawn(
      ChildProcess.make(input.executable, [], {
        env: zcodeProbeEnvironment(input.environment),
        extendEnv: false,
        shell: false,
        forceKillAfter: "2 seconds",
        // The adapter stops as soon as its input ends, so it stays open until the answer is here.
        stdin: { stream: Stream.make(FRAMES), endOnDone: false },
        stderr: "ignore",
      }),
    );
    return yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.map((line) => decodeReply(line)),
      Stream.filter(Option.isSome),
      Stream.runHead,
    );
  }).pipe(Effect.scoped, Effect.option, Effect.timeoutOption(USAGE_TIMEOUT));
  const stats = reply.pipe(Option.flatten, Option.flatten, Option.flatten, Option.getOrUndefined);
  return zcodeUsageOf(stats?.result, DateTime.formatIso(yield* DateTime.now));
});
