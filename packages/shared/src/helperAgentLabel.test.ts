import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { helperAgentLabel } from "./helperAgentLabel.ts";

describe("helperAgentLabel", () => {
  const drivers: Record<string, string> = { codex: "codex", claudeAgent: "claudeAgent" };
  const driverOf = (instanceId: string) => drivers[instanceId];

  it("names the agent and model a helper will run on", () => {
    expect(
      helperAgentLabel(
        { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" },
        driverOf,
      ),
    ).toBe("Codex · gpt-6-luna");
  });

  it("falls back to the instance id when the driver has no display name", () => {
    expect(
      helperAgentLabel(
        { instanceId: ProviderInstanceId.make("custom-1"), model: "m" },
        () => "unknownDriver",
      ),
    ).toBe("custom-1 · m");
  });

  it("names a built-in instance that settings do not list by its id as driver", () => {
    expect(
      helperAgentLabel(
        { instanceId: ProviderInstanceId.make("codex"), model: "luna" },
        () => undefined,
      ),
    ).toBe("Codex · luna");
  });

  it("returns null without a selection", () => {
    expect(helperAgentLabel(null, driverOf)).toBeNull();
    expect(helperAgentLabel(undefined, driverOf)).toBeNull();
  });
});
