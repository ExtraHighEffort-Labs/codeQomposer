import { DesktopFirstLightInfoSchema, DesktopFirstLightReviewSchema } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as FirstLight from "../../updates/FirstLight.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

class DesktopFirstLightError extends Schema.TaggedError<DesktopFirstLightError>()(
  "DesktopFirstLightError",
  {
    operation: Schema.Literals(["info", "review", "apply"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const wrapFirstLightError =
  (operation: "info" | "review" | "apply", fallback: string) =>
  (cause: unknown): DesktopFirstLightError => {
    const detail =
      cause instanceof Error && cause.message.trim().length > 0 ? cause.message.trim() : fallback;
    return new DesktopFirstLightError({ operation, detail });
  };

export const getFirstLightInfo = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.FIRST_LIGHT_GET_INFO_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(DesktopFirstLightInfoSchema),
  handler: Effect.fn("desktop.ipc.firstLight.getInfo")(function* () {
    return yield* Effect.tryPromise({
      try: () => FirstLight.getFirstLightInfo(),
      catch: wrapFirstLightError("info", "Could not read build details."),
    });
  }),
});

export const reviewFirstLightBuild = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.FIRST_LIGHT_REVIEW_BUILD_CHANNEL,
  payload: Schema.Literals(["update", "rollback"]),
  result: Schema.NullOr(DesktopFirstLightReviewSchema),
  handler: Effect.fn("desktop.ipc.firstLight.reviewBuild")(function* (mode) {
    return yield* Effect.tryPromise({
      try: () => FirstLight.reviewFirstLightBuild(mode),
      catch: wrapFirstLightError("review", "Could not review the selected build."),
    });
  }),
});

const reviewKey = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isNonEmpty(),
  Schema.isMaxLength(256),
);

export const prepareFirstLightBuild = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.FIRST_LIGHT_PREPARE_BUILD_CHANNEL,
  payload: reviewKey,
  result: Schema.NullOr(reviewKey),
  handler: Effect.fn("desktop.ipc.firstLight.prepareBuild")(function* (id) {
    const clock = yield* Clock.Clock;
    return yield* Effect.tryPromise({
      try: () => FirstLight.prepareFirstLightBuild(id, clock),
      catch: wrapFirstLightError("apply", "Could not prepare the selected build."),
    });
  }),
});

export const applyFirstLightBuild = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.FIRST_LIGHT_APPLY_BUILD_CHANNEL,
  payload: reviewKey,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.firstLight.applyBuild")(function* (id) {
    const clock = yield* Clock.Clock;
    return yield* Effect.tryPromise({
      try: () => FirstLight.applyFirstLightBuild(id, clock),
      catch: wrapFirstLightError("apply", "Could not apply the selected build."),
    });
  }),
});
