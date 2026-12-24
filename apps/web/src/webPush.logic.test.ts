// oxlint-disable-next-line effecttsgo/node-builtin-import -- runs the real service worker file.
import * as NodeFS from "node:fs";
import * as NodeVM from "node:vm";

import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { disableWebPush, syncWebPush } from "./webPush";
import { subscribeThisBrowser } from "./webPush.logic";
import {
  readWebPushPreference,
  webPushCovers,
  webPushStatusAtom,
  writeWebPushPreference,
} from "./webPushState";

afterEach(() => vi.unstubAllGlobals());

function subscription(endpoint: string, key = [1, 2, 3]) {
  return {
    endpoint,
    options: { applicationServerKey: new Uint8Array(key).buffer },
    toJSON: () => ({ keys: { p256dh: "p256dh", auth: "auth" } }),
    unsubscribe: vi.fn(async () => true),
  };
}

describe("web push on this device", () => {
  it.each([
    {
      case: "keeps a known subscription",
      key: [1, 2, 3],
      known: true,
      endpoint: "https://push.example/old",
    },
    {
      case: "replaces a dropped one",
      key: [1, 2, 3],
      known: false,
      endpoint: "https://push.example/new",
    },
    {
      case: "replaces one made for another key",
      key: [1, 2, 4],
      known: true,
      endpoint: "https://push.example/new",
    },
  ])("$case and sends it under this session", async ({ key, known, endpoint }) => {
    const existing = subscription("https://push.example/old", key);
    const subscribe = vi.fn(async () => ({}));

    await subscribeThisBrowser(
      {
        getSubscription: async () => existing as unknown as PushSubscription,
        subscribe: async () =>
          subscription("https://push.example/new") as unknown as PushSubscription,
      },
      { publicKey: async () => "AQID", isSubscribed: async () => known, subscribe },
      false,
    );

    expect(existing.unsubscribe).toHaveBeenCalledTimes(endpoint.endsWith("old") ? 0 : 1);
    expect(subscribe).toHaveBeenCalledWith({
      endpoint,
      p256dh: "p256dh",
      auth: "auth",
      completions: false,
    });
  });

  it("stands in for the app's own alerts only where the server sends them", () => {
    const primary = EnvironmentId.make("primary");
    const registry = AtomRegistry.make();
    const id = ThreadId.make("parent");
    const own = { id, hasPendingApprovals: true, hasPendingUserInput: false };
    const fromTask = { id, hasPendingApprovals: false, hasPendingUserInput: false };
    const subagent = {
      id: ThreadId.make("child"),
      archivedAt: null,
      activityRunStatus: "running",
      creationSource: "server",
      lineage: { relationshipToParent: "subagent", parentThreadId: id, rootThreadId: id },
      pendingBackgroundTasks: [],
      pendingRuntimeRequest: { id: "request", kind: "command" },
    } as unknown as Parameters<typeof webPushCovers>[5][number];
    const covers = (
      kind: "completion" | "input",
      status: Parameters<typeof webPushCovers>[3],
      thread = own,
      threads: Parameters<typeof webPushCovers>[5] = [],
      environmentId = primary,
    ) => webPushCovers(registry, environmentId, kind, status, thread, threads);
    writeWebPushPreference({ on: true, completions: false });
    expect(covers("input", "approval")).toBe(false);

    registry.set(webPushStatusAtom, { ...registry.get(webPushStatusAtom), active: primary });
    expect(covers("input", "approval")).toBe(true);
    expect(covers("completion", "ready")).toBe(false);
    expect(covers("input", "request")).toBe(false);
    expect(covers("input", "approval", own, [], EnvironmentId.make("other"))).toBe(false);
    // A subagent here is pushed with its parent; a task on another machine is not.
    expect(covers("input", "approval", fromTask, [subagent])).toBe(true);
    expect(covers("input", "approval", fromTask)).toBe(false);
    // Only a wait of the same kind stands in: a local question says nothing about an approval.
    const asking = {
      ...subagent,
      pendingRuntimeRequest: { id: "question", kind: "user_input", userOnly: true },
    } as typeof subagent;
    const questioned = { id, hasPendingApprovals: false, hasPendingUserInput: true };
    expect(covers("input", "input", fromTask, [asking])).toBe(true);
    expect(covers("input", "approval", fromTask, [asking])).toBe(false);
    expect(covers("input", "input", fromTask, [subagent])).toBe(false);
    // The thread's own question is pushed ahead of a task's approval.
    expect(covers("input", "approval", questioned, [subagent])).toBe(false);

    writeWebPushPreference({ on: false, completions: false });
    expect(covers("input", "approval")).toBe(false);
  });

  it("keeps turning alerts off until the server has dropped this device", async () => {
    const endpoint = "https://push.example/device";
    let held: ReturnType<typeof subscription> | null = subscription(endpoint);
    held.unsubscribe.mockRejectedValueOnce(new Error("offline")).mockImplementation(async () => {
      held = null;
      return true;
    });
    const unregister = vi.fn(async () => true);
    const getRegistration = vi.fn(async () => ({
      pushManager: { getSubscription: async () => held },
      unregister,
    }));
    vi.stubGlobal("window", {
      isSecureContext: true,
      PushManager: {},
      Notification: {},
      localStorage: (() => {
        const values = new Map<string, string>();
        return {
          getItem: (key: string) => values.get(key) ?? null,
          setItem: (key: string, value: string) => values.set(key, value),
        };
      })(),
      dispatchEvent: () => true,
    });
    vi.stubGlobal("navigator", {
      serviceWorker: { getRegistration },
      locks: { request: (_name: string, task: () => Promise<void>) => task() },
    });
    const registry = AtomRegistry.make();
    writeWebPushPreference({ on: true, completions: true, endpoint });
    let reachable = false;
    const removed: Array<string> = [];
    const drop = async (_registry: unknown, dropped: string) => {
      if (!reachable) throw new Error("unreachable");
      removed.push(dropped);
    };

    // A browser that cannot look itself up still has the server told.
    reachable = true;
    getRegistration.mockRejectedValueOnce(new Error("lookup failed"));
    await disableWebPush(registry, drop);
    expect(removed).toEqual([endpoint]);
    expect(readWebPushPreference().endpoint).toBeUndefined();
    expect(registry.get(webPushStatusAtom).removing).toBe(false);

    reachable = false;
    removed.length = 0;
    writeWebPushPreference({ on: true, completions: true, endpoint });
    await disableWebPush(registry, drop);
    expect(readWebPushPreference()).toEqual({ on: false, completions: true, endpoint });
    expect(unregister).toHaveBeenCalled();

    // The browser let go on the next try, but the server still could not be told.
    await syncWebPush(registry, drop);
    expect(held).toBeNull();
    expect(readWebPushPreference().endpoint).toBe(endpoint);

    reachable = true;
    await syncWebPush(registry, drop);
    expect(removed).toEqual([endpoint]);
    expect(readWebPushPreference().endpoint).toBeUndefined();
  });
});

/** The service worker as the browser runs it, with its page hooks recorded. */
function serviceWorker(windows: ReadonlyArray<unknown> = []) {
  const listeners = new Map<string, (event: unknown) => void>();
  const shown = vi.fn(async (_title: string, _options: unknown) => {});
  const opened = vi.fn(async (_path: string) => {});
  NodeVM.runInNewContext(NodeFS.readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    URL,
    self: {
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      location: { origin: "https://host.example" },
      registration: { showNotification: shown },
      clients: { matchAll: async () => windows, openWindow: opened },
    },
  });
  const dispatch = async (type: string, event: object) => {
    let work: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => (work = promise) });
    await work;
  };
  return { dispatch, shown, opened };
}

describe("the service worker", () => {
  const known = {
    v: 1,
    kind: "approval",
    title: "Approval needed",
    body: "A conversation",
    tag: "tag",
    url: "/primary/thread",
  };

  it.each([
    { case: "an unreadable push", data: null },
    { case: "a later version", data: { json: () => ({ ...known, v: 2 }) } },
    { case: "another shape", data: { json: () => ({ ...known, body: { text: "secret" } }) } },
  ])("shows only the plain alert for $case", async ({ data }) => {
    const worker = serviceWorker();

    await worker.dispatch("push", { data });

    expect(worker.shown).toHaveBeenCalledWith(
      "codeQomposer needs you",
      expect.objectContaining({ body: undefined, data: { url: "/" } }),
    );
  });

  it("shows the alert the server sent", async () => {
    const worker = serviceWorker();

    await worker.dispatch("push", { data: { json: () => known } });

    expect(worker.shown).toHaveBeenCalledWith(
      "Approval needed",
      expect.objectContaining({ body: "A conversation", tag: "tag", renotify: true }),
    );
  });

  it("takes an open app window to the conversation", async () => {
    const app = {
      url: "https://host.example/primary/other",
      frameType: "top-level",
      focused: false,
      visibilityState: "hidden",
      postMessage: vi.fn(),
      focus: vi.fn(async () => {}),
    };
    const worker = serviceWorker([app]);

    await worker.dispatch("notificationclick", {
      notification: { close() {}, data: { url: "/primary/thread" } },
    });

    expect(app.postMessage).toHaveBeenCalledWith({ type: "t3code:open", url: "/primary/thread" });
    expect(app.focus).toHaveBeenCalled();
    expect(worker.opened).not.toHaveBeenCalled();
  });

  it.each([
    ["/primary/thread", "/primary/thread"],
    ["https://elsewhere.example/page", "/"],
    ["//elsewhere.example/page", "/"],
    ["https://host.example//elsewhere.example/page", "/"],
    ["/.//elsewhere.example/page", "/"],
    ["https://[", "/"],
  ])("opens only this site when an alert names %s", async (url, path) => {
    const worker = serviceWorker();

    await worker.dispatch("notificationclick", { notification: { close() {}, data: { url } } });

    expect(worker.opened).toHaveBeenCalledWith(`https://host.example${path}`);
  });
});
