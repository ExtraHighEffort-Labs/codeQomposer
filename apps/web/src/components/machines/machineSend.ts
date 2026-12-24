import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, ProviderInstanceId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { randomUUID } from "../../lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";

declare module "@tanstack/react-router" {
  interface HistoryState {
    machineSend?: string;
  }
}

// Only the originating tab can consume a Send click. History contains no message or authority to send.
let pending: {
  readonly id: string;
  readonly key: string;
  readonly prompt: string;
  readonly provider: ProviderInstanceId;
  readonly cancel: () => void;
} | null = null;

export async function sendFromMachine(
  router: AnyRouter,
  target: ScopedThreadRef,
  provider: ProviderInstanceId,
  prompt: string,
) {
  pending?.cancel();
  const id = randomUUID();
  const cancel = () => {
    if (pending?.id === id) pending = null;
    unsubscribe();
  };
  const unsubscribe = router.subscribe("onBeforeNavigate", ({ toLocation, fromLocation }) => {
    if (toLocation.state.machineSend !== id || fromLocation?.state.machineSend === id) cancel();
  });
  pending = { id, key: scopedThreadKey(target), provider, prompt, cancel };
  try {
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(target),
      state: { machineSend: id },
    });
  } finally {
    if (router.state.location.state.machineSend !== id) cancel();
  }
}

export function consumeMachineSend(id: string, key: string) {
  if (!pending || pending.id !== id || pending.key !== key) return null;
  const request = pending;
  request.cancel();
  return request;
}
