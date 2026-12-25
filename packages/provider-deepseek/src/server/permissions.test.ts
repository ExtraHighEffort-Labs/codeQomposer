import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { parsePermissionRequest } from "@t3tools/provider-acp/server/runtimeModel";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import type { RequestPermissionRequest } from "effect-acp/compat";

import {
  answerableOptions,
  harnessPermissionDisposition,
  nameFilesOnce,
  presetForPolicy,
} from "./permissions.ts";

const policy = (
  runtimeMode: ProviderAdapterRuntimePolicy["runtimeMode"],
  interactionMode: ProviderAdapterRuntimePolicy["interactionMode"] = "default",
): ProviderAdapterRuntimePolicy => ({ runtimeMode, interactionMode, cwd: null });

const request = (
  kind: "read" | "edit" | "execute",
  optionId = "allow_once",
): RequestPermissionRequest => ({
  sessionId: "session",
  toolCall: { toolCallId: "call", kind },
  options: [
    { optionId, name: "Allow", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
  ],
});

describe("Harness permissions", () => {
  it.each([
    ["approval-required", "read-only"],
    ["auto-accept-edits", "workspace-write"],
    ["full-access", "danger-full-access"],
  ] as const)("%s runs %s, and a plan stays read-only", (mode, preset) => {
    assert.equal(presetForPolicy(policy(mode)), preset);
    assert.equal(presetForPolicy(policy(mode, "plan")), "read-only");
  });

  it("asks before a plan with full access changes anything", () => {
    const plan = policy("full-access", "plan");
    assert.equal(harnessPermissionDisposition(plan, request("read")), "allow");
    assert.equal(harnessPermissionDisposition(plan, request("edit")), "ask");
    assert.equal(harnessPermissionDisposition(plan, request("execute")), "ask");
    assert.equal(harnessPermissionDisposition(policy("full-access"), request("edit")), "allow");
  });

  it.effect("lists a file once in an approval", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const cwd = path.resolve("project");
      const file = path.join(cwd, "sample.txt");
      const edit = request("edit");
      const named = nameFilesOnce(
        {
          ...edit,
          toolCall: {
            ...edit.toolCall,
            rawInput: { file_path: "sample.txt" },
            locations: [{ path: file }],
          },
        },
        cwd,
        path,
      );
      assert.equal(parsePermissionRequest(named).detail, file);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("never approves a plan by itself, so its card can", () => {
    const review = request("edit", "approve-plan");
    assert.equal(harnessPermissionDisposition(policy("full-access"), review), "deny");
    assert.isEmpty(answerableOptions(review));
  });
});
