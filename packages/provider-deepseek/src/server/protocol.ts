import { type AcpSteerReceipt, type AcpTurnUsage } from "@t3tools/provider-acp/server/adapter";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "effect-acp/compat";

type Notification = EffectAcpSchema.SessionNotification;

const META = "deepseek-harness-acp";

/** The commands the adapter runs itself. The app has its own controls for `/model` and `/plan`. */
export const HARNESS_COMMANDS = [
  { name: "compact", description: "Summarize the conversation to free up context" },
  { name: "status", description: "Show the model, mode, reasoning and permissions in use" },
  { name: "skills", description: "List the Harness skills you can call" },
] as const;

const decodeForkSupport = Schema.decodeUnknownOption(
  Schema.Struct({ [`${META}/fork`]: Schema.Struct({ by: Schema.Literal("userMessageId") }) }),
);
export const forksFromMessage = (initialized: EffectAcpSchema.InitializeResponse) =>
  Option.isSome(decodeForkSupport(initialized._meta));

const decodeSteeringSupport = Schema.decodeUnknownOption(
  Schema.Struct({ steering: Schema.Struct({ supported: Schema.Literal(true) }) }),
);
export const takesSteering = (initialized: EffectAcpSchema.InitializeResponse) =>
  Option.isSome(decodeSteeringSupport(initialized._meta));

export const speaksV2 = (initialized: EffectAcpSchema.InitializeResponse) =>
  initialized.protocolVersion >= 2;

export const decodeSteerAnswer = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ outcome: Schema.Literal("queued"), messageId: Schema.NonEmptyString }),
    Schema.Struct({ outcome: Schema.Literal("promptRequired") }),
  ]),
);

const metaOf = (update: Notification["update"]) => ("_meta" in update ? update._meta : undefined);

const decodeReceipts = Schema.decodeUnknownOption(
  Schema.Struct({
    [`${META}/steering`]: Schema.Array(
      Schema.Struct({
        messageId: Schema.String,
        state: Schema.Literals(["inserted", "not_inserted", "unknown"]),
      }),
    ),
  }),
);
/** What the end of a turn says about each message that was steered into it. */
export const steerReceipts = ({ update }: Notification): ReadonlyArray<AcpSteerReceipt> =>
  update.sessionUpdate !== "state_update"
    ? []
    : Option.match(decodeReceipts(metaOf(update)), {
        onNone: () => [],
        onSome: (meta) =>
          meta[`${META}/steering`].map(({ messageId, state }) => ({ steerId: messageId, state })),
      });

const UNREAD_STEER_ERROR = "The turn ended before all steering messages were inserted.";

/**
 * Harness finishes its reply and still ends the turn as an error when a steer came too late. The
 * app sends that message as the next turn, so the finished reply must not look failed.
 */
export function withoutUnreadSteerError(notification: Notification): Notification {
  const { update } = notification;
  if (
    update.sessionUpdate !== "state_update" ||
    update.state !== "idle" ||
    update.stopReason !== "error" ||
    update.error?.message !== UNREAD_STEER_ERROR
  ) {
    return notification;
  }
  const { error: _error, ...rest } = update;
  return { ...notification, update: { ...rest, stopReason: "end_turn" } };
}

/** What the app already shows itself: its approval card, and its own notice for a lost steer. */
export const isShownByApp = ({ update }: Notification) =>
  (update.sessionUpdate === "state_update" && update.state === "requires_action") ||
  (update.sessionUpdate === "notice" &&
    (update.title === "Steering not confirmed" ||
      update.title === "Harness requests workspace write access"));

export const isRetryNotice = ({ update }: Notification) =>
  update.sessionUpdate === "notice" && update.title === "Model connection interrupted";

const TokenCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const decodeTurnUsage = Schema.decodeUnknownOption(
  Schema.Struct({
    [`${META}/turnUsage`]: Schema.Struct({
      inputTokens: TokenCount,
      outputTokens: TokenCount,
      cacheReadTokens: Schema.optionalKey(TokenCount),
      cacheWriteTokens: Schema.optionalKey(TokenCount),
      reasoningTokens: Schema.optionalKey(TokenCount),
    }),
  }),
);
/** Harness counts cached input apart, and the app counts it as part of the input. */
export function turnUsage({ update }: Notification): AcpTurnUsage | undefined {
  if (update.sessionUpdate !== "usage_update") return undefined;
  const usage = Option.getOrUndefined(decodeTurnUsage(metaOf(update)))?.[`${META}/turnUsage`];
  if (usage === undefined) return undefined;
  const { cacheReadTokens, cacheWriteTokens, reasoningTokens } = usage;
  return {
    inputTokens: usage.inputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0),
    outputTokens: usage.outputTokens,
    ...(cacheReadTokens === undefined ? {} : { cachedReadTokens: cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cachedWriteTokens: cacheWriteTokens }),
    ...(reasoningTokens === undefined ? {} : { thoughtTokens: reasoningTokens }),
  };
}
