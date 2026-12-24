import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export function createMachineHandoffEnvironment<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    send: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:machine-handoff:send",
      tag: WS_METHODS.machineHandoffSend,
    }),
    inbox: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:machine-handoff:inbox",
      tag: WS_METHODS.machineHandoffInbox,
    }),
    dismiss: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:machine-handoff:dismiss",
      tag: WS_METHODS.machineHandoffDismiss,
    }),
  };
}
