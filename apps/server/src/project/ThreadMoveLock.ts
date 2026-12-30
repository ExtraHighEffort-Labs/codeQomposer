import type { ThreadId } from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

/**
 * Held while a chat changes project, and while work that must stay in its project is added to it.
 * Take it before any project or ticket lock, and several chats in sorted order.
 */
export class ThreadMoveLock extends Context.Service<
  ThreadMoveLock,
  KeyedLock.KeyedLock<ThreadId>
>()("t3/project/ThreadMoveLock") {}

export const layer = Layer.effect(ThreadMoveLock, KeyedLock.make<ThreadId>());
