import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

// A hold in the brief takes precedence over the default, including on the first manual Swarm turn.
export function requestsDispatchHold(prompt: string): boolean {
  const text = prompt.replace(/\s+/g, " ");
  return (
    /\b(?:wait|pause|hold|stop|until|unless)\b/i.test(text) ||
    /\b(?:before (?:you )?(?:start|dispatch|launch)|only (?:start|dispatch|launch|after)|after I|my (?:approval|go[- ]?ahead|sign[- ]?off)|(?:need|require|await|pending|for|get) (?:approval|confirmation)|(?:ask|let) me|(?:plan|spec) (?:first|only)|auto[- ]?dispatch (?:off|disabled))\b/i.test(
      text,
    ) ||
    /\b(?:no|not|never|don['’]t|without|avoid|disable|stop|skip)\b[^.!?\n]{0,60}\b(?:start|run|dispatch|launch|send|spawn|delegat|swarm|(?:sub[- ]?)?agents?|tasks?|workers?|parallel)/i.test(
      text,
    )
  );
}

// Only a direct request at the start of a message can enroll a lead and spend provider quota.
export function swarmRequest(prompt: string) {
  const text = prompt.trim();
  const request =
    /^(?:(?:can|could|would) you\s+)?(?:please,?\s+)?(?:swarm this|split this(?: (?:task|work))? (?:across|among|between) (?:(?:[1-9]\d*|two|three|four|five|six|seven|eight|nine|ten) )?sub[- ]?agents)\b/i.exec(
      text,
    );
  if (!request) return undefined;
  const rest = text.slice(request[0].length);
  const standalone = /^[ \t]*(?:,?\s*please)?[!?.]?$/i.test(rest);
  const withBrief =
    /^(?:[ \t]*(?:[:—–-]|\r?\n|[.!]\s+)|,?\s+and\s+(?!that\b)|[ ,]+(?:pause|wait|hold)\b)/i.test(
      rest,
    );
  if (!standalone && !withBrief) return undefined;
  if (
    /\b(?:do it yourself|never mind|nevermind|don['’]t swarm|do not swarm|just explain)\b/i.test(
      rest,
    )
  )
    return undefined;
  return { autoDispatch: !requestsDispatchHold(rest) };
}

export function createTicketAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const state = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:tickets:state",
    tag: WS_METHODS.ticketSubscribe,
    idleTtlMs: 0,
  });
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial",
    key: ({ environmentId, input }: Parameters<typeof state>[0]) =>
      JSON.stringify([environmentId, input.threadId]),
  } as const;

  return {
    state,
    diff: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:tickets:diff",
      tag: WS_METHODS.ticketDiff,
      idleTtlMs: 0,
      refreshIntervalMs: 10_000,
      refreshTrigger: ({ environmentId, input }) =>
        state({ environmentId, input: { threadId: input.threadId } }),
    }),
    edit: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:edit",
      tag: WS_METHODS.ticketEdit,
      scheduler,
      concurrency,
    }),
    resume: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:resume",
      tag: WS_METHODS.ticketResume,
      scheduler,
      concurrency,
    }),
    steer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:tickets:steer",
      tag: WS_METHODS.ticketSteer,
      scheduler,
      concurrency,
    }),
  };
}
