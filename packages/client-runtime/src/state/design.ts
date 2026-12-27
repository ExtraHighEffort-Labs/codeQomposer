import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createDesignAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  // Edits and snapshots of one design each expect the revision the one before left.
  const scheduler = createAtomCommandScheduler();
  const threadKey = (target: {
    readonly environmentId: string;
    readonly input: { readonly threadId: string };
  }) => JSON.stringify([target.environmentId, target.input.threadId]);
  const concurrency = { mode: "serial", key: threadKey } as const;

  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:design:state",
      tag: WS_METHODS.designSubscribe,
    }),
    file: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:design:file",
      tag: WS_METHODS.designReadFile,
    }),
    edit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:design:edit",
      tag: WS_METHODS.designEdit,
      scheduler,
      concurrency,
    }),
    snapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:design:snapshot",
      tag: WS_METHODS.designSnapshot,
      scheduler,
      concurrency,
    }),
    captureSnapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:design:capture-snapshot",
      tag: WS_METHODS.designCaptureSnapshot,
    }),
    captureFrame: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:design:capture-frame",
      tag: WS_METHODS.designCaptureFrame,
    }),
    saveToRepo: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:design:save-to-repo",
      tag: WS_METHODS.designSaveToRepo,
      scheduler,
      concurrency,
    }),
  };
}
