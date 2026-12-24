import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  ScheduledTaskActivityResult,
  ScheduledTaskSchedule,
  ScheduledTaskTestWebhookInput,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookDeliveryOutcome,
} from "./scheduledTask.ts";

const decodeSchedule = Schema.decodeUnknownSync(ScheduledTaskSchedule);
const decodeUpsertSchedule = Schema.decodeUnknownSync(ScheduledTaskUpsertSchedule);
const decodeActivityResult = Schema.decodeUnknownSync(ScheduledTaskActivityResult);
const decodeTestWebhookInput = Schema.decodeUnknownSync(ScheduledTaskTestWebhookInput);
const decodeWebhookOutcome = Schema.decodeUnknownSync(ScheduledTaskWebhookDeliveryOutcome);

describe("ScheduledTaskSchedule", () => {
  it("accepts a one-time run only with an offset", () => {
    for (const runAt of ["2026-11-03T09:00Z", "2026-11-03T09:00:00.000-08:00"]) {
      expect(decodeUpsertSchedule({ type: "once", runAt })).toEqual({ type: "once", runAt });
    }
    for (const runAt of [
      "2026-11-03T09:00",
      "2026-13-03T09:00Z",
      "2026-02-30T09:00Z",
      "9999-12-31T23:30-01:00",
      "0000-01-01T00:00+00:01",
      "tomorrow",
    ]) {
      expect(() => decodeUpsertSchedule({ type: "once", runAt })).toThrow();
    }
  });

  it("keeps fixed-time schedules backward compatible and validates IANA zones and skipIfRunning", () => {
    const legacy = { type: "fixed_time", timeOfDay: "09:30" };
    expect(decodeSchedule(legacy)).toEqual(legacy);
    expect(decodeUpsertSchedule(legacy)).toEqual(legacy);

    for (const timeZone of ["UTC", "Etc/UTC", "America/New_York", "Etc/GMT+5"]) {
      const schedule = {
        type: "fixed_time",
        timeOfDay: "09:30",
        weekdays: [1, 3, 5],
        timeZone,
        skipIfRunning: true,
      };
      expect(decodeSchedule(schedule)).toEqual(schedule);
      expect(decodeUpsertSchedule(schedule)).toEqual(schedule);
    }

    const optOut = { type: "fixed_time", timeOfDay: "09:30", skipIfRunning: false };
    expect(decodeSchedule(optOut)).toEqual(optOut);
    expect(decodeUpsertSchedule(optOut)).toEqual(optOut);

    for (const timeZone of ["Invalid/Zone", "", "   ", "+05:00", "-08:00", "UTC+5", "Z"]) {
      expect(() => decodeSchedule({ type: "fixed_time", timeOfDay: "09:30", timeZone })).toThrow();
      expect(() =>
        decodeUpsertSchedule({ type: "fixed_time", timeOfDay: "09:30", timeZone }),
      ).toThrow();
    }
    expect(() =>
      decodeUpsertSchedule({ type: "fixed_time", timeOfDay: "09:30", skipIfRunning: "yes" }),
    ).toThrow();
  });

  it("validates activity run summaries and test webhook contracts", () => {
    const run = {
      taskId: "task-1",
      threadId: "thread-1",
      runId: "run-1",
      status: "running",
      startedAt: "2026-12-18T12:00:00.000Z",
      completedAt: null,
      approvalCount: 0,
      number: 1,
    };
    expect(decodeActivityResult({ runs: [run] })).toEqual({ runs: [run] });
    expect(() => decodeActivityResult({ runs: [{ ...run, number: 0 }] })).toThrow();
    expect(() => decodeActivityResult({ runs: [{ ...run, approvalCount: -1 }] })).toThrow();
    expect(decodeTestWebhookInput({ id: "task-1" })).toEqual({ id: "task-1" });
    expect(() => decodeTestWebhookInput({ id: "   " })).toThrow();
    expect(decodeWebhookOutcome("test")).toBe("test");
  });
});

it.each(["literal", "{{body.bad", "{{unknown.field}}"])(
  "rejects invalid dedupe template %s",
  (replayKey) => {
    expect(() => decodeUpsertSchedule({ type: "webhook", dedupe: { replayKey } })).toThrow();
    expect(() =>
      decodeUpsertSchedule({ type: "webhook", dedupe: { coalesceKey: replayKey } }),
    ).toThrow();
  },
);

describe("WebhookFilterPath", () => {
  it.each(["body", "headers.x-event", "body.items[].name", "body.[].id"])(
    "accepts valid filter path %s",
    (path) => {
      expect(decodeUpsertSchedule({ type: "webhook", filters: [{ path, op: "exists" }] })).toEqual({
        type: "webhook",
        filters: [{ path, op: "exists" }],
      });
    },
  );

  it.each(["body.", "body..action", "body.action.", "query.", "body.a. .b", "unknown.action"])(
    "rejects invalid filter path %s on save",
    (path) => {
      expect(() =>
        decodeUpsertSchedule({ type: "webhook", filters: [{ path, op: "exists" }] }),
      ).toThrow();
    },
  );

  it.each(["body..action", "body.action."])("keeps legacy filter path %s readable", (path) => {
    expect(
      decodeSchedule({ type: "webhook", signature: null, filters: [{ path, op: "exists" }] }),
    ).toEqual({
      type: "webhook",
      signature: null,
      filters: [{ path, op: "exists" }],
    });
  });
});
