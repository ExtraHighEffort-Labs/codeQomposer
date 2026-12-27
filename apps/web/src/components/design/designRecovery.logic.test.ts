import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { designActionBlocked } from "./designRecovery.logic";

it("offers recovery for a denied tool without treating ordinary failures or approvals as denials", () => {
  const blocked = (item: Partial<OrchestrationV2TurnItem>, failed = true) =>
    designActionBlocked({
      id: "step",
      createdAt: "",
      label: "tool",
      tone: "tool",
      toolLifecycleStatus: failed ? "failed" : "completed",
      structuredPayload: item as OrchestrationV2TurnItem,
    });
  expect(blocked({ type: "command_execution", output: "rejected by policy" })).toBe(true);
  expect(blocked({ type: "command_execution", outputOmitted: true, exitCode: 1 })).toBe(false);
  expect(blocked({ type: "dynamic_tool", outputOmitted: true })).toBe(false);
  expect(blocked({ type: "dynamic_tool", outputOmitted: true, outputIndicatesDenial: true })).toBe(
    true,
  );
  expect(blocked({ type: "file_change", status: "failed", diffStr: "file missing" })).toBe(false);
  expect(blocked({ type: "command_execution", input: "echo read-only", output: "missing" })).toBe(
    false,
  );
  expect(
    blocked({ type: "command_execution", output: "permission denied", exitCode: 0 }, false),
  ).toBe(false);
  expect(
    blocked({ type: "dynamic_tool", output: { content: [{ text: "off during a Design turn" }] } }),
  ).toBe(true);
  expect(blocked({ type: "approval_request", reason: "read-only" })).toBe(false);
});
