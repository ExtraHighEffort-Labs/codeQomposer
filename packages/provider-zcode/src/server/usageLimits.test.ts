import { assert, it } from "@effect/vitest";

import { zcodeUsageOf } from "./usageLimits.ts";

const NOW = "2029-12-31T00:00:00.000Z";

it("reads the 5-hour and weekly allowance as the usage view shows it", () => {
  // The `glm` part of the answer the adapter 0.1.4 gives to `account/usage_stats`.
  const usage = zcodeUsageOf(
    {
      glm: {
        kind: "success",
        level: "max",
        items: [
          { key: "credit_5h", usedPercent: 42, nextResetTime: Date.UTC(2030, 0, 1) },
          { key: "credit_week", usedPercent: 9 },
          { key: "something_new", usedPercent: 99 },
        ],
      },
    },
    NOW,
  );
  assert.equal(usage.plan, "Max");
  assert.deepEqual(usage.usageLimits.windows, [
    {
      id: "credit_5h",
      kind: "session",
      label: "Session",
      windowDurationMins: 300,
      usedPercent: 42,
      resetsAt: "2030-01-01T00:00:00.000Z",
    },
    {
      id: "credit_week",
      kind: "weekly",
      label: "Weekly",
      windowDurationMins: 10_080,
      usedPercent: 9,
    },
  ]);
});

it.each([undefined, { glm: { kind: "auth_error" } }, { glm: { kind: "success", items: [] } }])(
  "never shows an allowance Z.ai did not report: %o",
  (stats) => {
    const { usageLimits } = zcodeUsageOf(stats, NOW);
    assert.equal(usageLimits.unavailable?.reason, "probeFailed");
    assert.deepEqual(usageLimits.windows, []);
  },
);
