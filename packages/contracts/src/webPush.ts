import * as Schema from "effect/Schema";

import type { EnvironmentId, ThreadId } from "./baseSchemas.ts";

// Sizes are bounded here; the server checks the meaning, so a refusal never echoes the value.
const PushEndpoint = Schema.String.check(Schema.isMaxLength(2048));
const PushKeyText = Schema.String.check(Schema.isMaxLength(128));

export const WebPushKey = Schema.Struct({
  /** The server's VAPID key: an uncompressed P-256 point, base64url, for `applicationServerKey`. */
  publicKey: Schema.String,
});
export type WebPushKey = typeof WebPushKey.Type;

export const WebPushSubscribeInput = Schema.Struct({
  endpoint: PushEndpoint,
  p256dh: PushKeyText,
  auth: PushKeyText,
  /** False keeps only approval, question and failure alerts. */
  completions: Schema.Boolean,
});
export type WebPushSubscribeInput = typeof WebPushSubscribeInput.Type;

export const WebPushEndpointInput = Schema.Struct({ endpoint: PushEndpoint });
export type WebPushEndpointInput = typeof WebPushEndpointInput.Type;

export const WebPushSubscriptionState = Schema.Struct({
  subscribed: Schema.Boolean,
  completions: Schema.Boolean,
});
export type WebPushSubscriptionState = typeof WebPushSubscriptionState.Type;

/** What the service worker receives, encrypted for its browser. */
export const WebPushPayload = Schema.Struct({
  v: Schema.Literal(1),
  kind: Schema.Literals(["approval", "input", "completed", "failed", "test"]),
  title: Schema.String,
  body: Schema.String,
  /** One per thread, so a newer alert replaces the older one. */
  tag: Schema.String,
  /** In-app path to open. */
  url: Schema.String,
});
export type WebPushPayload = typeof WebPushPayload.Type;

export class WebPushError extends Schema.TaggedError<WebPushError>()("WebPushError", {
  reason: Schema.Literals([
    "invalid-subscription",
    "unsupported-service",
    "not-subscribed",
    "delivery-failed",
    "storage-failed",
  ]),
  /** Plain English, safe to show. It never names an endpoint. */
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

/**
 * The notification tag for a thread, shared by the server's alerts and the app's own.
 * Short, since Windows drops toasts with the 73-character environment/thread tag.
 */
export function threadNotificationTag(environmentId: EnvironmentId, threadId: ThreadId): string {
  const key = `${environmentId}:${threadId}`;
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}
