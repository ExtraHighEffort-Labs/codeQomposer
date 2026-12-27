import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useThreadActions } from "./useThreadActions";
import { threadEnvironment } from "../state/threads";
import { toastManager } from "../components/ui/toast";
import { useThreadUndoNotice } from "./showThreadUndoNotice";
import { announce } from "../lib/announce";

const commands = vi.hoisted(() => ({
  pin: vi.fn(),
  unpin: vi.fn(),
  archive: vi.fn(),
  unarchive: vi.fn(),
  delete: vi.fn(),
  settle: vi.fn(),
  unsettle: vi.fn(),
  snooze: vi.fn(),
  unsnooze: vi.fn(),
  reorderActive: vi.fn(),
}));
const router = vi.hoisted(() => {
  const listeners = new Set<(event: { action: { type: string } }) => void>();
  return {
    navigate: vi.fn(async () => {}),
    state: { location: { href: "/" }, matches: [{ params: {} as Record<string, string> }] },
    history: {
      listeners,
      subscribe: (listener: (event: { action: { type: string } }) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
});
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  readEnvironmentScope: () => true,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (callback: unknown) => callback,
  useMemo: (create: () => unknown) => create(),
  useRef: (value: unknown) => ({ current: value }),
}));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => router }));
vi.mock("./useSettings", () => ({ useClientSettings: () => false }));
vi.mock("./useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => {
    router.state.location.href = "/draft/project";
  },
}));
vi.mock("../composerDraftStore", () => ({ useComposerDraftStore: () => vi.fn() }));
vi.mock("../lib/voiceRecordingStore", () => ({
  forgetVoiceRecording: vi.fn(),
  readVoiceRecording: vi.fn(),
}));
vi.mock("../lib/composerDraftUploads", () => ({ releaseComposerDraftUploads: vi.fn() }));
vi.mock("../terminalUiStateStore", () => ({ useTerminalUiStateStore: () => vi.fn() }));
vi.mock("../uiStateStore", () => ({ useUiStateStore: () => vi.fn() }));
vi.mock("../lib/announce", () => ({ announce: vi.fn(), cancelAnnouncement: vi.fn() }));
vi.mock("../lib/archivedThreadsState", () => ({
  refreshArchivedThreadsForEnvironment: vi.fn(),
  readArchivedThreadShell: () => null,
  readArchivedThreadShells: () => [],
  readArchivedProject: () => null,
  readArchivedProjects: () => [],
}));
const threadShell = vi.hoisted(() => ({
  title: "Thread",
  settledOverride: null as "settled" | "active" | null,
  pinOrderKey: "a0" as string | null,
  pinnedAt: null as string | null,
  activeOrderKey: null as string | null,
  unsettledAt: null as string | null,
  snoozedUntil: null as string | null,
  projectId: "project",
  environmentId: "undo-env",
  session: null,
}));
// Archived rows have no loaded shell, so deleting one takes the unresolved path.
const shellLoaded = vi.hoisted(() => ({ current: true }));
const otherShells = vi.hoisted(() => new Map<string, typeof threadShell>());
const readShell = vi.hoisted(
  () => (ref: { environmentId: string; threadId?: string; input?: { threadId: string } }) => {
    const { environmentId } = ref;
    const threadId = ref.threadId ?? ref.input?.threadId;
    if (environmentId === threadShell.environmentId && threadId === "thread") return threadShell;
    const key = JSON.stringify([environmentId, threadId]);
    const existing = otherShells.get(key);
    if (existing) return existing;
    const shell = { ...threadShell, environmentId };
    otherShells.set(key, shell);
    return shell;
  },
);
const waitForThreadShell = vi.hoisted(() => vi.fn(async (_ref: unknown) => true));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  readEnvironmentServerConfigLoaded: () => true,
  readThreadShell: (ref: typeof target) => (shellLoaded.current ? { ...readShell(ref) } : null),
  waitForThreadShell,
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => {
    switch (command) {
      case threadEnvironment.pin:
        return commands.pin;
      case threadEnvironment.unpin:
        return commands.unpin;
      case threadEnvironment.archive:
        return commands.archive;
      case threadEnvironment.unarchive:
        return commands.unarchive;
      case threadEnvironment.delete:
        return commands.delete;
      case threadEnvironment.settle:
        return commands.settle;
      case threadEnvironment.unsettle:
        return commands.unsettle;
      case threadEnvironment.snooze:
        return commands.snooze;
      case threadEnvironment.unsnooze:
        return commands.unsnooze;
      case threadEnvironment.reorderActive:
        return commands.reorderActive;
      default:
        return vi.fn();
    }
  },
}));

const target = {
  environmentId: EnvironmentId.make("undo-env"),
  threadId: ThreadId.make("thread"),
};
function currentUndo() {
  const notice = useThreadUndoNotice.getState().notice;
  expect(notice).not.toBeNull();
  return notice!.undo;
}

beforeEach(() => {
  vi.useFakeTimers();
  for (const command of Object.values(commands)) {
    command.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  }
  // Undo reads the projected shell again after each accepted write.
  commands.settle.mockImplementation(async (ref) => {
    Object.assign(readShell(ref), {
      settledOverride: "settled",
      pinnedAt: null,
      activeOrderKey: null,
      snoozedUntil: null,
    });
    return { _tag: "Success" };
  });
  commands.unsettle.mockImplementation(async (ref) => {
    readShell(ref).settledOverride = "active";
    return { _tag: "Success" };
  });
  commands.unpin.mockImplementation(async (ref) => {
    readShell(ref).pinnedAt = null;
    return { _tag: "Success" };
  });
  commands.pin.mockImplementation(async (ref) => {
    readShell(ref).snoozedUntil = null;
    return { _tag: "Success" };
  });
  commands.snooze.mockImplementation(async (ref) => {
    readShell(ref).snoozedUntil = ref.input.snoozedUntil;
    return { _tag: "Success" };
  });
  router.navigate.mockClear();
  router.state.location.href = "/";
  router.state.matches[0]!.params = {};
  otherShells.clear();
  threadShell.settledOverride = null;
  threadShell.pinOrderKey = "a0";
  threadShell.pinnedAt = null;
  threadShell.activeOrderKey = null;
  threadShell.unsettledAt = null;
  threadShell.snoozedUntil = null;
  shellLoaded.current = true;
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("unpin Undo", () => {
  it("leaves a remotely settled row alone when undoing a group across hosts", async () => {
    const actions = useThreadActions();
    const remote = { ...target, environmentId: EnvironmentId.make("remote") };
    await actions.unpinThread(target);
    await actions.unpinThread(remote);
    readShell(remote).settledOverride = "settled";
    vi.mocked(announce).mockClear();
    await currentUndo()();
    expect(commands.pin).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        orderKey: "a0",
        expectedPlacement: expect.objectContaining({ settledOverride: null, pinned: false }),
      },
    });
    expect(announce).toHaveBeenCalledExactlyOnceWith("Undid unpin of 1 thread");
  });

  it("keeps the unpin undoable if a subsequent settle fails", async () => {
    const actions = useThreadActions();
    await actions.unpinThread(target);
    commands.settle.mockResolvedValue({ _tag: "Failure", cause: Cause.fail(new Error("offline")) });
    await actions.settleThread(target);
    await currentUndo()();
    expect(commands.pin).toHaveBeenCalledOnce();
  });

  it("restores the original snooze after restoring the pin", async () => {
    const snoozedUntil = "2030-01-01T09:00:00.000Z";
    threadShell.pinnedAt = "2026-01-01T00:00:00.000Z";
    threadShell.snoozedUntil = snoozedUntil;
    await useThreadActions().unpinThread(target);
    vi.mocked(announce).mockClear();
    await currentUndo()();
    expect(announce).not.toHaveBeenCalledWith("Pinned 1 thread");
    expect(commands.pin).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        orderKey: "a0",
        expectedPlacement: expect.objectContaining({ snoozedUntil, pinned: false }),
      },
    });
    expect(commands.snooze).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        snoozedUntil,
        expectedPlacement: expect.objectContaining({ snoozedUntil: null }),
      },
    });
    expect(commands.pin.mock.invocationCallOrder[0]).toBeLessThan(
      commands.snooze.mock.invocationCallOrder[0]!,
    );
  });
});

describe("archive Undo", () => {
  it.each([{ name: "returns to the thread when archiving left it", leaves: false }])(
    "unarchives and $name",
    async ({ leaves }) => {
      const add = vi.spyOn(toastManager, "add").mockReturnValue("toast");
      router.state.matches[0]!.params = {
        environmentId: target.environmentId,
        threadId: target.threadId,
      };
      const actions = useThreadActions();
      await actions.archiveThread(target);
      expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Archived", count: 1 });
      expect(add).not.toHaveBeenCalled();
      // The unarchive reply arrives before the shell stream lists the thread again.
      let listThread!: () => void;
      waitForThreadShell.mockReturnValueOnce(
        new Promise((resolve) => {
          listThread = () => resolve(true);
        }),
      );
      const undone = currentUndo()();
      await vi.advanceTimersByTimeAsync(0);
      expect(commands.unarchive).toHaveBeenCalledExactlyOnceWith({
        environmentId: target.environmentId,
        input: { threadId: target.threadId },
      });
      expect(router.navigate).not.toHaveBeenCalled();
      if (leaves) router.state.location.href = "/settings";
      listThread();
      await undone;
      if (leaves) {
        expect(router.navigate).not.toHaveBeenCalled();
      } else {
        expect(router.navigate).toHaveBeenCalledWith(
          expect.objectContaining({
            to: "/$environmentId/$threadId",
            params: { environmentId: target.environmentId, threadId: target.threadId },
          }),
        );
      }
    },
  );
});

describe("archive navigation", () => {
  it.each([{ type: "REPLACE", destination: "/", expected: "/draft/project" }])(
    "ends at $expected after a $type to $destination while archiving",
    async (route) => {
      router.state.location.href = "/undo-env/thread";
      router.state.matches[0]!.params = {
        environmentId: target.environmentId,
        threadId: target.threadId,
      };
      let finishArchive!: () => void;
      commands.archive.mockReturnValue(
        new Promise((resolve) => {
          finishArchive = () => resolve({ _tag: "Success", value: undefined });
        }),
      );
      const archived = useThreadActions().archiveThread(target);
      router.state.location.href = route.destination;
      for (const listener of router.history.listeners) listener({ action: { type: route.type } });
      finishArchive();
      expect((await archived)._tag).toBe("Success");
      expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Archived" });
      expect(router.state.location.href).toBe(route.expected);
    },
  );
});

describe("delete navigation", () => {
  it.each([{ type: "REPLACE", by: "the app's missing-thread redirect", fallsBack: true }])(
    "falls back: $fallsBack after $by while deleting",
    async ({ type, fallsBack }) => {
      router.state.matches[0]!.params = {
        environmentId: target.environmentId,
        threadId: target.threadId,
      };
      commands.delete.mockImplementation(async () => {
        for (const listener of router.history.listeners) listener({ action: { type } });
        return { _tag: "Success", value: undefined };
      });
      expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
      expect(router.navigate).toHaveBeenCalledTimes(fallsBack ? 1 : 0);
      expect(router.history.listeners.size).toBe(0);
    },
  );
});

describe("settle and snooze Undo", () => {
  it("skips an older Undo after a remote reschedule", async () => {
    const actions = useThreadActions();
    await actions.snoozeThread(target, "2099-01-01T09:00:00.000Z");
    threadShell.snoozedUntil = "2099-01-02T09:00:00.000Z";
    vi.mocked(announce).mockClear();
    await currentUndo()();
    expect(commands.unsnooze).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });

  it("keeps the newer snooze claim when the previous settle completes first", async () => {
    const actions = useThreadActions();
    const settling = actions.settleThread(target);
    const snoozing = actions.snoozeThread(target, "2099-01-01T09:00:00.000Z");
    await Promise.all([settling, snoozing]);
    expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Snoozed" });
    await currentUndo()();
    expect(commands.unsnooze).toHaveBeenCalledOnce();
    expect(commands.unsettle).not.toHaveBeenCalled();
  });

  it("restores the previous deadline when undoing a reschedule", async () => {
    const actions = useThreadActions();
    const original = "2099-01-01T09:00:00.000Z";
    threadShell.snoozedUntil = original;
    await actions.snoozeThread(target, "2099-01-02T09:00:00.000Z");
    await currentUndo()();
    expect(commands.snooze).toHaveBeenLastCalledWith({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        snoozedUntil: original,
        expectedPlacement: expect.objectContaining({ snoozedUntil: "2099-01-02T09:00:00.000Z" }),
      },
    });
    expect(commands.unsnooze).not.toHaveBeenCalled();
  });

  it.each(["local", "remote"])("protects a newer %s snooze during settle Undo", async (source) => {
    const actions = useThreadActions();
    threadShell.pinnedAt = "2026-01-01T00:00:00.000Z";
    await actions.settleThread(target);
    const gate = Promise.withResolvers<void>();
    commands.unsettle.mockImplementation(async () => {
      threadShell.settledOverride = "active";
      await gate.promise;
      return { _tag: "Success" };
    });
    const undo = currentUndo()();
    expect(commands.unsettle).toHaveBeenCalledOnce();
    const later = "2099-01-02T09:00:00.000Z";
    if (source === "local") await actions.snoozeThread(target, later);
    threadShell.snoozedUntil = later;
    gate.resolve();
    await undo;
    expect(commands.pin).not.toHaveBeenCalled();
    if (source === "local") {
      expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Snoozed" });
    }
  });

  it("re-pins and re-snoozes a thread that settling had cleared", async () => {
    const snoozedUntil = "2030-01-01T09:00:00.000Z";
    threadShell.activeOrderKey = "b5";
    commands.reorderActive.mockImplementation(async (ref) => {
      readShell(ref).activeOrderKey = ref.input.orderKey;
      return { _tag: "Success" };
    });
    threadShell.pinnedAt = "2026-01-01T00:00:00.000Z";
    threadShell.snoozedUntil = snoozedUntil;
    const actions = useThreadActions();
    await actions.settleThread(target);
    await currentUndo()();
    expect(commands.unsettle).toHaveBeenCalledOnce();
    expect(commands.pin).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        orderKey: "a0",
        expectedPlacement: expect.objectContaining({
          settledOverride: "active",
          activeOrderKey: "b5",
        }),
      },
    });
    expect(commands.snooze).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        snoozedUntil,
        expectedPlacement: expect.objectContaining({ snoozedUntil: null, activeOrderKey: "b5" }),
      },
    });
  });

  it("restores the snooze and identifies the failed row if the pin fails during grouped Undo", async () => {
    const snoozedUntil = "2030-01-01T09:00:00.000Z";
    const other = { ...target, environmentId: EnvironmentId.make("other-env") };
    const actions = useThreadActions();
    await actions.settleThread(other);
    threadShell.pinnedAt = "2026-01-01T00:00:00.000Z";
    threadShell.snoozedUntil = snoozedUntil;
    commands.pin.mockResolvedValue({ _tag: "Failure", cause: Cause.fail(new Error("Pin failed")) });
    const add = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    await actions.settleThread(target);
    vi.mocked(announce).mockClear();
    await currentUndo()();
    expect(commands.unsettle).toHaveBeenCalledTimes(2);
    expect(commands.pin).toHaveBeenCalledOnce();
    expect(threadShell.snoozedUntil).toBe(snoozedUntil);
    expect(announce).toHaveBeenCalledExactlyOnceWith("Undid settle of 1 thread");
    expect(add).toHaveBeenCalledOnce();
    const toast = add.mock.calls[0]![0];
    expect(toast.description).toContain("Thread");
    expect(toast.description).toContain("undo-env:thread");
    expect(toast.description).toContain("Pin failed");
    expect(toast.actionProps?.onClick).toBeDefined();
    await Reflect.apply(toast.actionProps!.onClick!, undefined, []);
    expect(router.navigate).toHaveBeenCalledWith(expect.objectContaining({ params: target }));
  });

  it("reports both failures if active placement and snooze cannot be restored", async () => {
    threadShell.activeOrderKey = "b5";
    threadShell.pinnedAt = "2026-01-01T00:00:00.000Z";
    threadShell.snoozedUntil = "2099-01-01T09:00:00.000Z";
    commands.reorderActive.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new Error("Order rejected")),
    });
    commands.snooze.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new Error("Deadline rejected")),
    });
    const add = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    await useThreadActions().settleThread(target);
    await currentUndo()();
    const message = add.mock.calls[0]![0].description;
    expect(message).toContain("Order rejected");
    expect(message).toContain("Deadline rejected");
  });

  it.each(["pin", "unsettle"] as const)("stops restoring on interrupted %s", async (operation) => {
    threadShell.pinnedAt = "2026-01-01T00:00:00.000Z";
    threadShell.snoozedUntil = "2030-01-01T09:00:00.000Z";
    commands[operation].mockResolvedValue({ _tag: "Failure", cause: Cause.interrupt() });
    await useThreadActions().settleThread(target);
    await currentUndo()();
    expect(commands.unsettle).toHaveBeenCalledOnce();
    expect(commands.pin).toHaveBeenCalledTimes(operation === "pin" ? 1 : 0);
    expect(commands.snooze).not.toHaveBeenCalled();
  });

  // regression: #12972 the sidebar undo notice must reverse a snooze
  it("wakes the thread from the snooze notice", async () => {
    const add = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const actions = useThreadActions();
    await actions.snoozeThread(target, "2100-01-01T00:00:00.000Z");
    expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Snoozed", count: 1 });
    expect(add).not.toHaveBeenCalled();
    await currentUndo()();
    expect(commands.unsnooze).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        reason: "user",
        expectedPlacement: expect.objectContaining({ snoozedUntil: "2100-01-01T00:00:00.000Z" }),
      },
    });
  });
});

describe("Undo of a snooze that replaced an earlier wake time", () => {
  const earlierWake = "2100-01-08T00:00:00.000Z";
  const newWake = "2100-01-01T00:00:00.000Z";

  it("restores it, and wakes the selected thread that had none", async () => {
    const awake = { ...target, threadId: ThreadId.make("awake") };
    const { snoozeThread } = useThreadActions();
    threadShell.snoozedUntil = earlierWake;
    await snoozeThread(target, newWake);
    readShell(awake).snoozedUntil = null;
    await snoozeThread(awake, newWake);
    expect(useThreadUndoNotice.getState().notice).toMatchObject({ action: "Snoozed", count: 2 });

    commands.snooze.mockClear();
    await currentUndo()();
    expect(commands.snooze).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        snoozedUntil: earlierWake,
        expectedPlacement: expect.objectContaining({ snoozedUntil: newWake }),
      },
    });
    expect(commands.unsnooze).toHaveBeenCalledExactlyOnceWith({
      environmentId: awake.environmentId,
      input: {
        threadId: awake.threadId,
        reason: "user",
        expectedPlacement: expect.objectContaining({ snoozedUntil: newWake }),
      },
    });
  });

  it("wakes the thread when the server says the earlier time has passed", async () => {
    const add = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    threadShell.snoozedUntil = earlierWake;
    await useThreadActions().snoozeThread(target, newWake);
    commands.snooze.mockResolvedValueOnce(
      AsyncResult.failure(
        Cause.fail(
          new Error(`Thread thread snooze wake time ${earlierWake} is not in the future.`),
        ),
      ),
    );
    await currentUndo()();
    expect(commands.unsnooze).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        reason: "user",
        expectedPlacement: expect.objectContaining({ snoozedUntil: newWake }),
      },
    });
    expect(add).not.toHaveBeenCalled();
  });
});
