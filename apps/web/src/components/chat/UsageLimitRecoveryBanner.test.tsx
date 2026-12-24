import { EnvironmentId, RunId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { autoResumeQuotaHold, usageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

const stoppedAt = new Date(2026, 9, 20, 12, 0);

describe("usageLimitRecoveryBannerItem", () => {
  // The auto-resume quota guard holds a scheduled resume after the reset and says why.
  const scheduled = (
    quotaHold: NonNullable<Parameters<typeof usageLimitRecoveryBannerItem>[0]["quotaHold"]>,
  ) =>
    usageLimitRecoveryBannerItem({
      runId: RunId.make("run-1"),
      errorCode: null,
      isRetry: false,
      resetAt: new Date(2026, 9, 20, 13, 0).toISOString(),
      stoppedAt: stoppedAt.toISOString(),
      settled: false,
      requestPending: false,
      snoozedUntil: null,
      recovery: {
        runId: RunId.make("run-1"),
        resetAt: new Date(2026, 9, 20, 13, 0).toISOString(),
        autoResume: true,
      },
      timestampFormat: "24-hour",
      quotaHold,
      onChange: async () => {},
    }).description;
  const nowMs = new Date(2026, 9, 20, 13, 30).getTime();

  it("says the guard holds the resume near the limit, with the reading's age", () => {
    expect(
      scheduled({
        percent: 90,
        nowMs,
        observed: {
          status: "near_limit",
          highestUsedPercent: 96.4,
          checkedAt: new Date(nowMs - 3 * 60_000).toISOString(),
        },
      }),
    ).toBe(
      "Auto-resume waits: provider usage is at 96% of a window, past the 90% guard. Checked 3 minutes ago.",
    );
    expect(
      scheduled({
        percent: 90,
        nowMs,
        observed: {
          status: "near_limit",
          highestUsedPercent: 96.4,
          checkedAt: new Date(nowMs - 90_000).toISOString(),
        },
      }),
    ).toBe(
      "Auto-resume waits: provider usage is at 96% of a window, past the 90% guard. Checked 1 minute ago.",
    );
  });

  it("says the guard waits for a current reading or cannot read usage", () => {
    expect(
      scheduled({
        percent: 90,
        nowMs,
        observed: {
          status: "stale",
          highestUsedPercent: 40,
          checkedAt: new Date(nowMs - 120 * 60_000).toISOString(),
        },
      }),
    ).toBe(
      "Auto-resume waits for a current provider usage reading. The last one is from 120 minutes ago.",
    );
    expect(
      scheduled({
        percent: 90,
        nowMs,
        observed: { status: "unknown", highestUsedPercent: null, checkedAt: null },
      }),
    ).toBe("Auto-resume waits: provider usage cannot be read, so the 90% guard holds it.");
  });

  // ChatView re-runs the guard on the minute clock; it is 40 seconds into that minute.
  const exactNowMs = Date.parse("2026-10-20T13:30:40.000Z");
  const guardOn = (
    usedPercent: number,
    checkedAtMs: number | null,
    percent: number | null = 90,
  ) => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(exactNowMs);
    return autoResumeQuotaHold({
      percent,
      resetAt: "2026-10-20T13:00:00.000Z",
      usageLimits:
        checkedAtMs === null
          ? undefined
          : {
              checkedAt: new Date(checkedAtMs).toISOString(),
              windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent }],
            },
      environmentId: EnvironmentId.make("environment-1"),
      clockMinute: "2026-10-20T13:30",
    });
  };

  it("lets a fresh reading under the guard through, even one from later in this minute", () => {
    expect(guardOn(40, exactNowMs - 20_000)).toBeNull();
    expect(guardOn(40, exactNowMs - 15 * 60_000)).toBeNull();
    expect(guardOn(100, exactNowMs - 2 * 60 * 60_000, null)).toBeNull();
  });

  it("holds a future-dated, stale, missing or at-the-guard reading, aged at the exact time", () => {
    expect(guardOn(40, exactNowMs + 1_000)?.observed.status).toBe("stale");
    expect(guardOn(40, exactNowMs - 15 * 60_000 - 1_000)?.observed.status).toBe("stale");
    expect(guardOn(40, null)?.observed.status).toBe("unknown");
    const nearLimit = guardOn(96, exactNowMs - 3.5 * 60_000);
    expect(nearLimit && scheduled(nearLimit)).toBe(
      "Auto-resume waits: provider usage is at 96% of a window, past the 90% guard. Checked 3 minutes ago.",
    );
  });
});
