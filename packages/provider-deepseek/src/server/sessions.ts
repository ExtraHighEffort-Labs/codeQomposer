import { AcpRegistryOperationError, type AcpRegistryListSessionsResult } from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { isAcpRequestError } from "./billing.ts";
import { type DeepSeekInstance, openHarnessConnection } from "./connection.ts";
import { DEEPSEEK_HARNESS_NAME } from "./constants.ts";

const REQUEST_TIMEOUT = "1 minute";

const SessionList = Schema.Struct({
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      cwd: Schema.String,
      title: Schema.optional(Schema.NullOr(Schema.String)),
      updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
      additionalDirectories: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
    }),
  ),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeSessionList = Schema.decodeUnknownEffect(SessionList);

type Management = NonNullable<ProviderInstance["acpSessionManagement"]>;
type Reason = AcpRegistryOperationError["reason"];

/** Lists and deletes the conversations saved in this instance's Harness home. */
export const makeSessionManagement = Effect.fn("DeepSeekHarness.makeSessionManagement")(function* (
  instance: DeepSeekInstance,
  /** Signs out through the sign-in flow, which also refreshes the provider. */
  logout: Effect.Effect<unknown, { readonly message: string }>,
): Effect.fn.Return<
  Management,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const services = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >();
  const failed = (reason: Reason, message: string) => (cause: { readonly _tag: string }) =>
    new AcpRegistryOperationError({
      reason,
      message:
        cause._tag === "ProviderInstallationError" && "detail" in cause
          ? String(cause.detail)
          : isAcpRequestError(cause) && cause.code === -32002
            ? "This conversation no longer exists. Refresh the list."
            : message,
      cause,
    });
  const unsupported = Effect.fail(
    new AcpRegistryOperationError({
      reason: "providers_unsupported",
      message: `${DEEPSEEK_HARNESS_NAME} uses DeepSeek only, so there are no providers to change.`,
    }),
  );

  return {
    listSessions: Effect.fn("DeepSeekHarness.listSessions")(
      function* ({ cwd, cursor }) {
        const connection = yield* openHarnessConnection(instance, {});
        const agent = connection.initializeResult.agentCapabilities;
        const listed = yield* connection
          .request("session/list", { cwd, ...(cursor === undefined ? {} : { cursor }) })
          .pipe(Effect.flatMap(decodeSessionList));
        return {
          sessions: listed.sessions.map((session) => ({
            sessionId: session.sessionId,
            cwd: session.cwd,
            additionalDirectories: (session.additionalDirectories ?? []).slice(0, 32),
            title: session.title?.trim().slice(0, 1_024) || null,
            updatedAt: session.updatedAt?.trim() || null,
            importedThreadId: null,
          })),
          nextCursor: listed.nextCursor ?? null,
          canLoad: agent?.loadSession === true,
          canResume: agent?.sessionCapabilities?.resume != null,
          canDelete: agent?.sessionCapabilities?.delete != null,
        } satisfies AcpRegistryListSessionsResult;
      },
      Effect.scoped,
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError(failed("probe_failed", "Could not list the saved conversations. Try again.")),
      Effect.provide(services),
    ),
    deleteSession: Effect.fn("DeepSeekHarness.deleteSession")(
      function* ({ sessionId }) {
        const connection = yield* openHarnessConnection(instance, {});
        yield* connection.request("session/delete", { sessionId });
      },
      Effect.scoped,
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError(
        failed(
          "session_delete_failed",
          "Could not delete this conversation. Close it in other Harness apps, then try again.",
        ),
      ),
      Effect.provide(services),
    ),
    logout: () =>
      logout.pipe(
        Effect.asVoid,
        Effect.mapError(
          (cause) =>
            new AcpRegistryOperationError({
              reason: "logout_failed",
              message: cause.message,
              cause,
            }),
        ),
      ),
    listProviders: () => unsupported,
    setProvider: () => unsupported,
    disableProvider: () => unsupported,
  };
});
