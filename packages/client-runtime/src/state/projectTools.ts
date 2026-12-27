import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createProjectToolsAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    setup: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:project-tools:setup",
      tag: WS_METHODS.projectAgentSetup,
      idleTtlMs: 0,
    }),
    feed: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:project-tools:feed",
      tag: WS_METHODS.projectProductionFeed,
      idleTtlMs: 0,
    }),
    investigate: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:project-tools:investigate",
      tag: WS_METHODS.projectProductionInvestigate,
      idleTtlMs: 0,
    }),
    alertHook: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-tools:alert-hook",
      tag: WS_METHODS.projectAlertHook,
    }),
    startRelease: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-tools:start-release",
      tag: WS_METHODS.projectReleaseStart,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.projectId]),
      },
    }),
  };
}
