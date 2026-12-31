import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const bounded = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const fields = {
  preset: Schema.Literals(["adaptive", "lightweight", "balanced", "performance", "custom"]),
  maxAgents: bounded(1, 64),
  maxHeavyJobs: bounded(1, 16),
  memoryMiB: bounded(256, 131072),
  reservedMiB: bounded(0, 131072),
  cpuPercent: bounded(10, 100),
  prioritizeActiveProject: Schema.Boolean,
};

export const HeadroomSettings = Schema.Struct({
  preset: fields.preset.pipe(Schema.withDecodingDefault(Effect.succeed("adaptive"))),
  maxAgents: fields.maxAgents.pipe(Schema.withDecodingDefault(Effect.succeed(6))),
  maxHeavyJobs: fields.maxHeavyJobs.pipe(Schema.withDecodingDefault(Effect.succeed(2))),
  memoryMiB: fields.memoryMiB.pipe(Schema.withDecodingDefault(Effect.succeed(4096))),
  reservedMiB: fields.reservedMiB.pipe(Schema.withDecodingDefault(Effect.succeed(8192))),
  cpuPercent: fields.cpuPercent.pipe(Schema.withDecodingDefault(Effect.succeed(80))),
  prioritizeActiveProject: fields.prioritizeActiveProject.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
});
export type HeadroomSettings = typeof HeadroomSettings.Type;
export const DEFAULT_HEADROOM_SETTINGS: HeadroomSettings = Schema.decodeSync(HeadroomSettings)({});

export const HeadroomSettingsPatch = Schema.Struct({
  preset: Schema.optionalKey(fields.preset),
  maxAgents: Schema.optionalKey(fields.maxAgents),
  maxHeavyJobs: Schema.optionalKey(fields.maxHeavyJobs),
  memoryMiB: Schema.optionalKey(fields.memoryMiB),
  reservedMiB: Schema.optionalKey(fields.reservedMiB),
  cpuPercent: Schema.optionalKey(fields.cpuPercent),
  prioritizeActiveProject: Schema.optionalKey(fields.prioritizeActiveProject),
});

export const HeadroomEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["agent", "heavy"]),
  threadId: ThreadId,
  projectId: ProjectId,
  parentThreadId: Schema.optionalKey(ThreadId),
  taskId: Schema.optionalKey(Schema.String),
  ticketId: Schema.optionalKey(Schema.String),
  reason: Schema.String,
});
export type HeadroomEntry = typeof HeadroomEntry.Type;
export const HeadroomSnapshot = Schema.Struct({
  entries: Schema.Array(HeadroomEntry),
  /** Heavy jobs running now across every project on the server. Absent from older servers. */
  activeHeavyJobs: Schema.optionalKey(NonNegativeInt),
});
export type HeadroomSnapshot = typeof HeadroomSnapshot.Type;

export const HeadroomSubscribeInput = Schema.Struct({ threadId: ThreadId });
export const HeadroomRunNowInput = Schema.Struct({ threadId: ThreadId, id: TrimmedNonEmptyString });
export const HeadroomFocusInput = Schema.Struct({ projectId: ProjectId });
export class HeadroomError extends Schema.TaggedError<HeadroomError>()("HeadroomError", {
  message: Schema.String,
}) {}
