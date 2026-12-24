import {
  AuthSessionId,
  type ClientActivityLease,
  type EnvironmentId,
  isListedThreadLineage,
  type Project,
  type ThreadId,
  threadNotificationTag,
  WebPushError,
  type WebPushKey,
  type WebPushPayload,
  type WebPushSubscribeInput,
  type WebPushSubscriptionState,
} from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { makeForegroundWorkTracker } from "../orchestration-v2/foregroundWork.ts";
import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import {
  resolveAgentAwarenessRelayPublishSnapshot,
  shouldPublishAgentAwarenessEvent,
} from "../relay/AgentAwarenessRelay.ts";
import { makeSubagentWaits, type SubagentWait } from "../relay/subagentWaits.ts";
import { forkParked } from "../serverActivation.ts";
import {
  encryptPushPayload,
  generatePrivateKey,
  publicKeyOf,
  pushServiceUrl,
  shortHash,
  subscriptionKeys,
  vapidAuthorization,
} from "./webPushProtocol.ts";

const VAPID_KEY_SECRET = "web-push-vapid-key";
// Kept with the secrets, not the database: an endpoint is one, and a copied database must not
// alert the original's phones.
const SUBSCRIPTIONS_SECRET = "web-push-subscriptions";
const VAPID_SUBJECT = "mailto:webpush@codeqomposer.invalid";
const VAPID_LIFETIME_SECONDS = 11 * 60 * 60;
const MAX_SUBSCRIPTIONS_PER_SESSION = 5;
const MAX_SUBSCRIPTIONS = 50;
const MAX_PAYLOAD_BYTES = 3000;
const MAX_REMEMBERED_WAITS = 16;
// Requests to push services open at the same time, across all devices.
const MAX_CONCURRENT_REQUESTS = 8;
const TEST_COOLDOWN_MS = 10_000;
const REQUEST_TIMEOUT = "10 seconds";
const RETRY_DELAYS_MS = [2_000, 8_000, 30_000];
const MAX_RETRY_DELAY_MS = 10 * 60 * 1000;
// A wait answered this quickly needs no alert.
const WAIT_DELAY_MS = 2_000;
// A run can end moments before its continuation starts.
const COMPLETION_DELAY_MS = 5_000;
const HOUR_SECONDS = 60 * 60;

const Subscription = Schema.Struct({
  endpoint: Schema.String,
  p256dh: Schema.String,
  auth: Schema.String,
  completions: Schema.Boolean,
  sessionId: AuthSessionId,
});
type Subscription = typeof Subscription.Type;
const SubscriptionsJson = Schema.fromJsonString(Schema.Array(Subscription));
const decodeSubscriptions = Schema.decodeUnknownOption(SubscriptionsJson);
const encodeSubscriptions = Schema.encodeEffect(SubscriptionsJson);

interface Alert {
  readonly payload: Omit<WebPushPayload, "v" | "body">;
  readonly conversation: string;
  readonly project: string;
  readonly ttlSeconds: number;
  readonly urgency: "high" | "normal";
}

const ALERTS_BY_PHASE: Partial<
  Record<
    RelayAgentActivityState["phase"],
    Pick<Alert, "ttlSeconds" | "urgency"> & Pick<Alert["payload"], "kind" | "title">
  >
> = {
  waiting_for_approval: {
    kind: "approval",
    title: "Approval needed",
    ttlSeconds: 12 * HOUR_SECONDS,
    urgency: "high",
  },
  waiting_for_input: {
    kind: "input",
    title: "Question for you",
    ttlSeconds: 12 * HOUR_SECONDS,
    urgency: "high",
  },
  completed: {
    kind: "completed",
    title: "Agent finished",
    ttlSeconds: 4 * HOUR_SECONDS,
    urgency: "normal",
  },
  failed: {
    kind: "failed",
    title: "Agent failed",
    ttlSeconds: 12 * HOUR_SECONDS,
    urgency: "normal",
  },
};

const segmenter = new Intl.Segmenter();

/** The JSON the service worker reads, with names shortened until a push service takes it. */
function encodeAlert(alert: Alert): Uint8Array {
  const names = [alert.conversation, alert.project].map((name) =>
    Array.from(segmenter.segment(name.trim()), (part) => part.segment),
  );
  for (let limit = 160; ; limit = Math.floor(limit / 2)) {
    const body = names
      .map((parts) =>
        parts.length > limit ? `${parts.slice(0, limit).join("")}…` : parts.join(""),
      )
      .filter(Boolean)
      .join(" · ");
    const payload: WebPushPayload = { v: 1, ...alert.payload, body };
    const bytes = Buffer.from(JSON.stringify(payload));
    if (bytes.length < MAX_PAYLOAD_BYTES || limit === 0) return bytes;
  }
}

/** The wait or run an alert is about, to see whether it still holds before each try. */
interface Subject {
  readonly threadId: ThreadId;
  /** The subagent or side chat that waits, otherwise the thread itself. */
  readonly waitingThreadId: ThreadId;
  readonly causes: ReadonlySet<string>;
}

/** What a thread is waiting on, each with when it started. */
function waitsOf(thread: AgentAwarenessThread) {
  const request = thread.pendingRuntimeRequest;
  const marks = (thread.pendingBackgroundTasks ?? []).flatMap((task) =>
    task.needsUserAction === true && task.needsUserActionAt !== undefined
      ? [
          {
            // Task ids repeat between threads.
            id: `${thread.id}:background:${task.taskId}@${task.needsUserActionAt}`,
            at: Date.parse(task.needsUserActionAt),
          },
        ]
      : [],
  );
  return request === null || request.kind === "auth_refresh"
    ? marks
    : [{ id: String(request.id), at: DateTime.toEpochMillis(request.createdAt) }, ...marks];
}

const isRunPhase = (phase: RelayAgentActivityState["phase"]) =>
  phase === "completed" || phase === "failed";

/** The waits or the run behind a state, so each alerts once and only if it began while watching. */
function alertCauses(
  phase: RelayAgentActivityState["phase"],
  thread: AgentAwarenessThread,
  subagentWait: SubagentWait | null,
): ReadonlyArray<{ readonly id: string; readonly at: number }> {
  if (isRunPhase(phase)) {
    return thread.latestRunCompletedAt == null
      ? []
      : [
          {
            id: `${phase}:${thread.latestRunId}`,
            at: DateTime.toEpochMillis(thread.latestRunCompletedAt),
          },
        ];
  }
  if (subagentWait !== null) {
    const { thread: child, requestId } = subagentWait;
    return waitsOf(child).filter(
      (wait) => wait.id === requestId || wait.id === `${child.id}:${requestId}`,
    );
  }
  const waits = waitsOf(thread);
  // A request and a marked task can both be open; the request is what the state shows.
  return thread.pendingRuntimeRequest !== null &&
    thread.pendingRuntimeRequest.kind !== "auth_refresh"
    ? waits.slice(0, 1)
    : waits;
}

export class WebPushService extends Context.Service<
  WebPushService,
  {
    readonly getKey: Effect.Effect<WebPushKey, WebPushError>;
    readonly subscribe: (
      sessionId: AuthSessionId,
      input: WebPushSubscribeInput,
    ) => Effect.Effect<void, WebPushError>;
    readonly getSubscription: (
      sessionId: AuthSessionId,
      endpoint: string,
    ) => Effect.Effect<WebPushSubscriptionState, WebPushError>;
    readonly unsubscribe: (
      sessionId: AuthSessionId,
      endpoint: string,
    ) => Effect.Effect<void, WebPushError>;
    readonly sendTest: (
      sessionId: AuthSessionId,
      endpoint: string,
    ) => Effect.Effect<void, WebPushError>;
    /** Waits for queued events and deliveries. */
    readonly drain: Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/webPush/WebPushService") {}

const comparableText = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

const titleRepeatsMessage = (title: string, message: string) => {
  const start = comparableText(title).replace(/\s*(?:…|\.{3})$/, "");
  return start.length > 0 && comparableText(message).includes(start);
};

interface WebPushSource {
  readonly threads: Pick<
    ThreadManagement.ThreadManagementService["Service"],
    "getAgentAwarenessSnapshot" | "getThreadRecords" | "getThreadShell" | "streamReactorEvents"
  >;
  readonly projects: Pick<ProjectService.ProjectService["Service"], "getById">;
  readonly sessions: Pick<SessionStore.SessionStore["Service"], "verifyActive">;
  /** Which clients are looking at the app now. */
  readonly presence: Effect.Effect<{
    readonly leases: ReadonlyArray<
      Pick<ClientActivityLease, "visible" | "focused" | "recentlyInteracted">
    >;
  }>;
}

/** @public */
export const makeWithSource = Effect.fn("WebPushService.makeWithSource")(function* ({
  threads,
  projects,
  sessions,
  presence,
}: WebPushSource) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const random = yield* SecureRandom.SecureRandom;
  const http = yield* HttpClient.HttpClient;
  const scope = yield* Effect.scope;
  const deliveries = yield* FiberMap.make<string, void, never>();
  const subscriptionLock = yield* Semaphore.make(1);
  const keyLock = yield* Semaphore.make(1);

  let loaded: ReadonlyArray<Subscription> | undefined;
  // Set while anyone is subscribed. What began earlier never alerts, so a restart is silent.
  let watchingSince: number | undefined;
  const pending = new Map<
    ThreadId,
    { readonly key: string; readonly completion: boolean; readonly dueAt: number }
  >();
  // Per thread, when its newest announced run ended and the last waits announced.
  const handled = new Map<
    ThreadId,
    { readonly runAt: number; readonly waits: ReadonlyArray<string> }
  >();
  const lastTest = new Map<string, number>();
  const outgoing = yield* Semaphore.make(MAX_CONCURRENT_REQUESTS);
  // One request at a time to each device, so a slow one holds only one of the shared places.
  const perEndpoint = new Map<string, Semaphore.Semaphore>();
  const bounded =
    (endpoint: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const own = perEndpoint.get(endpoint) ?? Semaphore.makeUnsafe(1);
        perEndpoint.set(endpoint, own);
        return own.withPermit(outgoing.withPermit(effect));
      });

  const storageError = (detail: string) => (cause: unknown) =>
    Effect.logWarning("web push storage failed", { cause }).pipe(
      Effect.andThen(Effect.fail(new WebPushError({ reason: "storage-failed", detail }))),
    );

  const watch = Effect.fnUntraced(function* (subscriptions: ReadonlyArray<Subscription>) {
    loaded = subscriptions;
    const endpoints = new Set(subscriptions.map((subscription) => subscription.endpoint));
    for (const endpoint of perEndpoint.keys()) {
      if (!endpoints.has(endpoint)) perEndpoint.delete(endpoint);
    }
    if (subscriptions.length === 0) {
      watchingSince = undefined;
      pending.clear();
      handled.clear();
    } else {
      watchingSince ??= (yield* DateTime.now).epochMilliseconds;
    }
  });

  const readUnlocked = Effect.suspend(() => {
    if (loaded !== undefined) return Effect.succeed(loaded);
    return secrets.get(SUBSCRIPTIONS_SECRET).pipe(
      Effect.catch(storageError("The server couldn't read its alert settings.")),
      Effect.flatMap((bytes) => {
        if (Option.isNone(bytes)) return Effect.succeed<ReadonlyArray<Subscription>>([]);
        const decoded = decodeSubscriptions(new TextDecoder().decode(bytes.value));
        // The decode error would quote the endpoints, so only the fact is logged.
        return Option.isSome(decoded)
          ? Effect.succeed(decoded.value)
          : Effect.logWarning("web push subscriptions were unreadable and are dropped").pipe(
              Effect.as<ReadonlyArray<Subscription>>([]),
            );
      }),
      Effect.tap(watch),
    );
  });
  const read = subscriptionLock.withPermit(readUnlocked);

  /** `change` returns null to leave the list alone. */
  const update = <E>(
    change: (
      subscriptions: ReadonlyArray<Subscription>,
    ) => Effect.Effect<ReadonlyArray<Subscription> | null, E>,
  ) =>
    subscriptionLock.withPermit(
      Effect.gen(function* () {
        const next = yield* change(yield* readUnlocked);
        if (next === null) return;
        yield* encodeSubscriptions(next).pipe(
          Effect.flatMap((json) =>
            secrets.set(SUBSCRIPTIONS_SECRET, new TextEncoder().encode(json)),
          ),
          Effect.catch(storageError("The server couldn't save its alert settings.")),
        );
        yield* watch(next);
      }),
    );

  const remove = (matches: (subscription: Subscription) => boolean) =>
    update((subscriptions) => {
      const kept = subscriptions.filter((subscription) => !matches(subscription));
      return Effect.succeed(kept.length === subscriptions.length ? null : kept);
    });

  /** False once the session is revoked, logged out or expired, and its subscriptions are gone. */
  const sessionLive = Effect.fnUntraced(function* (sessionId: AuthSessionId) {
    const state = yield* sessions.verifyActive(sessionId).pipe(
      Effect.as("live" as const),
      Effect.catch((error) =>
        Effect.succeed(
          SessionStore.isSessionCredentialInvalidError(error)
            ? ("ended" as const)
            : ("unknown" as const),
        ),
      ),
    );
    if (state === "ended") {
      yield* remove((subscription) => subscription.sessionId === sessionId);
    }
    return state === "live";
  });

  let cachedKey: Uint8Array | undefined;
  const privateKey = keyLock.withPermit(
    Effect.suspend(() => {
      if (cachedKey !== undefined) return Effect.succeed(cachedKey);
      return secrets.get(VAPID_KEY_SECRET).pipe(
        Effect.flatMap(
          Option.match({
            onSome: Effect.succeed,
            onNone: () => {
              const key = generatePrivateKey();
              return secrets.create(VAPID_KEY_SECRET, key).pipe(Effect.as<Uint8Array>(key));
            },
          }),
        ),
        Effect.tap((key) =>
          Effect.sync(() => {
            cachedKey = key;
          }),
        ),
        Effect.catch(storageError("The server couldn't set up its alert key.")),
      );
    }),
  );

  /** One request to the push service. No status means it could not be reached. */
  const post = Effect.fnUntraced(function* (subscription: Subscription, alert: Alert) {
    const url = pushServiceUrl(subscription.endpoint);
    const keys = subscriptionKeys(subscription);
    // A stored subscription this build no longer accepts is as good as gone.
    if (url === null || keys === null) return { status: 410, retryAfter: undefined };
    const key = yield* privateKey;
    const now = yield* DateTime.now;
    const body = encryptPushPayload({
      plaintext: encodeAlert(alert),
      ...keys,
      salt: yield* random.randomBytes(16),
      senderPrivateKey: generatePrivateKey(),
    });
    const request = HttpClientRequest.post(url.href).pipe(
      HttpClientRequest.setHeaders({
        authorization: vapidAuthorization({
          privateKey: key,
          audience: url.origin,
          subject: VAPID_SUBJECT,
          expiresAt: Math.floor(now.epochMilliseconds / 1000) + VAPID_LIFETIME_SECONDS,
        }),
        "content-encoding": "aes128gcm",
        ttl: String(alert.ttlSeconds),
        urgency: alert.urgency,
        // A push service holds one undelivered message per topic.
        topic: shortHash(alert.payload.tag, 32),
      }),
      HttpClientRequest.bodyUint8Array(body, "application/octet-stream"),
    );
    // Only the status and headers count. Leaving the request's scope drops the body unread.
    return yield* HttpClient.withScope(http)
      .execute(request)
      .pipe(
        Effect.map((response) => ({
          status: response.status,
          retryAfter: response.headers["retry-after"],
        })),
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.scoped,
        // The error carries the endpoint, so it goes no further.
        Effect.orElseSucceed(() => ({ status: undefined, retryAfter: undefined })),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        // Span attributes would record the endpoint.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      );
  });

  const retryAfterMs = Effect.fnUntraced(function* (header: string | undefined) {
    if (header === undefined) return 0;
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return seconds * 1000;
    const date = Date.parse(header);
    return Number.isNaN(date) ? 0 : date - (yield* DateTime.now).epochMilliseconds;
  });

  const readThread = (threadId: ThreadId) =>
    threads
      .getAgentAwarenessSnapshot(threadId)
      .pipe(Effect.map((snapshot) => snapshot.threads[0] ?? null));

  /**
   * An alert never carries the person's own message. Some callers (the CLI, an agent) copy the
   * message into a title and mark it chosen, so a chosen title is compared with the messages.
   */
  const titleIsSafe = (thread: AgentAwarenessThread) => {
    // A rename outranks "generated": a stored row can hold both.
    if (thread.titleRenamed !== true) return Effect.succeed(thread.titleGenerated === true);
    return Effect.gen(function* () {
      const seenThreads = new Set<ThreadId>();
      let threadId: ThreadId | null = thread.id;
      // A fork shows its source's messages too, and those stay stored with the source.
      while (threadId !== null && !seenThreads.has(threadId)) {
        seenThreads.add(threadId);
        const records: Pick<
          Effect.Success<ReturnType<WebPushSource["threads"]["getThreadRecords"]>>,
          "messages" | "thread"
        > = yield* threads.getThreadRecords(threadId, ["messages"], { messageRoles: ["user"] });
        if (records.messages.some((message) => titleRepeatsMessage(thread.title, message.text))) {
          return false;
        }
        const { lineage } = records.thread;
        threadId = lineage.relationshipToParent === "fork" ? lineage.parentThreadId : null;
      }
      return true;
    }).pipe(Effect.orElseSucceed(() => false));
  };

  let enqueue: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;
  const subagentWaits = makeSubagentWaits({
    readThread,
    republish: (threadId) => enqueue(threadId),
  });

  /** The alert a thread's state calls for, with the waits or the run behind it. */
  const alertFor = Effect.fnUntraced(function* (
    threadShell: AgentAwarenessThread,
    pendingSubagentRequest: SubagentWait | null,
    completionHeld: boolean,
  ) {
    const environmentId: EnvironmentId = yield* serverEnvironment.getEnvironmentId;
    const thread =
      threadShell.archivedAt === null
        ? Option.some(threadShell)
        : Option.none<AgentAwarenessThread>();
    const project = Option.isSome(thread)
      ? yield* projects.getById(thread.value.projectId)
      : Option.none<Project>();
    let snapshot = resolveAgentAwarenessRelayPublishSnapshot({
      environmentId,
      thread,
      project,
      pendingSubagentRequest,
    });
    // As the relay does: a run that settles while its completion is held still alerts.
    if (
      snapshot.state === null &&
      completionHeld &&
      Option.isSome(thread) &&
      thread.value.settledOverride === "settled"
    ) {
      snapshot = resolveAgentAwarenessRelayPublishSnapshot({
        environmentId,
        thread: Option.some({ ...thread.value, settledOverride: null }),
        project,
        pendingSubagentRequest: null,
      });
    }
    const { state } = snapshot;
    const alert = state === null ? undefined : ALERTS_BY_PHASE[state.phase];
    if (state === null || alert === undefined) return null;
    const causes = alertCauses(state.phase, threadShell, snapshot.subagentWait);
    return {
      environmentId,
      state,
      alert,
      causes,
      waitingThreadId: snapshot.subagentWait?.thread.id ?? threadShell.id,
    };
  });

  /** False once the wait was answered or the run was overtaken, so its alert is not sent. */
  const stillCurrent = Effect.fnUntraced(function* (
    kind: WebPushPayload["kind"],
    subject: Subject,
  ) {
    const thread = yield* readThread(subject.threadId);
    if (thread === null || thread.archivedAt !== null) return false;
    let causes: ReadonlyArray<{ readonly id: string }>;
    if (kind === "completed" || kind === "failed") {
      const childWait = yield* subagentWaits.current(subject.threadId, false);
      const current = yield* alertFor(thread, childWait, kind === "completed");
      causes = current?.causes ?? [];
    } else {
      // Read from the waiting thread itself, whatever its parent shows by now.
      const waiting =
        subject.waitingThreadId === subject.threadId
          ? thread
          : yield* readThread(subject.waitingThreadId);
      causes = waiting === null || waiting.archivedAt !== null ? [] : waitsOf(waiting);
    }
    return causes.some((cause) => subject.causes.has(cause.id));
  });

  const send = Effect.fn("WebPushService.send")(
    function* (endpoint: string, alert: Alert, subject: Subject) {
      const { kind } = alert.payload;
      for (let attempt = 0; ; attempt++) {
        const sent = yield* bounded(endpoint)(
          Effect.gen(function* () {
            // Read again each try: alerts may be off, the session over or the wait answered.
            const subscription = (yield* read).find((entry) => entry.endpoint === endpoint);
            if (
              subscription === undefined ||
              (kind === "completed" && !subscription.completions) ||
              !(yield* sessionLive(subscription.sessionId)) ||
              !(yield* stillCurrent(kind, subject))
            ) {
              return null;
            }
            return yield* post(subscription, alert);
          }),
        );
        if (sent === null) return;
        const { status, retryAfter } = sent;
        if (status !== undefined && status >= 200 && status < 300) return;
        if (status === 404 || status === 410) {
          return yield* remove((entry) => entry.endpoint === endpoint);
        }
        const delay = RETRY_DELAYS_MS[attempt];
        const wait = Math.max(delay ?? 0, yield* retryAfterMs(retryAfter));
        const transient = status === undefined || status === 429 || status >= 500;
        if (!transient || delay === undefined || wait > MAX_RETRY_DELAY_MS) {
          return yield* Effect.logWarning("web push alert dropped", {
            endpoint: shortHash(endpoint),
            status,
          });
        }
        yield* Effect.sleep(wait);
      }
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logWarning("web push delivery failed", { cause: Cause.pretty(cause) }),
    ),
  );

  /** Whether someone at a focused window has had this on screen. Visits are only sent from one. */
  const seen = Effect.fnUntraced(
    function* (threadId: ThreadId, since: number) {
      const { leases } = yield* presence;
      if (!leases.some((lease) => lease.visible && lease.focused && lease.recentlyInteracted)) {
        return false;
      }
      const shell = yield* threads.getThreadShell(threadId);
      return shell?.lastVisitedAt != null && DateTime.toEpochMillis(shell.lastVisitedAt) >= since;
    },
    Effect.orElseSucceed(() => false),
  );

  const evaluate = Effect.fnUntraced(function* (threadId: ThreadId) {
    const since = watchingSince;
    if (since === undefined) return;
    const threadShell = yield* readThread(threadId);
    yield* subagentWaits.track(threadId, threadShell);
    if (threadShell === null || !isListedThreadLineage(threadShell.lineage)) {
      pending.delete(threadId);
      if (threadShell === null) handled.delete(threadId);
      return;
    }
    const current = yield* alertFor(
      threadShell,
      yield* subagentWaits.current(threadId),
      pending.get(threadId)?.completion === true,
    );
    const seenBefore = handled.get(threadId) ?? { runAt: 0, waits: [] };
    const fresh =
      current?.causes.filter(
        (cause) =>
          cause.at >= since &&
          (isRunPhase(current.state.phase)
            ? cause.at > seenBefore.runAt
            : !seenBefore.waits.includes(cause.id)),
      ) ?? [];
    if (current === null || fresh.length === 0) {
      pending.delete(threadId);
      return;
    }
    const { environmentId, state, alert, causes } = current;
    const key = fresh.map((cause) => cause.id).join("\n");
    const nowMs = (yield* DateTime.now).epochMilliseconds;
    const held = pending.get(threadId);
    if (held?.key !== key) {
      const delay = alert.kind === "completed" ? COMPLETION_DELAY_MS : WAIT_DELAY_MS;
      pending.set(threadId, { key, completion: alert.kind === "completed", dueAt: nowMs + delay });
      yield* Effect.sleep(delay).pipe(Effect.andThen(enqueue(threadId)), Effect.forkIn(scope));
      return;
    }
    if (nowMs < held.dueAt) return;
    pending.delete(threadId);
    const ids = causes.map((cause) => cause.id);
    handled.set(
      threadId,
      isRunPhase(state.phase)
        ? { ...seenBefore, runAt: Math.max(...causes.map((cause) => cause.at)) }
        : {
            ...seenBefore,
            waits: [...seenBefore.waits.filter((id) => !ids.includes(id)), ...ids].slice(
              -Math.max(MAX_REMEMBERED_WAITS, ids.length),
            ),
          },
    );
    if (yield* seen(threadId, Math.max(...fresh.map((cause) => cause.at)))) return;
    const tag = threadNotificationTag(environmentId, threadId);
    const message: Alert = {
      payload: {
        kind: alert.kind,
        title: alert.title,
        tag,
        url: `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`,
      },
      conversation: (yield* titleIsSafe(threadShell)) ? state.threadTitle : "A conversation",
      project: state.projectTitle,
      ttlSeconds: alert.ttlSeconds,
      urgency: alert.urgency,
    };
    const subject: Subject = {
      threadId,
      waitingThreadId: current.waitingThreadId,
      causes: new Set(ids),
    };
    for (const subscription of yield* read) {
      if (alert.kind === "completed" && !subscription.completions) continue;
      // A newer alert for the thread replaces one still being retried.
      yield* FiberMap.run(
        deliveries,
        `${shortHash(subscription.endpoint)}:${tag}`,
        send(subscription.endpoint, message, subject),
      );
    }
  });

  // Coalesces a burst of events for one thread.
  const queued = new Set<ThreadId>();
  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    Effect.sync(() => queued.delete(threadId)).pipe(
      Effect.andThen(evaluate(threadId)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("web push alert check failed", {
              threadId,
              cause: Cause.pretty(cause),
            }),
      ),
    ),
  );
  enqueue = (threadId) =>
    Effect.suspend(() => {
      if (queued.has(threadId)) return Effect.void;
      queued.add(threadId);
      return worker.enqueue(threadId).pipe(Effect.asVoid);
    }).pipe(Effect.uninterruptible);

  const getKey = privateKey.pipe(
    Effect.map((key) => ({ publicKey: publicKeyOf(key).toString("base64url") })),
    Effect.withSpan("WebPushService.getKey"),
  );

  const subscribe: WebPushService["Service"]["subscribe"] = Effect.fn("WebPushService.subscribe")(
    function* (sessionId, input) {
      if (pushServiceUrl(input.endpoint) === null) {
        return yield* new WebPushError({
          reason: "unsupported-service",
          detail: "This browser's push service isn't supported.",
        });
      }
      if (subscriptionKeys(input) === null) {
        return yield* new WebPushError({
          reason: "invalid-subscription",
          detail: "This browser sent keys the server can't use. Turn alerts off and on again.",
        });
      }
      // At the limit, make room from sessions that have ended.
      const current = yield* read;
      if (current.length >= MAX_SUBSCRIPTIONS) {
        yield* Effect.forEach(new Set(current.map((entry) => entry.sessionId)), sessionLive, {
          discard: true,
        });
      }
      yield* update((subscriptions) => {
        const others = subscriptions.filter((entry) => entry.endpoint !== input.endpoint);
        const mine = others.filter((entry) => entry.sessionId === sessionId);
        const oldest = new Set(
          mine.slice(0, Math.max(0, mine.length - MAX_SUBSCRIPTIONS_PER_SESSION + 1)),
        );
        const kept = others.filter((entry) => !oldest.has(entry));
        return kept.length >= MAX_SUBSCRIPTIONS
          ? Effect.fail(
              new WebPushError({
                reason: "storage-failed",
                detail: "This server already sends alerts to as many devices as it can.",
              }),
            )
          : Effect.succeed([...kept, { ...input, sessionId }]);
      });
    },
  );

  const findOwn = (sessionId: AuthSessionId, endpoint: string) =>
    read.pipe(
      Effect.map((subscriptions) =>
        subscriptions.find((entry) => entry.endpoint === endpoint && entry.sessionId === sessionId),
      ),
    );

  const getSubscription: WebPushService["Service"]["getSubscription"] = Effect.fn(
    "WebPushService.getSubscription",
  )(function* (sessionId, endpoint) {
    const subscription = yield* findOwn(sessionId, endpoint);
    return {
      subscribed: subscription !== undefined,
      completions: subscription?.completions ?? false,
    };
  });

  const unsubscribe: WebPushService["Service"]["unsubscribe"] = Effect.fn(
    "WebPushService.unsubscribe",
  )(function* (sessionId, endpoint) {
    yield* remove((entry) => entry.endpoint === endpoint && entry.sessionId === sessionId);
  });

  const sendTest: WebPushService["Service"]["sendTest"] = Effect.fn("WebPushService.sendTest")(
    function* (sessionId, endpoint) {
      const subscription = yield* findOwn(sessionId, endpoint);
      if (subscription === undefined || !(yield* sessionLive(sessionId))) {
        return yield* new WebPushError({
          reason: "not-subscribed",
          detail: "Alerts aren't on for this device. Turn them on first.",
        });
      }
      const now = (yield* DateTime.now).epochMilliseconds;
      // Kept past unsubscribe, so adding the device again doesn't end its cooldown.
      for (const [key, sentAt] of lastTest) {
        if (now - sentAt >= TEST_COOLDOWN_MS) lastTest.delete(key);
      }
      // Turning alerts off and on can give the browser a new endpoint in the same session.
      if (lastTest.has(endpoint) || lastTest.has(sessionId)) {
        return yield* new WebPushError({
          reason: "delivery-failed",
          detail: "A test was just sent. Wait a few seconds before sending another.",
        });
      }
      lastTest.set(endpoint, now).set(sessionId, now);
      const { status } = yield* bounded(endpoint)(
        post(subscription, {
          payload: { kind: "test", title: "Test alert", tag: "codeqomposer-test", url: "/" },
          conversation: "Alerts work on this device.",
          project: "",
          ttlSeconds: 60,
          urgency: "normal",
        }),
      );
      if (status !== undefined && status >= 200 && status < 300) return;
      if (status === 404 || status === 410) {
        yield* remove((entry) => entry.endpoint === endpoint);
        return yield* new WebPushError({
          reason: "not-subscribed",
          detail: "The push service no longer knows this device. Turn alerts off and on again.",
        });
      }
      return yield* new WebPushError({
        reason: "delivery-failed",
        detail:
          status === undefined
            ? "The server couldn't reach the push service."
            : `The push service refused the alert (status ${status}).`,
      });
    },
  );

  const start: WebPushService["Service"]["start"] = Effect.fn("WebPushService.start")(function* () {
    // Watching starts here when someone is already subscribed. A failed read is retried by
    // the next call that needs the list.
    yield* read.pipe(Effect.ignore);
    const isForegroundItem = makeForegroundWorkTracker();
    yield* forkParked(
      Stream.runForEach(threads.streamReactorEvents("withTurnItems"), (event) =>
        watchingSince !== undefined &&
        shouldPublishAgentAwarenessEvent(event, isForegroundItem(event))
          ? enqueue(event.threadId)
          : Effect.void,
      ),
    );
  });

  return WebPushService.of({
    getKey,
    subscribe,
    getSubscription,
    unsubscribe,
    sendTest,
    drain: worker.drain.pipe(Effect.andThen(FiberMap.awaitEmpty(deliveries))),
    start,
  });
});

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const sessions = yield* SessionStore.SessionStore;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  return yield* makeWithSource({
    threads,
    projects,
    sessions,
    presence: backgroundPolicy.snapshot,
  });
});

export const layer = Layer.effect(WebPushService, make);
