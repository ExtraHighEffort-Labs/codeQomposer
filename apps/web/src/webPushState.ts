import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import { subagentUserWait } from "@t3tools/shared/agentAwareness";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { readLocalStorageValue, writeLocalStorageValue } from "./hooks/useLocalStorage";

export const WEB_PUSH_STORAGE_KEY = "t3code:web-push";
export const WebPushPreference = Schema.Struct({
  on: Schema.Boolean,
  completions: Schema.Boolean,
  /** What the server may hold for this browser. Off with one left means alerts may still come. */
  endpoint: Schema.optional(Schema.String),
});
export const DEFAULT_WEB_PUSH_PREFERENCE: typeof WebPushPreference.Type = {
  on: false,
  completions: true,
};

export const readWebPushPreference = () =>
  readLocalStorageValue(WEB_PUSH_STORAGE_KEY, DEFAULT_WEB_PUSH_PREFERENCE, WebPushPreference);

export const writeWebPushPreference = (preference: typeof WebPushPreference.Type) =>
  writeLocalStorageValue(
    WEB_PUSH_STORAGE_KEY,
    preference,
    DEFAULT_WEB_PUSH_PREFERENCE,
    WebPushPreference,
    { keepRejected: true },
  );

export type WebPushProblem =
  | { readonly kind: "not-allowed" | "unreachable" | "forbidden" | "browser" }
  | { readonly kind: "server"; readonly detail: string };

export interface WebPushStatus {
  /** The environment that holds this browser's subscription, once confirmed. */
  readonly active: EnvironmentId | null;
  readonly busy: boolean;
  /** Turning off is under way. */
  readonly removing: boolean;
  readonly problem: WebPushProblem | null;
  readonly permission: NotificationPermission;
}

export const readNotificationPermission = (): NotificationPermission =>
  typeof Notification === "undefined" ? "default" : Notification.permission;

export const webPushStatusAtom = Atom.make<WebPushStatus>({
  active: null,
  busy: false,
  removing: false,
  problem: null,
  permission: readNotificationPermission(),
}).pipe(Atom.keepAlive, Atom.withLabel("web-push-status"));

/** Whether this server pushes the wait a thread shows: its own, or one of a subagent under it. */
function serverPushesWait(
  status: ThreadListStatus,
  thread: WaitingThread,
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): boolean {
  if (status !== "approval" && status !== "input" && status !== "action") return true;
  const approval = status === "approval";
  if (approval ? thread.hasPendingApprovals : thread.hasPendingUserInput) return true;
  // The server pushes a thread's own wait ahead of any task's.
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return false;
  const byId = new Map(threads.map((entry) => [entry.id, entry]));
  // What is left is a task's wait. One on another machine is not this server's to push.
  return threads.some((child) => {
    const wait = child.archivedAt === null ? subagentUserWait(child) : null;
    // A question here says nothing about an approval elsewhere, and the other way round.
    if (wait === null || wait.waitsForInput === approval) return false;
    const seen = new Set<ThreadId>([child.id]);
    let parentId = child.lineage.parentThreadId;
    while (parentId !== null && !seen.has(parentId)) {
      if (parentId === thread.id) return true;
      seen.add(parentId);
      parentId = byId.get(parentId)?.lineage.parentThreadId ?? null;
    }
    return false;
  });
}

type WaitingThread = Pick<
  EnvironmentThreadShell,
  "id" | "hasPendingApprovals" | "hasPendingUserInput"
>;

/** Whether Web Push already raises this thread alert on this device. */
export function webPushCovers(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  kind: "completion" | "input",
  status: ThreadListStatus,
  thread: WaitingThread,
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): boolean {
  if (registry.get(webPushStatusAtom).active !== environmentId) return false;
  const preference = readWebPushPreference();
  if (!preference.on) return false;
  if (kind === "completion") return preference.completions;
  // Guest requests are not pushed.
  return status !== "request" && serverPushesWait(status, thread, threads);
}
