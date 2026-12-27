import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createKnowledgeAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const state = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:knowledge:state",
    tag: WS_METHODS.knowledgeSubscribe,
    idleTtlMs: 0,
  });
  const projectState = ({ environmentId, input }: Parameters<typeof state>[0]) =>
    state({ environmentId, input: { projectId: input.projectId } });
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial",
    key: ({ environmentId, input }: Parameters<typeof state>[0]) =>
      JSON.stringify([environmentId, input.projectId]),
  } as const;

  return {
    state,
    browse: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:knowledge:browse",
      tag: WS_METHODS.knowledgeBrowse,
      idleTtlMs: 0,
    }),
    importVault: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:knowledge:import",
      tag: WS_METHODS.knowledgeImport,
      scheduler,
      concurrency,
    }),
    lookup: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:knowledge:lookup",
      tag: WS_METHODS.knowledgeLookup,
      idleTtlMs: 0,
      refreshTrigger: projectState,
    }),
    read: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:knowledge:read",
      tag: WS_METHODS.knowledgeRead,
      idleTtlMs: 0,
      refreshTrigger: projectState,
    }),
    receipt: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:knowledge:receipt",
      tag: WS_METHODS.knowledgeReceipt,
      idleTtlMs: 0,
      refreshTrigger: ({ environmentId, input }) =>
        state({ environmentId, input: { projectId: input.projectId, threadId: input.threadId } }),
    }),
    write: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:knowledge:write",
      tag: WS_METHODS.knowledgeWrite,
      scheduler,
      concurrency,
    }),
    decide: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:knowledge:decide",
      tag: WS_METHODS.knowledgeDecide,
      scheduler,
      concurrency,
    }),
  };
}
