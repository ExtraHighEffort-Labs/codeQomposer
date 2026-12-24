import * as DateTime from "effect/DateTime";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { formatDiagnosticsDuration, recentFailureAt } from "./DiagnosticsSettings.logic";

const runtime = vi.hoisted(() => ({ formattingLocale: "en" as string | undefined }));
vi.mock("../../i18n/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../i18n/runtime")>()),
  getFormattingLocale: () => runtime.formattingLocale,
}));

afterEach(() => {
  runtime.formattingLocale = "en";
});

const at = (minutes: number) => DateTime.makeUnsafe(minutes * 60_000);

describe("recentFailureAt", () => {
  it.each([
    { ended: [], recent: null },
    { ended: [100, 150, 120], recent: 150 },
    { ended: [140], recent: 140 },
    { ended: [139, 20], recent: null },
  ])("reads the newest failure within the hour before the reading from $ended", (example) => {
    const newest = recentFailureAt(
      example.ended.map((minutes) => ({ endedAt: at(minutes) })),
      at(200),
    );
    expect(newest === null ? null : DateTime.toEpochMillis(newest) / 60_000).toBe(example.recent);
  });
});

describe("formatDiagnosticsDuration", () => {
  it.each([
    { milliseconds: 1_100, text: "1.10 s" },
    { milliseconds: 1_500, text: "1.50 s" },
    { milliseconds: 2_000, text: "2 s" },
    { milliseconds: 12_000, text: "12 s" },
    { milliseconds: 12_340, text: "12.3 s" },
    { milliseconds: 100_000, text: "100 s" },
  ])("prints $milliseconds ms as $text", ({ milliseconds, text }) => {
    expect(formatDiagnosticsDuration(milliseconds)).toBe(text);
  });

  it("uses the app language's decimal separator", () => {
    runtime.formattingLocale = "de";
    expect(formatDiagnosticsDuration(1_500)).toBe("1,50 s");
    expect(formatDiagnosticsDuration(12_340)).toBe("12,3 s");
  });

  it("writes whole milliseconds in the locale's digits", () => {
    runtime.formattingLocale = "ar-EG";
    expect(formatDiagnosticsDuration(999.4)).toBe("٩٩٩ ms");
  });

  it("keeps rounding and drops an all-zero fraction", () => {
    expect(formatDiagnosticsDuration(999.4)).toBe("999 ms");
    expect(formatDiagnosticsDuration(1_999.6)).toBe("2 s");
    expect(formatDiagnosticsDuration(10_000)).toBe("10 s");
  });
});
