import {
  type ProviderApprovalOption,
  type ProviderInstanceId,
  ProviderSetupError,
  type RuntimeMode,
} from "@t3tools/contracts";
import {
  type AcpAdapterFlavor,
  type AcpApprovalPresentation,
  type AcpAdapterRuntimeInput,
  acpSteerRefused,
} from "@t3tools/provider-acp/server/adapter";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  type AcpPermissionDisposition,
  acpPermissionDisposition,
  type AcpRuntimePolicy,
} from "@t3tools/provider-acp/server/clientPolicy";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import { isZCodeLocalCommand } from "./commands.ts";
import { ZCODE_MODE_CONFIG_ID, ZCODE_PERMISSIONS_CONFIG_ID } from "./constants.ts";
import { zcodePromptFailure, zcodeRequiresSignIn } from "./failure.ts";
import { zcodeEnvironment, zcodeSpawn } from "./launch.ts";

const AUTH_REQUIRED = -32000;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const DEFAULT_MODE = "default";
const PLAN_MODE = "plan";
const DECIDES_ACCESS = new Set([ZCODE_MODE_CONFIG_ID, ZCODE_PERMISSIONS_CONFIG_ID]);

/**
 * The level ZCode itself enforces. `build` asks before edits and commands, `edit` only before
 * commands, `guarded` only before what ZCode calls dangerous. `yolo` asks once per message, which
 * the user's choice of Full access already answers.
 */
const PERMISSION_FOR_MODE: Readonly<Record<RuntimeMode, string>> = {
  "approval-required": "build",
  "auto-accept-edits": "edit",
  auto: "guarded",
  "full-access": "yolo",
};

const isExplicit = (policy: AcpRuntimePolicy) =>
  policy.approvalPolicy !== undefined || policy.sandboxPolicy !== undefined;

export const zcodeSessionConfigForPolicy = (
  policy: AcpRuntimePolicy & Pick<ProviderAdapterRuntimePolicy, "interactionMode">,
) => [
  {
    id: ZCODE_PERMISSIONS_CONFIG_ID,
    // An explicit approval or sandbox policy must never start a level that acts without asking.
    value: PERMISSION_FOR_MODE[isExplicit(policy) ? "approval-required" : policy.runtimeMode],
  },
  // ZCode saves Plan with the conversation, so a chat can reopen in it. The shared adapter turns it
  // on for a plan turn.
  ...(policy.interactionMode === "plan" ? [] : [{ id: ZCODE_MODE_CONFIG_ID, value: DEFAULT_MODE }]),
];

const offersOnce = (request: EffectAcpSchema.RequestPermissionRequest) =>
  request.options.some((option) => option.kind === "allow_once");

/**
 * What `guarded` asks about is what ZCode would not run by itself, so Auto leaves that to the user.
 * A policy never picks one of ZCode's lasting approvals, which it saves for the whole project.
 */
export function zcodePermissionDisposition(
  policy: AcpRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  if (policy.runtimeMode === "auto" && !isExplicit(policy)) return "ask";
  const disposition = acpPermissionDisposition(policy, request);
  return disposition === "allow" && !offersOnce(request) ? "ask" : disposition;
}

/** ZCode has the message. What it estimates about the plan comes before that. */
export const isZCodeTurnStart = (update: EffectAcpSchema.SessionUpdate) => {
  switch (update.sessionUpdate) {
    case "user_message":
    case "agent_message_chunk":
    case "tool_call":
    case "tool_call_update":
      return true;
    default:
      return false;
  }
};

/** ZCode's own wording for a lasting approval says how far it reaches. */
export function zcodeApprovalOptions(
  request: EffectAcpSchema.RequestPermissionRequest,
): ReadonlyArray<ProviderApprovalOption> {
  const lasting = request.options.find((option) => option.kind === "allow_always");
  return [
    ...(offersOnce(request) ? [{ decision: "accept", label: "Allow once" } as const] : []),
    ...(lasting === undefined
      ? []
      : [{ decision: "acceptForSession", label: lasting.name.trim() || "Always allow" } as const]),
    { decision: "decline", label: "Deny" },
    { decision: "cancel", label: "Cancel" },
  ];
}

/** ZCode names the tool it asks about but not its kind, which would make every question a command. */
export function zcodeApprovalPresentation(
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpApprovalPresentation | undefined {
  const { kind, name } = request.toolCall;
  if (kind != null && kind !== "other") return undefined;
  switch (name) {
    case "Write":
    case "Edit":
    case "NotebookEdit":
      return { requestKind: "file-change" };
    case "Read":
    case "Glob":
    case "Grep":
      return { requestKind: "file-read" };
    default:
      return undefined;
  }
}

const decodeDelivery = Schema.decodeUnknownOption(
  Schema.Struct({
    _meta: Schema.Struct({
      zcode: Schema.Struct({
        delivery: Schema.Literals(["started", "queued", "guided"]),
        queueItemId: Schema.optionalKey(Schema.String),
      }),
    }),
  }),
);
const decodePromptSession = Schema.decodeUnknownOption(Schema.Struct({ sessionId: Schema.String }));
const decodeQueue = Schema.decodeUnknownOption(
  Schema.Struct({
    view: Schema.Struct({
      queue: Schema.Struct({
        items: Schema.Array(
          Schema.Struct({
            queueItemId: Schema.String,
            delivery: Schema.Struct({ admitted: Schema.String }),
          }),
        ),
      }),
    }),
  }),
);
type Requests = Pick<AcpSessionRuntime.AcpSessionRuntime["Service"], "request">;
/** What waits in ZCode's own queue, or null when it does not say. */
const readQueue = (runtime: Requests, sessionId: string) =>
  runtime.request("_zcode/queue/get", { sessionId }).pipe(
    Effect.map((reply) =>
      Option.match(decodeQueue(reply), {
        onNone: () => null,
        onSome: ({ view }) => view.queue.items,
      }),
    ),
    Effect.orElseSucceed(() => null),
  );
const deleteQueued = (runtime: Requests, sessionId: string, queueItemId: string) =>
  runtime.request("_zcode/queue/delete", { sessionId, queueItemId });

/**
 * Messages into a running reply. On ACP v2 the adapter takes them as another `session/prompt` with a
 * delivery hint, and later repeats the text when the model reads it. It names no id there, so the
 * text is what ties the two together.
 */
export function makeZCodeSteering() {
  const unread = new Map<
    string,
    ReadonlyArray<{ readonly steerId: string; readonly text: string }>
  >();
  let sequence = 0;
  const steering: NonNullable<AcpAdapterFlavor["steering"]> = {
    supported: ({ protocolVersion }) => protocolVersion === 2,
    send: Effect.fn("ZCode.steer")(function* (runtime, sessionId, text) {
      // Kept before sending: the model can read it before this request is answered.
      const entry = { steerId: `zcode-steer-${sessionId}-${++sequence}`, text: text.trim() };
      const waiting = unread.get(sessionId) ?? [];
      unread.set(sessionId, [...waiting, entry]);
      const forget = Effect.sync(() => {
        unread.set(
          sessionId,
          (unread.get(sessionId) ?? []).filter((candidate) => candidate !== entry),
        );
      });
      const reply = yield* runtime
        .request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text }],
          _meta: { zcode: { requestedDelivery: "guide" } },
        })
        .pipe(Effect.tapError(() => forget));
      // Without a word on the delivery, the turn was stopped meanwhile and the text may be unread.
      const { delivery, queueItemId } = Option.match(decodeDelivery(reply), {
        onNone: () => ({ delivery: "guided" as const, queueItemId: undefined }),
        onSome: ({ _meta }) => ({
          delivery: _meta.zcode.delivery,
          queueItemId: _meta.zcode.queueItemId,
        }),
      });
      // A new turn, or one of its own commands, which it answers on the spot and never repeats.
      if (delivery === "started" || isZCodeLocalCommand(text)) {
        yield* forget;
        return undefined;
      }
      if (delivery === "guided" || queueItemId === undefined) return entry.steerId;
      // Also what a message for the running reply is called until the model reads it. Only the queue
      // says whether it is one, or would run as a turn of its own after this one.
      const queue = yield* readQueue(runtime, sessionId);
      const item = queue?.find((candidate) => candidate.queueItemId === queueItemId);
      if (item === undefined || item.delivery.admitted === "guide") return entry.steerId;
      yield* forget;
      // codeQomposer sends it again itself, so it must leave ZCode's queue or it would use the plan
      // twice.
      return yield* deleteQueued(runtime, sessionId, queueItemId).pipe(
        Effect.as(acpSteerRefused),
        // Already taken from the queue, so ZCode is working on it.
        Effect.orElseSucceed(() => undefined),
      );
    }),
    injectedSteerId: ({ sessionId, update }) => {
      if (
        update.sessionUpdate !== "user_message_chunk" ||
        update.content.type !== "text" ||
        update.messageId?.startsWith("steer_") !== true
      ) {
        return undefined;
      }
      const text = update.content.text.trim();
      const waiting = unread.get(sessionId) ?? [];
      // An older one with the same words can be left from a turn that was stopped.
      const read = waiting.findLast((entry) => entry.text === text);
      if (read === undefined) return undefined;
      unread.set(
        sessionId,
        waiting.filter((entry) => entry !== read),
      );
      return read.steerId;
    },
  };
  return steering;
}

const EMPTY_UPDATE = { sessionUpdate: "session_info_update" } as const;

/** Updates of ZCode's own that codeQomposer has nothing to show for. */
export const ignoreZCodeUpdate = ({ update }: EffectAcpSchema.SessionNotification) =>
  update.sessionUpdate === "_t3_unknown" &&
  (update.originalSessionUpdate.startsWith("_zcode_") ||
    update.originalSessionUpdate === "cursor_update" ||
    update.originalSessionUpdate === "replay_complete");

/** Puts what ZCode says in its own way into the shape every other agent uses. */
export function normalizeZCodeUpdate(
  notification: EffectAcpSchema.SessionNotification,
): EffectAcpSchema.SessionNotification {
  const { update } = notification;
  const as = (next: EffectAcpSchema.SessionUpdate) => ({ ...notification, update: next });
  switch (update.sessionUpdate) {
    // The adapter counts cached tokens apart from the input; codeQomposer counts them as part of it.
    case "state_update": {
      // The question itself follows at once, and full access is answered without one.
      if (update.state === "requires_action") return as(EMPTY_UPDATE);
      if (update.state !== "idle" || update.usage == null) return notification;
      const { usage } = update;
      return as({
        ...update,
        usage: {
          ...usage,
          inputTokens:
            usage.inputTokens + (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0),
        },
      });
    }
    // Reasoning is folded away, and a budget that runs out must not be. A rough estimate may.
    case "agent_thought_chunk":
      return update.messageId?.startsWith("budget_") === true &&
        update.content.type === "text" &&
        !update.content.text.startsWith("Estimate")
        ? as({ sessionUpdate: "notice", severity: "warning", title: update.content.text.trim() })
        : notification;
    // On ACP v2 the proposed plan arrives only as a message, right before ZCode asks about it.
    case "agent_message_chunk":
      return update.messageId?.startsWith("plan_") === true && update.content.type === "text"
        ? as({
            sessionUpdate: "plan_update",
            plan: { type: "markdown", planId: "plan-mode", content: update.content.text },
          })
        : notification;
    default:
      return notification;
  }
}

type Runtime = AcpSessionRuntime.AcpSessionRuntime["Service"];

interface PreparedRuntime {
  readonly runtime: Runtime;
  /** Has to succeed before a message goes out. It ends early once the message is stopped. */
  readonly beforePrompt: (
    isStopped: () => boolean,
  ) => Effect.Effect<void, EffectAcpErrors.AcpError>;
}

/** The calls that open a conversation, with something to do before each. */
const beforeOpening = (runtime: Runtime, prepare: () => void) => {
  const after = <A, E>(open: Effect.Effect<A, E>) => Effect.andThen(Effect.sync(prepare), open);
  return {
    start: () => after(runtime.start()),
    newSession: (...input) => after(runtime.newSession(...input)),
    loadSession: (...input) => after(runtime.loadSession(...input)),
    resumeSession: (...input) => after(runtime.resumeSession(...input)),
  } satisfies Partial<Runtime>;
};

/**
 * Stop leaves a message the model had not read yet in ZCode's queue. ZCode then refuses every new
 * prompt until someone decides about it, or would run it later. codeQomposer has told the user that
 * it was not read, so it goes.
 */
function withoutLeftovers(runtime: Runtime): PreparedRuntime {
  const steered = new Set<string>();
  const clear = Effect.suspend(() =>
    Effect.forEach(steered, (sessionId) =>
      readQueue(runtime, sessionId).pipe(
        Effect.flatMap((items) =>
          Effect.forEach(items ?? [], ({ queueItemId }) =>
            deleteQueued(runtime, sessionId, queueItemId).pipe(Effect.ignore),
          ),
        ),
      ),
    ),
  );
  return {
    beforePrompt: () =>
      Effect.andThen(
        clear,
        Effect.sync(() => steered.clear()),
      ),
    runtime: {
      ...runtime,
      request: (method, payload, options) => {
        const steer = method === "session/prompt" ? decodePromptSession(payload) : Option.none();
        if (Option.isSome(steer)) steered.add(steer.value.sessionId);
        return runtime.request(method, payload, options);
      },
      prompt: (payload, options) =>
        runtime.prompt(
          // For one left from before a restart. It has no effect while the queue is empty.
          {
            ...payload,
            _meta: { ...payload._meta, zcode: { heldQueueDisposition: "clearQueueAndSend" } },
          },
          options,
        ),
    },
  };
}

/**
 * A reply that fails ends with an idle whose error has no code, which the protocol requires, so the
 * error is dropped on the way here. The adapter also says it as the last words of the reply.
 */
const withFailureText = (
  notification: EffectAcpSchema.SessionNotification,
  lastText: string,
): EffectAcpSchema.SessionNotification => {
  const { update } = notification;
  return update.sessionUpdate === "state_update" &&
    update.state === "idle" &&
    update.stopReason === "error" &&
    update.error == null &&
    lastText !== ""
    ? { ...notification, update: { ...update, error: { code: -32603, message: lastText } } }
    : notification;
};

const isWorkerSession = (sessionId: string) => sessionId.startsWith("sess_subagent_");

/**
 * On ACP v2 the adapter repeats the user's message once a turn takes it, which is how the shared
 * adapter knows that the next idle ends this turn. `/compact`, `/goal`, `/quota` and a used-up
 * budget are answered without a turn or that repeat, and would wait forever.
 */
function withEveryPromptSettled(runtime: Runtime): Runtime {
  type Handler = Parameters<Runtime["handleSessionUpdate"]>[0];
  let handler: Handler | undefined;
  let taken = false;
  let lastText = "";
  let idle: EffectAcpSchema.SessionNotification | undefined;
  return {
    ...runtime,
    handleSessionUpdate: (handle) => {
      handler = handle;
      return runtime.handleSessionUpdate((sent) => {
        const { sessionId, update } = sent;
        if (isWorkerSession(sessionId)) return handle(sent);
        const notification = withFailureText(sent, lastText);
        if (update.sessionUpdate === "user_message") taken = true;
        else if (update.sessionUpdate === "state_update") {
          idle = update.state === "idle" ? notification : undefined;
        } else if (update.sessionUpdate === "agent_message_chunk") {
          lastText = update.content.type === "text" ? update.content.text.trim() : "";
        }
        return handle(notification);
      });
    },
    prompt: (payload, options) =>
      Effect.suspend(() => {
        taken = false;
        lastText = "";
        idle = undefined;
        return runtime.prompt(payload, {
          ...options,
          onAccepted: Effect.fn("ZCode.promptAccepted")(
            function* (accepted) {
              yield* options?.onAccepted?.(accepted) ?? Effect.void;
              if (taken || idle === undefined || handler === undefined) return;
              const ended = idle;
              yield* handler({
                sessionId: ended.sessionId,
                update: {
                  sessionUpdate: "user_message",
                  messageId: accepted.messageId ?? "zcode-command",
                  content: [...payload.prompt],
                },
              });
              yield* handler(ended);
            },
            Effect.ignore({ log: true }),
          ),
        });
      }),
  };
}

/**
 * ZCode refuses new permissions while Plan is on, even lower ones. So Plan is left for that write. It
 * comes back at once when the write fails, and otherwise before the next message, unless the chat
 * leaves Plan first. Until then the mode still reads as Plan: what ZCode reports can be older than
 * the last write, and going back at once would hide from the caller that Plan is on.
 */
function withAccessInPlan(runtime: Runtime): PreparedRuntime {
  let returnsToPlan = false;
  const getConfigOptions = Effect.map(runtime.getConfigOptions, (options) =>
    options.map((option) =>
      returnsToPlan && option.id === ZCODE_MODE_CONFIG_ID && option.type === "select"
        ? { ...option, currentValue: PLAN_MODE }
        : option,
    ),
  );
  const settled = <A, E>(write: Effect.Effect<A, E>) =>
    Effect.tap(write, () =>
      Effect.sync(() => {
        returnsToPlan = false;
      }),
    );
  const enterPlan = settled(
    runtime.setConfigOption(ZCODE_MODE_CONFIG_ID, PLAN_MODE, { resendCurrentValue: true }),
  );
  return {
    beforePrompt: () => Effect.suspend(() => (returnsToPlan ? enterPlan : Effect.void)),
    runtime: {
      ...runtime,
      ...beforeOpening(runtime, () => {
        returnsToPlan = false;
      }),
      getConfigOptions,
      setMode: (...input) => settled(runtime.setMode(...input)),
      setConfigOption: Effect.fn("ZCode.setConfigOption")(function* (id, value, options) {
        const write = runtime.setConfigOption(id, value, options);
        if (id === ZCODE_MODE_CONFIG_ID) {
          return yield* returnsToPlan && value === PLAN_MODE ? enterPlan : settled(write);
        }
        const current = yield* getConfigOptions;
        const has = (wantedId: string, wanted: unknown) =>
          current.some((option) => option.id === wantedId && option.currentValue === wanted);
        if (
          id !== ZCODE_PERMISSIONS_CONFIG_ID ||
          has(id, value) ||
          !has(ZCODE_MODE_CONFIG_ID, PLAN_MODE)
        ) {
          return yield* write;
        }
        returnsToPlan = true;
        return yield* runtime
          .setConfigOption(ZCODE_MODE_CONFIG_ID, DEFAULT_MODE, { resendCurrentValue: true })
          .pipe(Effect.andThen(Effect.tapError(write, () => Effect.ignore(enterPlan))));
      }),
    },
  };
}

/**
 * The first option that is written makes ZCode start and ask Z.ai about the plan, which most access
 * modes do while the chat opens. Offline or with a used-up plan that write fails, and a chat that
 * does not open cannot say why. So the option waits and goes out before the next message, which then
 * fails with the reason, or never runs without the option.
 */
function withOptionsBeforePrompt(runtime: Runtime): PreparedRuntime {
  const waiting = new Map<string, string | boolean>();
  const getConfigOptions = Effect.map(runtime.getConfigOptions, (options) =>
    options.map((option): EffectAcpSchema.SessionConfigOption => {
      const value = waiting.get(option.id);
      if (option.type === "select" && typeof value === "string") {
        return { ...option, currentValue: value };
      }
      return option.type === "boolean" && typeof value === "boolean"
        ? { ...option, currentValue: value }
        : option;
    }),
  );
  const write = Effect.fn("ZCode.writeWaitingOption")(function* (
    id: string,
    value: string | boolean,
  ) {
    yield* runtime.setConfigOption(id, value).pipe(
      Effect.catchTags({
        AcpRequestError: (error) =>
          error.code === INVALID_PARAMS && !DECIDES_ACCESS.has(id)
            ? Effect.logWarning("ZCode refused an option", { id, detail: error.message })
            : Effect.fail(error),
      }),
    );
    waiting.delete(id);
  });
  return {
    beforePrompt: (isStopped) =>
      Effect.suspend(() =>
        Effect.forEach(
          [...waiting],
          ([id, value]) => Effect.suspend(() => (isStopped() ? Effect.void : write(id, value))),
          { discard: true },
        ),
      ),
    runtime: {
      ...runtime,
      ...beforeOpening(runtime, () => waiting.clear()),
      getConfigOptions,
      setConfigOption: (id, value, options) => {
        const wait = Effect.suspend(() => {
          waiting.set(id, value);
          return Effect.map(getConfigOptions, (configOptions) => ({
            configOptions: [...configOptions],
          }));
        });
        return Effect.suspend(() =>
          waiting.size > 0
            ? wait
            : runtime.setConfigOption(id, value, options).pipe(
                Effect.catchTags({
                  // A refused value and a missing sign-in are answers that the app handles itself.
                  AcpRequestError: (error) =>
                    error.code === INVALID_PARAMS || zcodeRequiresSignIn(error)
                      ? Effect.fail(error)
                      : wait,
                }),
              ),
        );
      },
    },
  };
}

const unsentStops = new WeakMap<Runtime, (sessionId: string) => Effect.Effect<void>>();
/** Ends the message of this conversation that has not gone out to ZCode yet, if there is one. */
export const stopUnsentZCodeMessage = (runtime: Runtime, sessionId: string) =>
  unsentStops.get(runtime)?.(sessionId) ?? Effect.void;

/**
 * Prepares each message before it goes out, which can take as long as Z.ai takes to answer. A Stop in
 * that time ends the turn at once and the message is never sent. What is being written then still
 * finishes, and everything after it waits for that, so an old value cannot land on a newer one.
 */
function withStopBeforeSending(
  runtime: Runtime,
  preparations: ReadonlyArray<PreparedRuntime["beforePrompt"]>,
): { readonly runtime: Runtime; readonly stopUnsent: (sessionId: string) => Effect.Effect<void> } {
  const writing = Semaphore.makeUnsafe(1);
  const unsent = new Set<{ stopped: boolean; readonly stop: Deferred.Deferred<void> }>();
  let handler: Parameters<Runtime["handleSessionUpdate"]>[0] | undefined;
  let openSessionId: string | undefined;
  let working = false;
  const opened = <E>(
    open: Effect.Effect<AcpSessionRuntime.AcpSessionRuntimeStartResult, E>,
  ): typeof open =>
    Effect.tap(open, ({ sessionId }) =>
      Effect.sync(() => {
        openSessionId = sessionId;
        working = false;
      }),
    );
  const stopAll = Effect.suspend(() =>
    Effect.forEach(
      unsent,
      (message) => {
        message.stopped = true;
        return Deferred.succeed(message.stop, undefined);
      },
      { discard: true },
    ),
  );
  // The shared adapter ends an ACP v2 turn at idle, and ZCode has no reason to report one here.
  const endUnsent = Effect.suspend(() =>
    handler === undefined || openSessionId === undefined || working
      ? Effect.void
      : handler({
          sessionId: openSessionId,
          update: { sessionUpdate: "state_update", state: "idle", stopReason: "cancelled" },
        }),
  ).pipe(Effect.as({ stopReason: "cancelled" } satisfies EffectAcpSchema.PromptResponse));
  const stopUnsent = (sessionId: string) =>
    Effect.suspend(() => (sessionId === openSessionId ? stopAll : Effect.void));
  return {
    stopUnsent,
    runtime: {
      ...runtime,
      start: () => opened(runtime.start()),
      newSession: (...input) => opened(runtime.newSession(...input)),
      loadSession: (...input) => opened(runtime.loadSession(...input)),
      resumeSession: (...input) => opened(runtime.resumeSession(...input)),
      handleSessionUpdate: (handle) => {
        handler = handle;
        return runtime.handleSessionUpdate((notification) => {
          const { sessionId, update } = notification;
          if (update.sessionUpdate === "state_update" && !isWorkerSession(sessionId)) {
            working = update.state !== "idle";
          }
          return handle(notification);
        });
      },
      setMode: (...input) => writing.withPermit(runtime.setMode(...input)),
      setConfigOption: (...input) => writing.withPermit(runtime.setConfigOption(...input)),
      cancel: Effect.andThen(stopAll, runtime.cancel),
      closeSession: (sessionId) =>
        Effect.andThen(
          sessionId === undefined ? stopAll : stopUnsent(sessionId),
          runtime.closeSession(sessionId),
        ),
      prompt: (payload, options) =>
        Effect.suspend(() => {
          const message = { stopped: false, stop: Deferred.makeUnsafe<void>() };
          unsent.add(message);
          const isStopped = () => message.stopped;
          return Effect.forEach(preparations, (prepare) => prepare(isStopped), {
            discard: true,
          }).pipe(
            writing.withPermit,
            Effect.forkDetach({ startImmediately: true }),
            Effect.flatMap((prepared) =>
              Effect.raceFirst(Fiber.join(prepared), Deferred.await(message.stop)),
            ),
            Effect.flatMap(() => {
              unsent.delete(message);
              return message.stopped ? endUnsent : runtime.prompt(payload, options);
            }),
            Effect.ensuring(Effect.sync(() => unsent.delete(message))),
          );
        }),
    },
  };
}

/**
 * Lets the app show ZCode's own reason when a conversation does not open. The app shows no text of an
 * agent there, and takes the code for a missing sign-in, which ZCode uses for much more, at its word.
 */
function withReasons(runtime: Runtime, instanceId: ProviderInstanceId): Runtime {
  const explain = <A>(open: Effect.Effect<A, EffectAcpErrors.AcpError>) =>
    open.pipe(
      Effect.mapError((error) => {
        if (error._tag !== "AcpRequestError" || zcodeRequiresSignIn(error)) return error;
        const { message } = zcodePromptFailure(error);
        if (message === "Internal error") return error;
        return new EffectAcpErrors.AcpRequestError({
          code: error.code === AUTH_REQUIRED ? INTERNAL_ERROR : error.code,
          errorMessage: error.errorMessage,
          ...(error.data === undefined ? {} : { data: error.data }),
          ...(error.method === undefined ? {} : { method: error.method }),
          cause: new ProviderSetupError({
            instanceId,
            operation: "session",
            detail: message,
            cause: error,
          }),
        });
      }),
    );
  return {
    ...runtime,
    start: () => explain(runtime.start()),
    setMode: (...input) => explain(runtime.setMode(...input)),
    newSession: (...input) => explain(runtime.newSession(...input)),
    loadSession: (...input) => explain(runtime.loadSession(...input)),
    resumeSession: (...input) => explain(runtime.resumeSession(...input)),
  };
}

export function withZCodeSessionRules(runtime: Runtime, instanceId: ProviderInstanceId) {
  const leftovers = withoutLeftovers(runtime);
  const access = withAccessInPlan(withEveryPromptSettled(leftovers.runtime));
  const options = withOptionsBeforePrompt(access.runtime);
  const stoppable = withStopBeforeSending(options.runtime, [
    options.beforePrompt,
    access.beforePrompt,
    leftovers.beforePrompt,
  ]);
  const wrapped = withReasons(stoppable.runtime, instanceId);
  unsentStops.set(wrapped, stoppable.stopUnsent);
  return wrapped;
}

/** ZCode Desktop owns the sign-in, so a chat without one says so instead of starting a login. */
export const makeZCodeAcpRuntime = ({
  runtimePolicy: _runtimePolicy,
  processEnvironment,
  instanceId,
  executable,
  environment,
  ...input
}: AcpAdapterRuntimeInput & {
  readonly instanceId: ProviderInstanceId;
  readonly executable: string;
  readonly environment: NodeJS.ProcessEnv;
}) =>
  AcpSessionRuntime.make({
    ...input,
    authenticateOnAuthRequired: false,
    spawn: zcodeSpawn({
      executable,
      cwd: input.cwd,
      environment: { ...zcodeEnvironment(environment), ...processEnvironment },
    }),
  }).pipe(Effect.map((runtime) => withZCodeSessionRules(runtime, instanceId)));
