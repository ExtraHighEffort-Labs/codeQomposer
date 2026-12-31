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
  const memory = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:roles:memory",
    tag: WS_METHODS.roleMemorySubscribe,
    idleTtlMs: 0,
  });
  const studio = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:roles:studio",
    tag: WS_METHODS.studioSubscribe,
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
    memory,
    studio,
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
    resetChat: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:reset-chat",
      tag: WS_METHODS.roleChatReset,
      scheduler,
      concurrency,
    }),
    restoreChat: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:restore-chat",
      tag: WS_METHODS.roleChatRestore,
      scheduler,
      concurrency,
    }),
    studioSend: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:studio-send",
      tag: WS_METHODS.studioSend,
      scheduler,
      concurrency,
    }),
    // A refresh waits for a model, so memory stays out of the queue that opens chats and sends handoffs.
    saveMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:save-memory",
      tag: WS_METHODS.roleMemorySave,
    }),
    refreshMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:roles:refresh-memory",
      tag: WS_METHODS.roleMemoryRefresh,
    }),
  };
}
