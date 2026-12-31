import {
  type HeldRoleMessage,
  sameRoleMessage,
  sendRoleMessage,
} from "@t3tools/client-runtime/state/role-handoffs";
import type {
  EnvironmentId,
  ProposeRoleHandoffInput,
  RoleHandoff,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { create } from "zustand";

type Delivery = Omit<Parameters<typeof sendRoleMessage>[0], "held" | "hold">;

interface Sending {
  readonly input: ProposeRoleHandoffInput;
  readonly sent: Promise<RoleHandoff | null>;
}

// Kept outside the form, which can close or unmount before the host answers.
const held = new Map<string, readonly HeldRoleMessage[]>();
const useSending = create<ReadonlyMap<string, Sending>>(() => new Map());

const threadKey = ({ environmentId, threadId }: ScopedThreadRef) =>
  JSON.stringify([environmentId, threadId]);

/** Whether this window is sending a message from the chat, so its saved draft isn't shown yet. */
export function useIsSendingRoleMessage(threadRef: ScopedThreadRef) {
  const key = threadKey(threadRef);
  return useSending((sending) => sending.has(key));
}

/** One message per chat at a time. The same message asked for twice shares one send. */
export async function deliverRoleMessage(
  environmentId: EnvironmentId,
  delivery: Delivery,
): Promise<RoleHandoff | null> {
  const { input } = delivery;
  const key = threadKey({ environmentId, threadId: input.threadId });
  const current = useSending.getState().get(key);
  if (current) return sameRoleMessage(current.input, input) ? current.sent : null;
  const sent = sendRoleMessage({
    ...delivery,
    held: held.get(key) ?? [],
    hold: (messages) => {
      if (messages.length > 0) held.set(key, messages);
      else held.delete(key);
    },
  }).finally(() =>
    useSending.setState((sending) => {
      const next = new Map(sending);
      next.delete(key);
      return next;
    }, true),
  );
  useSending.setState((sending) => new Map(sending).set(key, { input, sent }), true);
  return sent;
}
