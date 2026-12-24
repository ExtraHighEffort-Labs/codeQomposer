import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";

/** Why a machine cannot take a draft right now. Connecting is a wait, not a loss. */
export type MachineBlock = "removed" | "offline" | "connecting" | "read-only";

export interface MachineFacts {
  /** null when the machine is no longer in this client's catalog. */
  readonly phase: EnvironmentConnectionPhase | null;
  readonly canOperate: boolean;
}

export function resolveMachineBlock(facts: MachineFacts | undefined): MachineBlock | null {
  if (!facts || facts.phase === null) return "removed";
  if (facts.phase === "connecting" || facts.phase === "reconnecting") return "connecting";
  // Send refuses every phase but connected, so anything else needs a deliberate choice.
  if (facts.phase !== "connected") return "offline";
  if (!facts.canOperate) return "read-only";
  return null;
}

/**
 * Auto routing as Send sees it: `resolved` once the draft names the chosen machine,
 * `unavailable` when no machine was chosen and none is being checked.
 */
export type AutoRouteStatus = "resolved" | "checking" | "unavailable";

export function resolveAutoRouteStatus(input: {
  readonly automaticEnvironment: boolean;
  readonly loadBalancedEnvironmentId: EnvironmentId | null;
  readonly pending: boolean;
  readonly chosenEnvironmentId: EnvironmentId | null;
}): AutoRouteStatus | null {
  if (!input.automaticEnvironment) return null;
  if (input.loadBalancedEnvironmentId !== null) return "resolved";
  // A pick that settled but is not written to the draft yet is still being checked.
  if (input.pending || input.chosenEnvironmentId !== null) return "checking";
  return "unavailable";
}

export type DraftLocationState =
  | "ready"
  | "switching"
  | "checking"
  | "connecting"
  | "lost"
  | "unresolved";

export interface DraftLocation {
  readonly state: DraftLocationState;
  /** The machine to name: a switch in flight names its target, never the machine it leaves. */
  readonly shownEnvironmentId: EnvironmentId;
  readonly block: MachineBlock | null;
  /** Machines that can take the draft instead, offered only when it cannot run where it is. */
  readonly alternatives: ReadonlyArray<EnvironmentId>;
}

export function resolveDraftLocation(input: {
  readonly environmentId: EnvironmentId;
  readonly pendingEnvironmentId: EnvironmentId | null;
  readonly auto: AutoRouteStatus | null;
  readonly machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly block: MachineBlock | null;
  }>;
  /** The block of the machine the draft is on, which may be missing from `machines`. */
  readonly block: MachineBlock | null;
  readonly canChange: boolean;
}): DraftLocation {
  const pending = input.pendingEnvironmentId;
  if (pending !== null && pending !== input.environmentId) {
    return {
      state: "switching",
      shownEnvironmentId: pending,
      block: null,
      alternatives: [],
    };
  }
  const block = input.block;
  const choosable = (exclude: EnvironmentId | null) =>
    input.canChange
      ? input.machines
          .filter((machine) => machine.block === null && machine.environmentId !== exclude)
          .map((machine) => machine.environmentId)
      : [];
  if (input.auto === "checking") {
    return { state: "checking", shownEnvironmentId: input.environmentId, block, alternatives: [] };
  }
  if (input.auto === "unavailable") {
    return {
      state: "unresolved",
      shownEnvironmentId: input.environmentId,
      block,
      alternatives: choosable(null),
    };
  }
  if (block === "connecting") {
    return {
      state: "connecting",
      shownEnvironmentId: input.environmentId,
      block,
      alternatives: [],
    };
  }
  if (block !== null) {
    return {
      state: "lost",
      shownEnvironmentId: input.environmentId,
      block,
      alternatives: choosable(input.environmentId),
    };
  }
  return { state: "ready", shownEnvironmentId: input.environmentId, block: null, alternatives: [] };
}

/** A new problem opens the location panel once; closing it again holds until the location changes. */
export function resolveLocationPanelOpen(input: {
  readonly choice: { readonly key: string; readonly open: boolean } | null;
  readonly key: string;
  readonly attention: boolean;
}): boolean {
  if (input.choice?.key === input.key) return input.choice.open;
  return (input.choice?.open ?? false) || input.attention;
}
