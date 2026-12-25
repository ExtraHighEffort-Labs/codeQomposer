import {
  ACP_REGISTRY_LEGACY_SESSION_CURSOR_MAX_LENGTH,
  AcpRegistryOperationError,
  type AcpRegistryListSessionsResult,
} from "@t3tools/contracts";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as EffectAcpErrors from "effect-acp/errors";

import { zcodeRequiresSignIn } from "./failure.ts";
import { zcodeEnvironment, zcodeSpawn } from "./launch.ts";

interface ManagementInput {
  readonly executable: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string;
}

/**
 * Listing and deleting start ZCode itself for a few seconds, about 0.4 GB of memory. It sends no
 * prompt and uses nothing of the plan, but it is only for someone who asked to see the list.
 */
const SESSIONS_TIMEOUT = "90 seconds";
const MAX_SESSIONS = 256;

/** ZCode names a chat after its first words, and codeQomposer's own instructions come first. */
const titleOf = (title: string | null | undefined) =>
  title == null || title.startsWith("<t3_code_") ? null : title.trim().slice(0, 1_024) || null;

const AliasRecord = Schema.Struct({
  zcodeSid: Schema.String,
  createdAt: Schema.optionalKey(Schema.Number),
});
const decodeAlias = Schema.decodeUnknownOption(AliasRecord);
const decodeAliases = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

/**
 * ZCode lists a chat by its own id, but `session/new` gave codeQomposer another one, and only the
 * adapter's file ties the two together. Null when it cannot be read: a chat of codeQomposer's own
 * then looks like someone else's, so nothing may be imported or deleted.
 */
const readAliases = Effect.fn("ZCode.readAliases")(function* (input: ManagementInput) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = input.environment["USERPROFILE"] || (yield* HostProcess.HomeDirectory);
  // The adapter's Development channel keeps its chats apart from every other copy.
  const channel = path.dirname(input.executable);
  const isDevelopment =
    path.basename(channel) === "development" && path.basename(path.dirname(channel)) === "installs";
  const file = path.join(
    home,
    ".zcode-acp",
    isDevelopment ? "individual-development" : "individual",
    ".zcode",
    "v2",
    "acp-lazy-sessions.json",
  );
  return yield* fs.readFileString(file).pipe(
    Effect.flatMap(decodeAliases),
    Effect.map((table) => {
      const aliases = new Map<string, { readonly id: string; readonly createdAt: number }>();
      for (const [id, value] of Object.entries(table)) {
        const record = Option.getOrUndefined(decodeAlias(value));
        if (record === undefined) continue;
        const { zcodeSid, createdAt = 0 } = record;
        const known = aliases.get(zcodeSid);
        // `session/new` makes the first one. Later ones come from other clients that joined.
        if (known === undefined || createdAt < known.createdAt) {
          aliases.set(zcodeSid, { id, createdAt });
        }
      }
      return aliases;
    }),
    Effect.orElseSucceed(() => null),
  );
});

const openRuntime = (input: ManagementInput) =>
  AcpSessionRuntime.make({
    spawn: zcodeSpawn({ ...input, environment: zcodeEnvironment(input.environment) }),
    cwd: input.cwd,
    clientCapabilities: {},
    clientInfo: { name: "t3-code-provider-sessions", version: "0.0.0" },
    authenticateOnAuthRequired: false,
  });

const sessionsFailure =
  (reason: AcpRegistryOperationError["reason"], message: string) =>
  (cause: EffectAcpErrors.AcpError) =>
    zcodeRequiresSignIn(cause)
      ? new AcpRegistryOperationError({
          reason: "authentication_failed",
          message:
            "ZCode is not signed in. Sign in to Z.ai in ZCode Desktop and choose Individual Coding Plan.",
          cause,
        })
      : new AcpRegistryOperationError({ reason, message, cause });

const bounded = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  reason: AcpRegistryOperationError["reason"],
) =>
  effect.pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: SESSIONS_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new AcpRegistryOperationError({
            reason,
            message: "ZCode took too long to start. Wait a minute, then try again.",
          }),
        ),
    }),
  );

export const listZCodeSessions = Effect.fn("ZCode.listSessions")(function* (
  input: ManagementInput & { readonly cursor?: string },
) {
  return yield* bounded(
    Effect.gen(function* () {
      const runtime = yield* openRuntime(input);
      const { agentCapabilities } = yield* runtime.initialize();
      const listed = yield* runtime.listSessions(input.cursor);
      const cursor = listed.nextCursor ?? null;
      const aliases = yield* readAliases(input);
      const canManage = aliases !== null;
      return {
        sessions: listed.sessions.slice(0, MAX_SESSIONS).flatMap((session) =>
          session.sessionId.trim() === "" || session.cwd.trim() === ""
            ? []
            : [
                {
                  sessionId: aliases?.get(session.sessionId)?.id ?? session.sessionId,
                  cwd: session.cwd,
                  additionalDirectories: (session.additionalDirectories ?? []).slice(0, 32),
                  title: titleOf(session.title),
                  updatedAt: session.updatedAt?.trim().slice(0, 128) || null,
                  importedThreadId: null,
                },
              ],
        ),
        nextCursor:
          cursor !== null && cursor.length <= ACP_REGISTRY_LEGACY_SESSION_CURSOR_MAX_LENGTH
            ? cursor
            : null,
        canLoad: canManage && agentCapabilities?.loadSession === true,
        canResume: canManage && agentCapabilities?.sessionCapabilities?.resume != null,
        canDelete: canManage && agentCapabilities?.sessionCapabilities?.delete != null,
      } satisfies AcpRegistryListSessionsResult;
    }).pipe(
      Effect.mapError(
        sessionsFailure("probe_failed", "ZCode could not list its conversations. Try again."),
      ),
    ),
    "probe_failed",
  );
});

/** Hides the conversation from the adapter. ZCode keeps its own history file. */
export const deleteZCodeSession = Effect.fn("ZCode.deleteSession")(function* (
  input: ManagementInput & { readonly sessionId: string },
) {
  const aliases = yield* readAliases(input);
  if (aliases === null || aliases.has(input.sessionId)) {
    return yield* new AcpRegistryOperationError({
      reason: "session_delete_failed",
      message:
        aliases === null
          ? "ZCode's list of conversations could not be read, so nothing was deleted. Try again."
          : "This conversation is listed under another name now. Reload the list, then try again.",
    });
  }
  yield* bounded(
    openRuntime(input).pipe(
      Effect.flatMap((runtime) =>
        runtime.initialize().pipe(Effect.andThen(runtime.deleteSession(input.sessionId))),
      ),
      Effect.mapError(
        sessionsFailure(
          "session_delete_failed",
          "ZCode could not delete the conversation. Close it everywhere else, then try again.",
        ),
      ),
    ),
    "session_delete_failed",
  );
});
