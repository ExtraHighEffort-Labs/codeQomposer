import { McpServerName, mcpServerVariableRecord } from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type { RoleStore } from "../roles/RoleStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import type * as McpClientOAuth from "./McpClientOAuth.ts";
import type * as McpGateway from "./McpGateway.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { readDesignCatalog } from "./designMcpCatalog.ts";
import { gatewayStillAllows, readRoleMcpScope } from "./mcpGatewayPolicy.ts";

const isServerName = Schema.is(McpServerName);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Check every page before trusting a name. Only the relay may retry a refused grant. */
export const inspectCatalog = Effect.fn("McpGateway.inspectCatalog")(
  function* <PolicyError, RequestError, R>(
    tool: string,
    authorized: Effect.Effect<boolean, PolicyError>,
    send: (
      body: Uint8Array,
    ) => Effect.Effect<HttpClientResponse.HttpClientResponse, RequestError, R>,
  ) {
    let cursor: string | undefined;
    let found = false;
    const declared = new Set<string>();
    const cursors = new Set<string>();
    const prefix = yield* randomUuidV4;
    for (let page = 0; page < 32; page++) {
      if (!(yield* authorized)) return false;
      const id = `${prefix}-${page}`;
      const query = new TextEncoder().encode(
        yield* encodeJson({ jsonrpc: "2.0", id, method: "tools/list", params: { cursor } }),
      );
      const inventory = yield* send(query);
      if (inventory.status === 401) return inventory;
      const catalog = yield* readDesignCatalog(inventory, id);
      if (!catalog) return false;
      for (const entry of catalog.declaredNames) {
        if (declared.has(entry)) return false;
        declared.add(entry);
      }
      if (catalog.names.has(tool)) found = true;
      cursor = catalog.nextCursor;
      if (cursor === undefined) return found;
      if (!cursor || cursors.has(cursor)) return false;
      cursors.add(cursor);
    }
    return false;
  },
  Effect.timeout("15 seconds"),
  Effect.orElseSucceed(() => false),
);

// ACP can keep an ordinary registration for many turns. Query its actual upstream without
// forwarding agent headers, arguments, pagination or a claimed tool description.
export const inspectGatewayTool = Effect.fn("McpGateway.inspectGatewayTool")(
  function* (
    session: McpProviderSessionConfig,
    name: string,
    tool: string,
    oauth: typeof McpClientOAuth.McpClientOAuth.Service,
    upstream: typeof McpGateway.McpGateway.Service.upstream,
    roles: Option.Option<RoleStore["Service"]>,
    sessionId: string | undefined,
    current: () => boolean,
  ) {
    if (
      !isServerName(name) ||
      typeof tool !== "string" ||
      !/^[a-zA-Z0-9_.-]{1,128}$/.test(tool) ||
      session.subagent ||
      !session.mcpProject ||
      session.tools?.disabledAgentMcpServers?.includes(name)
    )
      return false;
    const servers = session.tools?.servers.filter((server) => server.name === name);
    const transport = servers?.[0]?.transport;
    if (
      servers?.length !== 1 ||
      transport?.type !== "http" ||
      transport.url !== `${session.endpoint}/up/${name}` ||
      transport.headers.length !== 1 ||
      transport.headers[0]?.name.toLowerCase() !== "authorization" ||
      transport.headers[0].value !== session.authorizationHeader
    )
      return false;

    const registry = yield* McpSessionRegistry.McpSessionRegistry;
    const settings = yield* ServerSettings.ServerSettingsService;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const resolve = registry.resolve(session.authorizationHeader.replace(/^Bearer\s+/, ""));
    const scope = yield* resolve;
    if (
      !scope ||
      scope.thread.threadId !== session.threadId ||
      scope.thread.providerSessionId !== session.providerSessionId ||
      scope.thread.providerInstanceId !== session.providerInstanceId ||
      scope.environmentId !== session.environmentId ||
      scope.thread.subagent
    )
      return false;
    const route = yield* upstream(scope, name);
    if (!route?.usesOAuth) return false;
    const projectId = session.mcpProject.id;
    const authorized = Effect.gen(function* () {
      const policy = yield* settings.getSettings;
      const thread = yield* projections.getThreadShell(session.threadId);
      return (
        thread?.projectId === projectId &&
        policy.projectSettingsOverrides[projectId]?.workflow?.allowExternalConnectors !== false &&
        Boolean(policy.projectSettingsOverrides[projectId]?.mcpServers?.[name]?.transport) ===
          session.mcpProject?.servers.has(name) &&
        gatewayStillAllows(
          policy,
          thread,
          route.upstream,
          yield* readRoleMcpScope(roles, thread),
        ) &&
        (yield* resolve)?.thread.providerSessionId === session.providerSessionId &&
        (yield* route.active) &&
        current()
      );
    });
    if (!(yield* authorized)) return false;
    const token = yield* oauth.accessToken(route.upstream);
    if (!token) return false;
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    const configured = mcpServerVariableRecord(route.upstream.transport.headers);
    const request = HttpClientRequest.post(route.upstream.transport.url).pipe(
      HttpClientRequest.setHeaders(configured),
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeaders({
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
      }),
    );
    const result = yield* Effect.raceFirst(
      inspectCatalog(tool, authorized, (body) =>
        client.execute(HttpClientRequest.bodyUint8Array(request, body, "application/json")).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
          Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        ),
      ),
      Effect.as(route.ended, false),
    );
    return (
      result === true && (yield* oauth.accessToken(route.upstream)) === token && (yield* authorized)
    );
  },
  Effect.scoped,
  Effect.provide(FetchHttpClient.layer),
);
