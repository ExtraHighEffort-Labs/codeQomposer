import {
  type EnvironmentId,
  type HeadroomEntry,
  type ScopedProjectRef,
  type ServerConfig,
  type ThreadId,
  type TicketRecord,
  WS_METHODS,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createHeadroomAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  input: {
    readonly activeProjectRefAtom: Atom.Atom<ScopedProjectRef | null>;
    readonly connectionPhaseAtom: (
      id: EnvironmentId,
    ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
    readonly configValueAtom: (id: EnvironmentId) => Atom.Atom<ServerConfig | null>;
    readonly environmentProjectRefsAtom: (
      id: EnvironmentId,
    ) => Atom.Atom<readonly ScopedProjectRef[]>;
  },
) {
  const focus = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:headroom:focus",
    tag: WS_METHODS.headroomFocus,
  });

  const focusProjectAtom = Atom.make((get) => {
    const project = get(input.activeProjectRefAtom);
    if (project === null) return null;
    const { environmentId } = project;
    if (get(input.connectionPhaseAtom(environmentId)) !== "connected") return null;
    const config = get(input.configValueAtom(environmentId));
    if (config?.headroom !== true) return null;
    const { preset, prioritizeActiveProject } = config.settings.headroom;
    if (preset === "custom" && !prioritizeActiveProject) return null;
    if (!get(focus.permissionAtom(environmentId))) return null;
    return get(input.environmentProjectRefsAtom(environmentId)).length > 1 ? project : null;
  }).pipe(Atom.withLabel("environment-data:headroom:focus-project"));

  return {
    focus,
    focusProjectAtom,
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:headroom:state",
      tag: WS_METHODS.headroomSubscribe,
      idleTtlMs: 0,
    }),
    runNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:headroom:run-now",
      tag: WS_METHODS.headroomRunNow,
    }),
  };
}

export function canWaitForHeadroom(ticket: TicketRecord) {
  return (
    ticket.status === "queued" ||
    ticket.status === "working" ||
    ticket.status === "talking_to_lead" ||
    ticket.status === "reviewing"
  );
}

export function ticketHeadroomEntry(
  entries: readonly HeadroomEntry[],
  lead: ThreadId,
  ticket: TicketRecord,
) {
  return entries.find(
    (entry) =>
      (entry.parentThreadId === lead && entry.ticketId === ticket.id) ||
      (ticket.childThreadId != null && entry.threadId === ticket.childThreadId),
  );
}
