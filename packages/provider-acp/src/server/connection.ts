import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as EffectAcpErrors from "effect-acp/errors";

import * as AcpSessionRuntime from "./AcpSessionRuntime.ts";

interface AcpSignInPage {
  readonly id: string;
  readonly url: string;
  readonly message: string;
}

export interface AcpConnectionOptions {
  readonly spawn: AcpSessionRuntime.AcpSpawnInput;
  readonly cwd: string;
  readonly clientName?: string;
  /**
   * Shows the page the agent signs in on. True accepts it, which does not mean the sign-in is done.
   * Without this, the agent is told that the client cannot open pages.
   */
  readonly onSignInPage?: (page: AcpSignInPage) => Effect.Effect<boolean>;
  /** The agent is done with a page. */
  readonly onSignInPageDone?: (pageId: string) => Effect.Effect<void>;
  readonly onAuthStatus?: (status: EffectAcpSchema.AuthStatusResponse) => Effect.Effect<void>;
}

interface AcpConnection extends Pick<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  "authStatus" | "logout" | "request"
> {
  readonly initializeResult: EffectAcpSchema.InitializeResponse;
  /** Interrupting it tells an ACP v2 agent to stop the sign-in and waits for that briefly. */
  readonly login: (methodId: string) => Effect.Effect<void, EffectAcpErrors.AcpError>;
}

const isWebPage = (url: string) =>
  URL.canParse(url) && ["https:", "http:"].includes(new URL(url).protocol);

/**
 * Starts an agent for account status, sign-in and sign-out. It never opens a session, so the agent
 * saves no conversation, starts no MCP server and bills nothing. The process ends with the scope.
 */
export const openAcpConnection = Effect.fn("AcpConnection.open")(function* (
  options: AcpConnectionOptions,
): Effect.fn.Return<
  AcpConnection,
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> {
  const { onSignInPage, onSignInPageDone, onAuthStatus } = options;
  const runtime = yield* AcpSessionRuntime.make({
    spawn: options.spawn,
    cwd: options.cwd,
    authenticateOnAuthRequired: false,
    clientCapabilities: onSignInPage === undefined ? {} : { elicitation: { url: {} } },
    clientInfo: { name: options.clientName ?? "t3-code-provider-auth", version: "0.0.0" },
  });
  if (onSignInPage !== undefined) {
    yield* runtime.handleElicitation((request) =>
      request.mode === "url" &&
      typeof request.url === "string" &&
      typeof request.elicitationId === "string" &&
      isWebPage(request.url)
        ? onSignInPage({
            id: request.elicitationId,
            url: request.url,
            message: request.message,
          }).pipe(Effect.map((accepted) => ({ action: accepted ? "accept" : "decline" }) as const))
        : Effect.succeed({ action: "decline" } as const),
    );
  }
  if (onSignInPageDone !== undefined) {
    yield* runtime.handleElicitationComplete(({ elicitationId }) =>
      onSignInPageDone(elicitationId),
    );
  }
  if (onAuthStatus !== undefined) yield* runtime.handleAuthStatusUpdate(onAuthStatus);
  return {
    initializeResult: yield* runtime.initialize(),
    authStatus: runtime.authStatus,
    logout: runtime.logout,
    request: runtime.request,
    login: runtime.authenticate,
  };
});
