import { expect, it } from "vite-plus/test";

import { threadTokenSummary } from "./usageBreakdown";

it("distinguishes absent counters from zero and shows only known thread usage", () => {
  const reported = (total: number) => ({ total, reported: 1, missing: 0 });
  const missing = { total: null, reported: 0, missing: 1 };
  const status = { complete: 1, pending: 0, unavailable: 0, partial: 0 };
  const totals = { inputTokens: reported(75), outputTokens: reported(25), status };
  expect(threadTokenSummary(totals)).toEqual({ total: 100, lowerBound: false, inputShare: 75 });
  expect(threadTokenSummary({ ...totals, inputTokens: missing, outputTokens: missing })).toBeNull();
  expect(threadTokenSummary({ ...totals, outputTokens: missing })).toEqual({
    total: 75,
    lowerBound: true,
    inputShare: null,
  });
  expect(
    threadTokenSummary({ ...totals, inputTokens: reported(0), outputTokens: reported(0) }),
  ).toEqual({
    total: 0,
    lowerBound: false,
    inputShare: null,
  });
  expect(threadTokenSummary({ ...totals, status: { ...status, pending: 1 } })?.lowerBound).toBe(
    true,
  );
});
