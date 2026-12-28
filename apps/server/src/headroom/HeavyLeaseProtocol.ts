import * as Schema from "effect/Schema";

export const ADDRESS_ENV = "T3_HEAVY_ADDRESS";
export const CAPABILITY_ENV = "T3_HEAVY_CAPABILITY";
export const RUN_ENV = "T3_HEAVY_RUN";
export const NODE_ENV = "T3_HEAVY_NODE";
export const ENTRYPOINT_ENV = "T3_HEAVY_ENTRYPOINT";
/** Set for a leased command so a nested heavy command shares its lease instead of deadlocking. */
export const LEASE_ENV = "T3_HEAVY_LEASE";

export const FRAME_BYTES = 1024;

const Limit = Schema.Finite.check(Schema.isGreaterThan(0));
export const Limits = Schema.Struct({ memoryMiB: Limit, cpuCount: Limit });

export const Request = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    capability: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  }),
);

export const Reply = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ type: Schema.Literal("queued") }),
    Schema.Struct({ type: Schema.Literal("denied") }),
    Schema.Struct({ type: Schema.Literal("granted"), limits: Limits }),
  ]),
);
