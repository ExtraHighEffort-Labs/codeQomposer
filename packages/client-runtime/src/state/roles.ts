import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createRoleAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const state = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:roles:state",
    tag: WS_METHODS.roleSubscribe,
    idleTtlMs: 0,
  });
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial",
    key: ({ environmentId, input }: Parameters<typeof state>[0]) =>
      JSON.stringify([environmentId, input.projectId]),
  } as const;

  return {
    state,
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:save",
      tag: WS_METHODS.roleSave,
      scheduler,
      concurrency,
    }),
    archive: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:archive",
      tag: WS_METHODS.roleArchive,
      scheduler,
      concurrency,
    }),
    open: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:open",
      tag: WS_METHODS.roleOpen,
      scheduler,
      concurrency,
    }),
    propose: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:propose",
      tag: WS_METHODS.rolePropose,
      scheduler,
      concurrency,
    }),
    decide: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:decide",
      tag: WS_METHODS.roleDecide,
      scheduler,
      concurrency,
    }),
    read: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:read",
      tag: WS_METHODS.roleRead,
      scheduler,
      concurrency,
    }),
    refresh: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:refresh",
      tag: WS_METHODS.roleRefresh,
      scheduler,
      concurrency,
    }),
  };
}
