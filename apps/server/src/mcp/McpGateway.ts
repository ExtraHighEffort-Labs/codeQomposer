// Labs: agents reach the HTTP MCP servers T3 signed in to through T3's own endpoint,
// /mcp/up/<name>. Provider config holds only that URL and the session's T3 bearer; T3 adds
// the upstream's token on the last hop (McpGatewayHttp).
import {
  type McpHttpTransport,
  type ProjectId,
  type ProviderInstanceId,
  type ResolvedMcpServer,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import type {
  McpProviderSessionConfig,
  McpProviderSessionTools,
} from "@t3tools/provider-core/server/mcpSession";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type { RoleStore } from "../roles/RoleStore.ts";
import type * as ServerSettingsService from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import { inspectGatewayTool } from "./McpGatewayCatalog.ts";
import type * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { gatewayStillAllows, readRoleMcpScope } from "./mcpGatewayPolicy.ts";
import type { McpThreadInvocationScope } from "./McpInvocationContext.ts";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";
import { StdioRoutes } from "./StdioMcp.ts";
import { agentTools } from "./resolveAgentTools.ts";

export const MCP_GATEWAY_PATH_PREFIX = "/mcp/up/";

export interface McpGatewayUpstream {
  readonly name: ResolvedMcpServer["name"];
  readonly transport: McpHttpTransport;
}

interface ThreadBinding {
  /** The provider session credential the routed URLs were issued with. */
  readonly credentialId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly stdio: StdioRoutes;
  /** HTTP servers the gateway may sign in to, as configured, secrets materialized. */
  readonly candidates: ReadonlyMap<string, McpGatewayUpstream>;
  /** The subset the session was pointed at the gateway for. */
  readonly routed: ReadonlySet<string>;
  readonly routeIds: Map<string, string>;
  /** Upstream MCP session ids each routed server issued to this credential. */
  readonly sessions: Map<string, Set<string>>;
  /** Routed servers T3 holds no usable grant for, as the relay last found. */
  readonly signInRequired: Set<string>;
  /** Done once the binding is replaced or revoked; open relays end with it. */
  readonly revoked: Deferred.Deferred<void>;
}

export interface McpGatewayRouteInput {
  readonly enabled: boolean;
  readonly providerInstanceId: ProviderInstanceId;
  readonly threadId: ThreadId;
  readonly credentialId: string;
  /** T3's own MCP endpoint, `…/mcp`, as the session reaches it. */
  readonly endpoint: string;
  readonly authorizationHeader: string;
  readonly tools: McpProviderSessionTools;
}

export interface McpGatewayRoute {
  readonly upstream: McpGatewayUpstream;
  /** With no saved grant a filtered registration can only use its configured HTTP headers. */
  readonly usesOAuth: boolean;
  /** Completes when the route stops being authorized: revoked, replaced, or settings changed. */
  readonly ended: Effect.Effect<void>;
  /** False once `ended` has completed. */
  readonly active: Effect.Effect<boolean>;
  readonly ownsSession: (sessionId: string) => boolean;
  readonly claimSession: (sessionId: string) => void;
  /** Records whether the upstream needs T3 to sign it in again. */
  readonly setSignInRequired: (required: boolean) => void;
  readonly dropSession: (sessionId: string) => void;
}

export class McpGateway extends Context.Service<
  McpGateway,
  {
    /**
     * Records the thread's upstreams and returns its tools with every server T3 holds a sign-in
     * for pointed at the gateway. Off, or for another provider, the tools come back unchanged.
     */
    readonly route: (input: McpGatewayRouteInput) => Effect.Effect<McpProviderSessionTools>;
    /** Only the Claude adapter registers command servers, once it knows the CLI environment. */
    readonly stdio: (
      threadId: ThreadId,
      credentialId: string,
    ) => Effect.Effect<StdioRoutes | undefined>;
    /** A server T3 itself signs in to for this thread's gateway sessions on this provider. */
    readonly signInTarget: (
      threadId: ThreadId,
      providerInstanceId: ProviderInstanceId,
      name: string,
    ) => Effect.Effect<McpGatewayUpstream | undefined>;
    /** The route a session credential holds to a server; undefined refuses the request. */
    readonly upstream: (
      scope: McpThreadInvocationScope,
      name: string,
      design?: boolean,
    ) => Effect.Effect<McpGatewayRoute | undefined>;
    /** Whether the thread's routed server waits on a T3 sign-in. */
    readonly signInRequired: (threadId: ThreadId, name: string) => Effect.Effect<boolean>;
    /** Whether the thread's current route sends this server through the gateway. */
    readonly routes: (threadId: ThreadId, name: string) => Effect.Effect<boolean>;
    readonly designMcpRouteId: (
      threadId: ThreadId,
      credentialId: string,
      name: string,
    ) => string | undefined;
    readonly designMcpReadOnly: (
      session: McpProviderSessionConfig,
      name: string,
      tool: string,
      roles: Option.Option<RoleStore["Service"]>,
    ) => Effect.Effect<
      boolean,
      never,
      | ServerSettingsService.ServerSettingsService
      | ProjectionStore.ProjectionStoreV2
      | McpSessionRegistry.McpSessionRegistry
    >;
    readonly forgetThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly revokeCredential: (credentialId: string) => Effect.Effect<void>;
    /**
     * Ends open HTTP relays and stops commands the thread can no longer use. The gateway is built
     * before the role store, so callers pass it.
     */
    readonly policyChanged: (
      settings: ServerSettings,
      roles: Option.Option<RoleStore["Service"]>,
    ) => Effect.Effect<void, never, ProjectionStore.ProjectionStoreV2>;
    /** Does the same after a role's limits or threads change, only where a thread lost a server. */
    readonly rolesChanged: (
      settings: ServerSettings,
      projectId: ProjectId,
      roles: RoleStore["Service"],
    ) => Effect.Effect<void, never, ProjectionStore.ProjectionStoreV2>;
    /** Ends open relays to one server, such as after T3 signs out of it; others keep running. */
    readonly serverChanged: (name: string) => Effect.Effect<void>;
    /** A completed sign-in can replace an account without changing its configured route. */
    readonly grantChanged: (server: ResolvedMcpServer) => Effect.Effect<void>;
    /** Threads whose current route offers this server, routed through T3 or not yet. */
    readonly threadsOffering: (name: string) => Effect.Effect<ReadonlyArray<ThreadId>>;
  }
>()("t3/mcp/McpGateway") {}

const asUpstream = (server: ResolvedMcpServer): McpGatewayUpstream | undefined =>
  server.transport.type === "http" && parseCredentialDestination(server.transport.url) !== undefined
    ? { name: server.name, transport: server.transport }
    : undefined;

/**
 * With the gateway on, every server the provider keeps for itself still loses a client secret
 * from settings: T3 alone decides where that may be sent, whatever the address or sign-in state.
 */
const withoutConfiguredSecret = (server: ResolvedMcpServer): ResolvedMcpServer => {
  if (server.transport.type !== "http" || server.transport.oauth?.clientSecret === undefined) {
    return server;
  }
  const { clientSecret: _secret, ...publicClient } = server.transport.oauth;
  return { name: server.name, transport: { ...server.transport, oauth: publicClient } };
};

const make = Effect.gen(function* () {
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const bindings = yield* Ref.make(new Map<ThreadId, ThreadBinding>());
  // Grants only live inside this gateway. Never expose a fingerprint of materialized secrets.
  let generation = 0;
  const newRouteId = () => `gateway-${++generation}`;
  const rotateRouteId = (binding: ThreadBinding, name: string) => {
    if (binding.routeIds.has(name)) binding.routeIds.set(name, newRouteId());
  };
  const designMcpRouteId = (threadId: ThreadId, credentialId: string, name: string) => {
    const binding = Ref.getUnsafe(bindings).get(threadId);
    return binding?.credentialId === credentialId && !binding.signInRequired.has(name)
      ? binding.routeIds.get(name)
      : undefined;
  };
  const policyEpoch = yield* Ref.make(yield* Deferred.make<void>());
  const serverEpochs = yield* Ref.make(new Map<string, Deferred.Deferred<void>>());
  const serverEpoch = Effect.fnUntraced(function* (name: string) {
    const known = (yield* Ref.get(serverEpochs)).get(name);
    if (known !== undefined) return known;
    const fresh = yield* Deferred.make<void>();
    return yield* Ref.modify(serverEpochs, (current) => {
      const raced = current.get(name);
      return raced !== undefined ? [raced, current] : [fresh, new Map(current).set(name, fresh)];
    });
  });

  const revoke = (binding: ThreadBinding) => {
    binding.stdio.closeWhere(() => true);
    return Deferred.succeed(binding.revoked, undefined);
  };

  /** Removes bindings matching `drop` and ends their relays. */
  const removeWhere = (drop: (threadId: ThreadId, binding: ThreadBinding) => boolean) =>
    Ref.modify(bindings, (map) => {
      const removed: Array<ThreadBinding> = [];
      const next = new Map(map);
      for (const [threadId, binding] of map) {
        if (!drop(threadId, binding)) continue;
        next.delete(threadId);
        removed.push(binding);
      }
      return [removed, removed.length === 0 ? map : next] as const;
    }).pipe(
      Effect.flatMap((removed) =>
        Effect.forEach(removed, revoke, {
          discard: true,
        }),
      ),
    );

  const route = Effect.fn("McpGateway.route")(function* (input: McpGatewayRouteInput) {
    if (!input.enabled) {
      yield* removeWhere((threadId) => threadId === input.threadId);
      return input.tools;
    }
    const candidates = new Map<string, McpGatewayUpstream>();
    const routed = new Set<string>();
    const servers: Array<ResolvedMcpServer> = [];
    const designServers: Array<ResolvedMcpServer> = [];
    const relay = (name: string, prefix: string): ResolvedMcpServer => ({
      name,
      transport: {
        type: "http",
        url: `${input.endpoint}/up/${prefix}${name}`,
        headers: [{ name: "Authorization", value: input.authorizationHeader, sensitive: true }],
      },
    });
    for (const server of input.tools.servers) {
      const upstream = asUpstream(server);
      if (upstream === undefined) {
        servers.push(withoutConfiguredSecret(server));
        continue;
      }
      candidates.set(server.name, upstream);
      designServers.push(relay(server.name, "!"));
      if (!(yield* oauth.holdsToken(server))) {
        servers.push(withoutConfiguredSecret(server));
        continue;
      }
      routed.add(server.name);
      servers.push(relay(server.name, ""));
    }
    const freshRevoked = yield* Deferred.make<void>();
    const displaced = yield* Ref.modify(bindings, (map) => {
      const previous = map.get(input.threadId);
      const sameSession =
        previous?.credentialId === input.credentialId &&
        previous.providerInstanceId === input.providerInstanceId;
      if (sameSession && sameUpstreams(previous, candidates, routed)) {
        for (const name of routed) {
          if (!previous.routeIds.has(name)) previous.routeIds.set(name, newRouteId());
        }
        return [undefined, map] as const;
      }
      const binding: ThreadBinding = {
        credentialId: input.credentialId,
        providerInstanceId: input.providerInstanceId,
        candidates,
        routed,
        routeIds: new Map(Array.from(routed, (name) => [name, newRouteId()])),
        stdio: sameSession ? previous.stdio : new StdioRoutes(),
        sessions: new Map(),
        signInRequired: new Set(),
        revoked: freshRevoked,
      };
      return [{ previous, sameSession }, new Map(map).set(input.threadId, binding)] as const;
    });
    if (displaced?.previous) {
      // An HTTP sign-in can change mid-query. The CLI still has its original command URLs.
      yield* displaced.sameSession
        ? Deferred.succeed(displaced.previous.revoked, undefined)
        : revoke(displaced.previous);
    }
    return agentTools(
      servers,
      input.tools.disabledSkills,
      input.tools.disabledAgentMcpServers,
      designServers,
    );
  });

  const signInTarget = Effect.fn("McpGateway.signInTarget")(function* (
    threadId: ThreadId,
    providerInstanceId: ProviderInstanceId,
    name: string,
  ) {
    const binding = (yield* Ref.get(bindings)).get(threadId);
    if (binding === undefined || binding.providerInstanceId !== providerInstanceId)
      return undefined;
    return binding.candidates.get(name);
  });

  const upstream = Effect.fn("McpGateway.upstream")(function* (
    scope: McpThreadInvocationScope,
    name: string,
    design = false,
  ) {
    const binding = (yield* Ref.get(bindings)).get(scope.thread.threadId);
    if (binding === undefined) return undefined;
    // A credential the thread has since replaced reaches nothing, even while it still resolves.
    if (binding.credentialId !== scope.thread.providerSessionId) return undefined;
    const usesOAuth = binding.routed.has(name);
    if (!usesOAuth && !design) return undefined;
    const target = binding.candidates.get(name);
    if (target === undefined) return undefined;
    const epoch = yield* Ref.get(policyEpoch);
    const serverEnded = yield* serverEpoch(name);
    const key = design ? `!${name}` : name;
    const sessions = binding.sessions.get(key) ?? new Set<string>();
    binding.sessions.set(key, sessions);
    return {
      upstream: target,
      usesOAuth,
      ended: Effect.raceAll([
        Deferred.await(binding.revoked),
        Deferred.await(epoch),
        Deferred.await(serverEnded),
      ]),
      active: Effect.all([
        Deferred.isDone(binding.revoked),
        Deferred.isDone(epoch),
        Deferred.isDone(serverEnded),
      ]).pipe(Effect.map((done) => !done.some(Boolean))),
      ownsSession: (sessionId: string) => sessions.has(sessionId),
      claimSession: (sessionId: string) => {
        if (!design && !sessions.has(sessionId)) rotateRouteId(binding, name);
        sessions.add(sessionId);
      },
      setSignInRequired: (required: boolean) => {
        if (required) {
          binding.signInRequired.add(name);
          rotateRouteId(binding, name);
        } else binding.signInRequired.delete(name);
      },
      dropSession: (sessionId: string) => {
        if (sessions.delete(sessionId) && !design) rotateRouteId(binding, name);
      },
    } satisfies McpGatewayRoute;
  });

  const policyChanged = Effect.fn("McpGateway.policyChanged")(function* (
    settings: ServerSettings,
    roles: Option.Option<RoleStore["Service"]>,
  ) {
    const fresh = yield* Deferred.make<void>();
    const ended = yield* Ref.getAndSet(policyEpoch, fresh);
    yield* Deferred.succeed(ended, undefined);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    for (const [threadId, { stdio, routeIds, candidates }] of yield* Ref.get(bindings)) {
      if (!stdio.size && !routeIds.size) continue;
      const thread = settings.mcpGatewayEnabled
        ? yield* projections.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => undefined))
        : null;
      const role = yield* readRoleMcpScope(roles, thread ?? null);
      for (const name of routeIds.keys()) {
        if (
          !thread ||
          settings.projectSettingsOverrides[thread.projectId]?.workflow?.allowExternalConnectors ===
            false ||
          !gatewayStillAllows(settings, thread, candidates.get(name)!, role)
        )
          routeIds.delete(name);
      }
      if (thread === undefined) {
        // Stop current work. Each new request checks the projection again.
        for (const route of stdio.values()) yield* route.reset;
        continue;
      }
      stdio.closeWhere((command) => !gatewayStillAllows(settings, thread, command, role));
    }
  });

  const rolesChanged = Effect.fn("McpGateway.rolesChanged")(function* (
    settings: ServerSettings,
    projectId: ProjectId,
    roles: RoleStore["Service"],
  ) {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    for (const [threadId, binding] of yield* Ref.get(bindings)) {
      const thread = yield* projections
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => undefined));
      // Each new request checks the projection again.
      if (thread?.projectId !== projectId) continue;
      const role = yield* readRoleMcpScope(Option.some(roles), thread);
      const lost = (server: Parameters<typeof gatewayStillAllows>[2]) =>
        !gatewayStillAllows(settings, thread, server, role);
      binding.stdio.closeWhere(lost);
      const dropped = [...binding.candidates.values()].filter(lost);
      if (dropped.length === 0) continue;
      for (const { name } of dropped) binding.routeIds.delete(name);
      // The binding stays, so servers the thread keeps accept its next request.
      const revoked = yield* Deferred.make<void>();
      yield* Ref.update(bindings, (map) =>
        map.get(threadId) === binding ? new Map(map).set(threadId, { ...binding, revoked }) : map,
      );
      yield* Deferred.succeed(binding.revoked, undefined);
    }
  });

  return McpGateway.of({
    route,
    stdio: Effect.fn("McpGateway.stdio")(function* (threadId, credentialId) {
      const binding = (yield* Ref.get(bindings)).get(threadId);
      return binding?.credentialId === credentialId ? binding.stdio : undefined;
    }),
    signInTarget,
    upstream,
    designMcpRouteId,
    designMcpReadOnly: Effect.fn("McpGateway.designMcpReadOnly")(
      function* (
        session: McpProviderSessionConfig,
        name: string,
        tool: string,
        roles: Option.Option<RoleStore["Service"]>,
      ) {
        const { threadId, providerSessionId } = session;
        const id = designMcpRouteId(threadId, providerSessionId, name);
        if (!id) return false;
        const binding = (yield* Ref.get(bindings)).get(threadId);
        if (!binding || binding.providerInstanceId !== session.providerInstanceId) return false;
        const sessions = binding.sessions.get(name);
        if (sessions && sessions.size > 1) return false;
        const sessionId = sessions?.values().next().value;
        return yield* inspectGatewayTool(
          session,
          name,
          tool,
          oauth,
          upstream,
          roles,
          sessionId,
          () => {
            const current = binding.sessions.get(name);
            return (
              designMcpRouteId(threadId, providerSessionId, name) === id &&
              (sessionId === undefined
                ? !current?.size
                : current?.size === 1 && current.has(sessionId))
            );
          },
        );
      },
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => false),
    ),
    signInRequired: Effect.fn("McpGateway.signInRequired")(function* (
      threadId: ThreadId,
      name: string,
    ) {
      const binding = (yield* Ref.get(bindings)).get(threadId);
      return binding?.routed.has(name) === true && binding.signInRequired.has(name);
    }),
    routes: Effect.fn("McpGateway.routes")(function* (threadId: ThreadId, name: string) {
      return (yield* Ref.get(bindings)).get(threadId)?.routed.has(name) === true;
    }),
    forgetThread: Effect.fn("McpGateway.forgetThread")(function* (threadId: ThreadId) {
      yield* removeWhere((candidate) => candidate === threadId);
    }),
    revokeCredential: Effect.fn("McpGateway.revokeCredential")(function* (credentialId: string) {
      yield* removeWhere((_, binding) => binding.credentialId === credentialId);
    }),
    policyChanged,
    rolesChanged,
    grantChanged: Effect.fn("McpGateway.grantChanged")(function* (server: ResolvedMcpServer) {
      if (server.transport.type !== "http") return;
      for (const binding of (yield* Ref.get(bindings)).values()) {
        if (binding.candidates.get(server.name)?.transport.url === server.transport.url)
          rotateRouteId(binding, server.name);
      }
    }),
    serverChanged: Effect.fn("McpGateway.serverChanged")(function* (name: string) {
      for (const binding of (yield* Ref.get(bindings)).values()) {
        rotateRouteId(binding, name);
      }
      const ended = yield* Ref.modify(serverEpochs, (current) => {
        const next = new Map(current);
        next.delete(name);
        return [current.get(name), next] as const;
      });
      if (ended !== undefined) yield* Deferred.succeed(ended, undefined);
    }),
    threadsOffering: Effect.fn("McpGateway.threadsOffering")(function* (name: string) {
      return [...(yield* Ref.get(bindings))]
        .filter(([, binding]) => binding.candidates.has(name))
        .map(([threadId]) => threadId);
    }),
  });
});

function sameUpstreams(
  binding: ThreadBinding,
  candidates: ReadonlyMap<string, McpGatewayUpstream>,
  routed: ReadonlySet<string>,
) {
  if (binding.routed.size !== routed.size || binding.candidates.size !== candidates.size) {
    return false;
  }
  for (const name of routed) if (!binding.routed.has(name)) return false;
  for (const [name, upstream] of candidates) {
    const known = binding.candidates.get(name);
    if (known === undefined || JSON.stringify(known) !== JSON.stringify(upstream)) return false;
  }
  return true;
}

export const layer = Layer.effect(McpGateway, make);
