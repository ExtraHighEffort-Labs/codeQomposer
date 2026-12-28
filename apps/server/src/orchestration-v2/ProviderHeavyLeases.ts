import type { OrchestrationV2AppThread, ThreadId } from "@t3tools/contracts";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as HeavyLeaseHost from "../headroom/HeavyLeaseHost.ts";

export interface ProviderHeavyLeases {
  /**
   * The policy with this thread's lease access in its environment. Stable while the thread stays
   * attached, because a changed environment makes adapters replace their process.
   */
  readonly withAccess: (
    threadId: ThreadId,
    policy: ProviderAdapterRuntimePolicy,
  ) => Effect.Effect<ProviderAdapterRuntimePolicy>;
  /** Forgets a detached thread at once, so a new attachment never reuses its access. */
  readonly forget: (threadId: ThreadId) => void;
  /** Revokes what `forget` dropped, ending those threads' waits and leases. */
  readonly revokeForgotten: Effect.Effect<void>;
}

interface ThreadAccess {
  readonly scope: Scope.Closeable;
  readonly environment: Readonly<Record<string, Redacted.Redacted<string>>>;
}

const NO_LEASES: ProviderHeavyLeases = {
  withAccess: (_threadId, policy) => Effect.succeed(policy),
  forget: () => {},
  revokeForgotten: Effect.void,
};

/** Lease access for the threads of one provider session. Closing `sessionScope` revokes all of it. */
export const makeProviderHeavyLeases = Effect.fn("ProviderHeavyLeases.make")(function* (input: {
  readonly host: Option.Option<HeavyLeaseHost.HeavyLeaseHost["Service"]>;
  readonly sessionScope: Scope.Scope;
  readonly findThread: (
    threadId: ThreadId,
  ) => Effect.Effect<Pick<OrchestrationV2AppThread, "projectId" | "lineage"> | null>;
}) {
  if (Option.isNone(input.host)) return NO_LEASES;
  const host = input.host.value;
  const lock = yield* Semaphore.make(1);
  const accessByThread = new Map<ThreadId, ThreadAccess>();
  const forgotten = new Set<ThreadAccess>();

  const open = Effect.fnUntraced(function* (threadId: ThreadId) {
    const thread = yield* input.findThread(threadId);
    if (thread === null) return undefined;
    const { parentThreadId, relationshipToParent, ticket } = thread.lineage;
    const scope = yield* Scope.fork(input.sessionScope);
    const environment = yield* host
      .environment({
        projectId: thread.projectId,
        threadId,
        ...(parentThreadId === null || relationshipToParent !== "subagent"
          ? {}
          : { parentThreadId }),
        ...(ticket === undefined ? {} : { ticketId: ticket.ticketId }),
      })
      .pipe(Scope.provide(scope));
    const access: ThreadAccess = {
      scope,
      environment: Object.fromEntries(
        Object.entries(environment).map(([name, value]) => [name, Redacted.make(value)]),
      ),
    };
    accessByThread.set(threadId, access);
    return access;
  });

  return {
    withAccess: (threadId, policy) =>
      lock.withPermit(
        Effect.gen(function* () {
          const access = accessByThread.get(threadId) ?? (yield* open(threadId));
          return access === undefined || Object.keys(access.environment).length === 0
            ? policy
            : { ...policy, environment: { ...policy.environment, ...access.environment } };
        }).pipe(Effect.uninterruptible),
      ),
    forget: (threadId) => {
      const access = accessByThread.get(threadId);
      if (access === undefined) return;
      accessByThread.delete(threadId);
      forgotten.add(access);
    },
    revokeForgotten: Effect.suspend(() => {
      const scopes = [...forgotten].map(({ scope }) => scope);
      forgotten.clear();
      return Effect.forEach(scopes, (scope) => Scope.close(scope, Exit.void), { discard: true });
    }).pipe(Effect.uninterruptible),
  } satisfies ProviderHeavyLeases;
});
