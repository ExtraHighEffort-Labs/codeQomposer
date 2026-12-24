import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { isCurrentModelPick } from "./ProviderModelPicker.logic";

const opus = { slug: "claude-opus-5-5", name: "Claude Opus 5.5", shortName: "Opus 5.5" };
const sonnet = { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", shortName: "Sonnet 5.5" };
describe("isCurrentModelPick", () => {
  const work = ProviderInstanceId.make("claude_work");
  const first = { instanceId: work, model: opus.slug };
  const draftWith = (pick: typeof first) => ({
    activeProvider: work,
    modelSelectionByProvider: { [work]: pick },
  });

  it("reports a failed save only while that pick is still the draft's choice", () => {
    expect(isCurrentModelPick(draftWith(first), first)).toBe(true);
    // A later pick of the same model is its own request; the older failure is stale.
    expect(isCurrentModelPick(draftWith({ ...first }), first)).toBe(false);
    expect(isCurrentModelPick(draftWith({ instanceId: work, model: sonnet.slug }), first)).toBe(
      false,
    );
    expect(isCurrentModelPick({ activeProvider: null, modelSelectionByProvider: {} }, first)).toBe(
      false,
    );
    expect(isCurrentModelPick(undefined, first)).toBe(false);
  });
});
