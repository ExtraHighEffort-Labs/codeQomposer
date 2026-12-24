// oxlint-disable-next-line effecttsgo/node-builtin-import -- The test plays the browser's side of the encryption.
import * as NodeCrypto from "node:crypto";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthSessionId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  WebPushPayload,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as WebPushService from "./WebPushService.ts";

const THREAD_ID = ThreadId.make("push-thread");
const SOURCE_ID = ThreadId.make("fork-source");
const PROJECT_ID = ProjectId.make("push-project");
const PHONE = AuthSessionId.make("phone-session");
const OTHER = AuthSessionId.make("other-session");

const at = (ms: number) => DateTime.makeUnsafe(ms);
const decodePayload = Schema.decodeSync(Schema.fromJsonString(WebPushPayload));

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Fix the login page",
    titleRenamed: true,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "running",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: at(0),
    updatedAt: at(0),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

const asking = (requestId: string, createdAt: number) =>
  shell({
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make(requestId),
      kind: "command",
      createdAt: at(createdAt),
    },
  });

const finished = (runId: string, completedAt: number) =>
  shell({
    status: "completed",
    latestRunId: RunId.make(runId),
    latestRunCompletedAt: at(completedAt),
  });

function makeBrowser(name: string) {
  const ecdh = NodeCrypto.createECDH("prime256v1");
  const publicKey = ecdh.generateKeys();
  const auth = NodeCrypto.randomBytes(16);
  const hkdf = (key: Uint8Array, salt: Uint8Array, info: Uint8Array | string, length: number) =>
    Buffer.from(NodeCrypto.hkdfSync("sha256", key, salt, info, length));
  return {
    subscription: {
      endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
      p256dh: publicKey.toString("base64url"),
      auth: auth.toString("base64url"),
      completions: true,
    },
    read(body: Buffer) {
      const salt = body.subarray(0, 16);
      const sender = body.subarray(21, 86);
      const material = hkdf(
        ecdh.computeSecret(sender),
        auth,
        Buffer.concat([Buffer.from("WebPush: info\0"), publicKey, sender]),
        32,
      );
      const decipher = NodeCrypto.createDecipheriv(
        "aes-128-gcm",
        hkdf(material, salt, "Content-Encoding: aes128gcm\0", 16),
        hkdf(material, salt, "Content-Encoding: nonce\0", 12),
      );
      decipher.setAuthTag(body.subarray(-16));
      const plain = Buffer.concat([decipher.update(body.subarray(86, -16)), decipher.final()]);
      return decodePayload(plain.subarray(0, -1).toString("utf8"));
    },
  };
}

const makeHarness = Effect.fnUntraced(function* () {
  const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer);
  const configContext = yield* Layer.build(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3code-web-push-test-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  );
  const layerConfig = Layer.succeedContext(configContext);
  const secrets = yield* ServerSecretStore.ServerSecretStore.pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(Layer.provide(layerConfig), Layer.provide(layerPlatform)),
    ),
  );

  const world = {
    thread: shell(),
    // Threads beside the main one, and how often any was read.
    others: new Map<ThreadId, OrchestrationV2ThreadShell>(),
    reads: 0,
    userMessages: [] as Array<string>,
    sourceMessages: [] as Array<string>,
    revoked: new Set<AuthSessionId>(),
    focused: false,
    respond: (_attempt: number): Response => new Response(null, { status: 201 }),
  };
  const requests: Array<{
    readonly url: string;
    readonly headers: Headers;
    readonly body: Buffer;
    readonly signal: AbortSignal | null | undefined;
  }> = [];
  const fetch: typeof globalThis.fetch = Object.assign(
    (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => {
      assert.equal(init?.redirect, "manual");
      requests.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: Buffer.from(init?.body as Uint8Array),
        signal: init?.signal,
      });
      return Promise.resolve(world.respond(requests.length));
    },
    { preconnect: () => {} },
  );

  // Starting a server again keeps the secrets and forgets everything in memory.
  const boot = Effect.fnUntraced(function* () {
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const pulls = yield* Queue.unbounded<void>();
    const service = yield* WebPushService.makeWithSource({
      threads: {
        getAgentAwarenessSnapshot: (threadId) =>
          Effect.sync(() => {
            world.reads++;
            return { threads: [world.others.get(threadId!) ?? world.thread] };
          }),
        getThreadRecords: (threadId) =>
          Effect.sync(() => {
            const forked = world.sourceMessages.length > 0 && threadId !== SOURCE_ID;
            const texts = threadId === SOURCE_ID ? world.sourceMessages : world.userMessages;
            return {
              thread: {
                lineage: forked
                  ? { relationshipToParent: "fork", parentThreadId: SOURCE_ID }
                  : { relationshipToParent: null, parentThreadId: null },
              },
              messages: texts.map((text) => ({ text })),
            } as never;
          }),
        getThreadShell: () => Effect.sync(() => world.thread),
        streamReactorEvents: () =>
          Stream.fromEffectRepeat(
            Queue.offer(pulls, undefined).pipe(Effect.andThen(Queue.take(events))),
          ),
      },
      projects: {
        getById: () =>
          Effect.succeedSome({
            id: PROJECT_ID,
            title: "Shop",
            workspaceRoot: "/workspace",
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-12-23T00:00:00.000Z",
            updatedAt: "2026-12-23T00:00:00.000Z",
            deletedAt: null,
          }),
      },
      sessions: {
        verifyActive: (sessionId) =>
          world.revoked.has(sessionId)
            ? Effect.fail(
                new SessionStore.SessionTokenRevokedError({ sessionId, revokedAt: at(0) }),
              )
            : Effect.void,
      },
      presence: Effect.sync(() => ({
        leases: world.focused ? [{ visible: true, focused: true, recentlyInteracted: true }] : [],
      })),
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(ServerSecretStore.ServerSecretStore, secrets),
          ServerEnvironment.layerIdentity,
          FetchHttpClient.layer,
        ).pipe(Layer.provide(layerConfig), Layer.provideMerge(layerPlatform)),
      ),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
    yield* service.start();
    yield* Queue.take(pulls);
    const notify = Effect.fnUntraced(function* (thread: OrchestrationV2ThreadShell) {
      if (thread.id === THREAD_ID) world.thread = thread;
      else world.others.set(thread.id, thread);
      yield* Queue.offer(events, {
        type: "thread.metadata-updated",
        threadId: thread.id,
      } as OrchestrationV2DomainEvent);
      yield* Queue.take(pulls);
    });
    // One thread change, then as long as the slowest alert is held.
    const change = (thread: OrchestrationV2ThreadShell) =>
      notify(thread).pipe(Effect.andThen(service.drain));
    const settle = TestClock.adjust("5 seconds").pipe(Effect.andThen(service.drain));
    // Deliveries sleep between tries or hang, so the clock moves a second at a time.
    const pass = (seconds: number) =>
      Effect.forEach(Array.from({ length: seconds }), () => TestClock.adjust("1 second"), {
        discard: true,
      });
    const alert = (thread: OrchestrationV2ThreadShell) =>
      change(thread).pipe(Effect.andThen(settle));
    const sendTest = (sessionId: AuthSessionId, endpoint: string) =>
      service
        .sendTest(sessionId, endpoint)
        .pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    return { service, notify, change, settle, pass, alert, sendTest };
  });

  // Times at 0 are from before anyone was watching.
  yield* TestClock.adjust("1 second");
  return { world, requests, boot, secrets };
});

describe("WebPushService", () => {
  it.effect("alerts once for each wait and finished run, and not for one already answered", () =>
    Effect.gen(function* () {
      const { world, requests, boot } = yield* makeHarness();
      const phone = makeBrowser("phone");
      const { service, change, settle, alert } = yield* boot();
      yield* service.subscribe(PHONE, phone.subscription);

      yield* change(asking("first", 1000));
      assert.equal(requests.length, 0);
      yield* settle;
      yield* alert({ ...asking("first", 1000), title: "Renamed" });
      yield* alert(shell());
      yield* alert(asking("first", 1000));
      assert.equal(requests.length, 1);
      const [request] = requests;
      assert.equal(request?.url, phone.subscription.endpoint);
      assert.equal(request?.headers.get("content-encoding"), "aes128gcm");
      assert.equal(request?.headers.get("urgency"), "high");
      assert.equal(request?.headers.get("ttl"), "43200");
      assert.match(request?.headers.get("topic") ?? "", /^[\w-]{1,32}$/);
      const payload = phone.read(request!.body);
      assert.deepInclude(payload, {
        kind: "approval",
        title: "Approval needed",
        body: "Fix the login page · Shop",
      });
      assert.match(payload.url, /^\/[^/]+\/push-thread$/);

      // Answered inside the hold.
      world.thread = asking("quick", 2000);
      yield* change(world.thread);
      yield* alert(shell());
      assert.equal(requests.length, 1);

      yield* alert(finished("run-1", 20_000));
      yield* alert({ ...finished("run-1", 20_000), title: "Renamed again" });
      assert.equal(requests.length, 2);
      assert.equal(phone.read(requests[1]!.body).kind, "completed");

      yield* service.subscribe(PHONE, { ...phone.subscription, completions: false });
      yield* alert(finished("run-2", 60_000));
      assert.equal(requests.length, 2);
    }),
  );

  it.effect("stays silent about what was there before the server started", () =>
    Effect.gen(function* () {
      const { requests, boot } = yield* makeHarness();
      const phone = makeBrowser("phone");
      const first = yield* boot();
      yield* first.service.subscribe(PHONE, phone.subscription);
      yield* first.alert(asking("before", 1000));
      assert.equal(requests.length, 1);

      const second = yield* boot();
      yield* second.alert(asking("before", 1000));
      yield* second.alert(finished("run-before", 2000));
      assert.equal(requests.length, 1);

      yield* second.alert(asking("after", 60_000));
      assert.equal(requests.length, 2);
    }),
  );

  it.effect("leaves out a conversation someone has on screen in a focused window", () =>
    Effect.gen(function* () {
      const { world, requests, boot } = yield* makeHarness();
      const { service, alert } = yield* boot();
      yield* service.subscribe(PHONE, makeBrowser("phone").subscription);
      world.focused = true;
      yield* alert({ ...finished("seen", 2000), lastVisitedAt: at(2000) });
      assert.equal(requests.length, 0);
      yield* alert({ ...finished("unseen", 8000), lastVisitedAt: at(2000) });
      assert.equal(requests.length, 1);
    }),
  );

  it.effect("keeps a subscription to its session and drops it when the session ends", () =>
    Effect.gen(function* () {
      const { world, requests, boot, secrets } = yield* makeHarness();
      const phone = makeBrowser("phone");
      const { endpoint } = phone.subscription;
      const { service, alert, sendTest } = yield* boot();
      yield* service.subscribe(PHONE, phone.subscription);

      assert.deepEqual(yield* service.getSubscription(OTHER, endpoint), {
        subscribed: false,
        completions: false,
      });
      yield* service.unsubscribe(OTHER, endpoint);
      assert.equal((yield* Effect.flip(sendTest(OTHER, endpoint))).reason, "not-subscribed");
      assert.isTrue((yield* service.getSubscription(PHONE, endpoint)).subscribed);
      yield* sendTest(PHONE, endpoint);
      assert.equal(phone.read(requests[0]!.body).kind, "test");
      assert.match((yield* Effect.flip(sendTest(PHONE, endpoint))).detail, /Wait a few seconds/);
      // Adding the device again doesn't restart the cooldown.
      yield* service.unsubscribe(PHONE, endpoint);
      yield* service.subscribe(PHONE, phone.subscription);
      assert.match((yield* Effect.flip(sendTest(PHONE, endpoint))).detail, /Wait a few seconds/);
      // Neither does a new endpoint from the same browser.
      const renewed = makeBrowser("renewed").subscription;
      yield* service.subscribe(PHONE, renewed);
      assert.match(
        (yield* Effect.flip(sendTest(PHONE, renewed.endpoint))).detail,
        /Wait a few seconds/,
      );
      yield* service.unsubscribe(PHONE, renewed.endpoint);
      yield* service.subscribe(PHONE, phone.subscription);
      yield* TestClock.adjust("10 seconds");
      yield* sendTest(PHONE, endpoint);
      assert.equal(requests.length, 2);

      world.revoked.add(PHONE);
      yield* TestClock.adjust("10 seconds");
      assert.equal((yield* Effect.flip(sendTest(PHONE, endpoint))).reason, "not-subscribed");
      assert.equal(requests.length, 2);
      world.revoked.delete(PHONE);
      yield* service.subscribe(PHONE, phone.subscription);

      // Paired again: the browser registers the same endpoint from a new session.
      yield* service.subscribe(OTHER, phone.subscription);
      assert.isFalse((yield* service.getSubscription(PHONE, endpoint)).subscribed);

      world.revoked.add(OTHER);
      yield* alert(asking("after-revoke", 60_000));
      assert.equal(requests.length, 2);
      assert.isFalse((yield* service.getSubscription(OTHER, endpoint)).subscribed);
      const stored = yield* secrets.get("web-push-subscriptions");
      assert.equal(new TextDecoder().decode(Option.getOrThrow(stored)), "[]");
    }),
  );

  it.effect("retries a busy push service and forgets a subscription it no longer knows", () =>
    Effect.gen(function* () {
      const { world, requests, boot } = yield* makeHarness();
      const phone = makeBrowser("phone");
      const { service, change, sendTest } = yield* boot();
      yield* service.subscribe(PHONE, phone.subscription);

      world.respond = () => new Response(null, { status: 302 });
      assert.equal(
        (yield* Effect.flip(sendTest(PHONE, phone.subscription.endpoint))).reason,
        "delivery-failed",
      );

      let seconds = 0;
      const sentAt: Array<number> = [];
      world.respond = (attempt) => {
        sentAt.push(seconds);
        return attempt === 2
          ? new Response(null, { status: 429, headers: { "retry-after": "4" } })
          : new Response(null, { status: 410 });
      };
      yield* change(asking("busy", 2000));
      // The delivery sleeps between tries, so the clock moves a second at a time.
      for (; seconds < 30 && requests.length < 3; seconds++) {
        yield* TestClock.adjust("1 second");
      }
      yield* service.drain;
      assert.equal(requests.length, 3);
      assert.isAtLeast(sentAt[1]! - sentAt[0]!, 4);
      assert.isFalse(
        (yield* service.getSubscription(PHONE, phone.subscription.endpoint)).subscribed,
      );
    }),
  );

  it.effect("refuses other hosts and unusable keys, and makes no key until asked", () =>
    Effect.gen(function* () {
      const { world, requests, boot, secrets } = yield* makeHarness();
      const { service, alert } = yield* boot();
      yield* alert(asking("nobody-subscribed", 2000));
      assert.equal(world.reads, 0);
      assert.isTrue(Option.isNone(yield* secrets.get("web-push-vapid-key")));

      const phone = makeBrowser("phone").subscription;
      assert.equal(
        (yield* Effect.flip(
          service.subscribe(PHONE, { ...phone, endpoint: "https://attacker.example/push" }),
        )).reason,
        "unsupported-service",
      );
      assert.equal(
        (yield* Effect.flip(service.subscribe(PHONE, { ...phone, auth: "c2hvcnQ" }))).reason,
        "invalid-subscription",
      );
      const first = yield* service.getKey;
      assert.deepEqual(yield* service.getKey, first);
      assert.equal(Buffer.from(first.publicKey, "base64url").length, 65);
      assert.equal(requests.length, 0);
    }),
  );

  it.effect("names a conversation only when its title was not taken from a message", () =>
    Effect.gen(function* () {
      const { world, requests, boot } = yield* makeHarness();
      const phone = makeBrowser("phone");
      const { service, alert } = yield* boot();
      yield* service.subscribe(PHONE, phone.subscription);

      const asked = { ...asking("first", 2000), title: "rm -rf /home/me/secret" };
      yield* alert({ ...asked, titleRenamed: false });
      yield* alert({
        ...asking("second", 8000),
        title: "Tidy the folders",
        titleRenamed: false,
        titleGenerated: true,
      } as OrchestrationV2ThreadShell);
      // The CLI copies the message into the title and marks it chosen.
      world.userMessages = ["Rm -rf  /home/me/secret and\ntell nobody"];
      yield* alert({
        ...asking("third", 14_000),
        title: "rm -rf /home/me/secret and…",
        titleRenamed: true,
      });
      yield* alert({ ...asking("fourth", 20_000), title: "Clean-up", titleRenamed: true });
      // A row can still say generated after a rename.
      yield* alert({
        ...asking("fifth", 26_000),
        title: "rm -rf /home/me/secret and…",
        titleRenamed: true,
        titleGenerated: true,
      } as OrchestrationV2ThreadShell);
      // A later line is still the person's text, also in a message a fork inherited.
      yield* alert({ ...asking("sixth", 32_000), title: "Tell nobody", titleRenamed: true });
      world.sourceMessages = ["Look at this account\n847291"];
      yield* alert({ ...asking("seventh", 38_000), title: "847291", titleRenamed: true });
      assert.deepEqual(
        requests.map((request) => phone.read(request.body).body),
        [
          "A conversation · Shop",
          "Tidy the folders · Shop",
          "A conversation · Shop",
          "Clean-up · Shop",
          "A conversation · Shop",
          "A conversation · Shop",
          "A conversation · Shop",
        ],
      );
    }),
  );

  it.effect("alerts each thread for itself, also when their waits share an id", () =>
    Effect.gen(function* () {
      const { requests, boot } = yield* makeHarness();
      const { service, change, settle } = yield* boot();
      yield* service.subscribe(PHONE, makeBrowser("phone").subscription);
      const marked = (id: ThreadId) =>
        shell({
          id,
          lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
          pendingBackgroundTasks: [
            {
              taskId: "task-1",
              kind: "command",
              needsUserAction: true,
              needsUserActionAt: "1970-01-01T00:00:02.000Z",
            },
          ],
        } as Partial<OrchestrationV2ThreadShell>);

      yield* change(marked(THREAD_ID));
      yield* change(marked(ThreadId.make("second-thread")));
      yield* settle;
      assert.equal(requests.length, 2);
    }),
  );

  it.effect("stops retrying once the wait is answered or completions are turned off", () =>
    Effect.gen(function* () {
      const { world, requests, boot } = yield* makeHarness();
      const phone = makeBrowser("phone");
      const { service, change, pass } = yield* boot();
      // Made up front: writing it waits on the disk, which the test clock does not.
      yield* service.getKey;
      yield* service.subscribe(PHONE, phone.subscription);
      world.respond = () => new Response(null, { status: 503 });

      yield* change(asking("answered", 2000));
      yield* pass(3);
      assert.equal(requests.length, 1);
      world.thread = shell();
      yield* pass(60);
      yield* service.drain;
      assert.equal(requests.length, 1);

      yield* change(finished("run-1", 100_000));
      yield* pass(5);
      assert.equal(requests.length, 2);
      yield* service.subscribe(PHONE, { ...phone.subscription, completions: false });
      yield* pass(60);
      yield* service.drain;
      assert.equal(requests.length, 2);
    }),
  );

  it.effect("drops a finished alert being retried once a subagent starts waiting", () =>
    Effect.gen(function* () {
      const { world, requests, boot } = yield* makeHarness();
      const { service, notify, change, pass } = yield* boot();
      // Made up front: writing it waits on the disk, which the test clock does not.
      yield* service.getKey;
      yield* service.subscribe(PHONE, makeBrowser("phone").subscription);
      world.respond = () => new Response(null, { status: 503 });

      yield* change(finished("run-1", 100_000));
      yield* pass(5);
      assert.equal(requests.length, 1);
      // Asked before anyone was watching, so no alert of its own replaces the retry.
      yield* notify({
        ...asking("child-request", 500),
        id: ThreadId.make("child-thread"),
        activityRunStatus: "running",
        lineage: {
          rootThreadId: THREAD_ID,
          parentThreadId: THREAD_ID,
          relationshipToParent: "subagent",
        },
      });
      yield* pass(60);
      yield* service.drain;
      assert.equal(requests.length, 1);
    }),
  );

  it.effect("takes a push service's status as the answer and drops the body", () =>
    Effect.gen(function* () {
      const { world, requests, boot } = yield* makeHarness();
      const { service, change, pass } = yield* boot();
      // Made up front: writing it waits on the disk, which the test clock does not.
      yield* service.getKey;
      yield* service.subscribe(PHONE, makeBrowser("phone").subscription);
      // A body that never ends.
      world.respond = () => new Response(new ReadableStream(), { status: 201 });

      yield* change(asking("stalled", 2000));
      yield* pass(100);
      assert.equal(requests.length, 1);
      assert.isTrue(requests[0]!.signal?.aborted);
    }),
  );

  it.effect("sends only a few alerts at once, and one at a time to each device", () =>
    Effect.gen(function* () {
      const { world, requests, boot } = yield* makeHarness();
      const { service, change, pass } = yield* boot();
      // Made up front: writing it waits on the disk, which the test clock does not.
      yield* service.getKey;
      for (let device = 0; device < 10; device++) {
        yield* service.subscribe(
          device < 5 ? PHONE : OTHER,
          makeBrowser(`device-${device}`).subscription,
        );
      }
      world.respond = () => Promise.race<Response>([]) as unknown as Response;

      const second = ThreadId.make("second-thread");
      // Both waits are held before either is sent, so each device has two alerts to deliver.
      yield* change(asking("first", 2000));
      yield* change({
        ...asking("second", 3000),
        id: second,
        lineage: { rootThreadId: second, parentThreadId: null, relationshipToParent: null },
      });
      yield* pass(3);
      assert.equal(requests.length, 8);
      assert.equal(new Set(requests.map((request) => request.url)).size, 8);
    }),
  );
});
