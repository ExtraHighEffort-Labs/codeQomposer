import { describe, expect, it } from "vite-plus/test";

import { walkthroughStaleness } from "./ticketWalkthrough.ts";

describe("walkthroughStaleness", () => {
  const walkthrough = { specVersion: 2, generatedAt: "2026-01-02T00:00:00.000Z", stale: false };
  const spec = (version: number) => ({ version, content: "Spec" });

  it("flags a walkthrough the spec or the saved results have moved past", () => {
    expect(walkthroughStaleness({ spec: spec(2) }, walkthrough)).toBeNull();
    expect(walkthroughStaleness({ spec: spec(3) }, walkthrough)).toBe("spec");
    const entry = { specVersion: 2, generatedAt: walkthrough.generatedAt, stale: true };
    expect(walkthroughStaleness({ spec: spec(2), walkthroughs: [entry] }, walkthrough)).toBe(
      "results",
    );
    // A second connection refreshed the receipt for the same spec.
    expect(
      walkthroughStaleness(
        {
          spec: spec(2),
          walkthroughs: [{ ...entry, generatedAt: "2026-01-03T00:00:00.000Z", stale: false }],
        },
        walkthrough,
      ),
    ).toBe("results");
    // A task's entry says nothing about the whole Swarm's walkthrough.
    expect(
      walkthroughStaleness(
        { spec: spec(2), walkthroughs: [{ ...entry, ticketId: "T-1" }] },
        walkthrough,
      ),
    ).toBeNull();
  });
});
