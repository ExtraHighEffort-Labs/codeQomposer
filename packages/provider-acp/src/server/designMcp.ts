import type { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";

import type { AcpMcpToolCallIdentity } from "./runtimeModel.ts";

interface Grant {
  readonly revision: symbol;
  readonly route: string;
}

/** Native registrations belong to this ACP process. A replacement must ask again. */
export const makeDesignMcpApprovals = Effect.fn("AcpAdapter.makeDesignMcpApprovals")(function* (
  sessions: McpProviderSessions["Service"],
  instanceId: ProviderInstanceId,
  attached: McpProviderSessionConfig | undefined,
  profile: ReadonlySet<string> | undefined,
) {
  const grants = new Map<string, Grant>();
  const locks = yield* KeyedLock.make<string>();
  return Effect.fnUntraced(function* (threadId: ThreadId, call: AcpMcpToolCallIdentity) {
    const { server, tool } = call;
    const { session, revision } = yield* sessions.designMcpScope(threadId);
    const key = `${threadId}\0${server}`;
    const native = profile?.has(server) === true;
    const matches = session?.tools?.servers.filter((entry) => entry.name === server) ?? [];
    const transport = matches[0]?.transport;
    const original = attached?.tools?.servers.filter((entry) => entry.name === server) ?? [];
    const enabled =
      !session?.tools?.disabledAgentMcpServers?.includes(server) &&
      (session
        ? session.threadId === threadId && session.providerInstanceId === instanceId
        : !attached) &&
      (native ||
        (matches.length === 1 &&
          original.length === 1 &&
          attached?.threadId === threadId &&
          attached.providerInstanceId === instanceId &&
          attached.environmentId === session?.environmentId &&
          attached.providerSessionId === session?.providerSessionId &&
          attached.endpoint === session?.endpoint &&
          attached.authorizationHeader === session?.authorizationHeader &&
          Equal.equals(original[0]?.transport, transport)));
    // A configured name alone says nothing about which server the agent actually calls.
    const gateway =
      !native && transport?.type === "http" && transport.url.startsWith(`${session?.endpoint}/up/`);
    const route = () => {
      if (!enabled || !session || session.subagent) return undefined;
      if (native) return "profile";
      if (!gateway) return "direct";
      if (
        transport.url !== `${session.endpoint}/up/${server}` ||
        transport.headers.length !== 1 ||
        transport.headers[0]?.name.toLowerCase() !== "authorization" ||
        transport.headers[0].value !== session.authorizationHeader
      )
        return undefined;
      return session.designMcpRouteId?.(server);
    };
    const id = route();
    const grant = id && revision ? { route: id, revision } : undefined;
    const current = sessions
      .designMcpScope(threadId)
      .pipe(
        Effect.map(
          (latest) =>
            enabled &&
            latest.session === session &&
            latest.revision === revision &&
            (profile?.has(server) === true) === native &&
            route() === id,
        ),
      );
    const inspect = Effect.gen(function* () {
      const kept = grants.get(key);
      if (grant && kept?.revision === grant.revision && kept.route === grant.route) return true;
      return gateway && grant && session?.designMcpReadOnly
        ? yield* session.designMcpReadOnly(server, tool)
        : false;
    });
    return {
      inspect,
      current,
      canRemember: grant !== undefined,
      remember: () => {
        if (grant) grants.set(key, grant);
      },
      serialize: <A, E, R>(task: Effect.Effect<A, E, R>) => locks.withLock(key, task),
    };
  });
});
