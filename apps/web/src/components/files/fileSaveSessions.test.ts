import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { createFileSaveSessions } from "./fileSaveSessions";
import type { FileSaveOperations, FileSaveResult } from "./fileSaveCoordinator";

const target = {
  environmentId: EnvironmentId.make("file-save-sessions"),
  cwd: "/workspace",
  relativePath: "file.txt",
};

function setup() {
  const state = { writable: true, disk: "original", local: null as string | null };
  const write = vi.fn<FileSaveOperations["write"]>(async (contents) => {
    state.disk = contents;
    return "saved";
  });
  const pending = vi.fn();
  const sessions = createFileSaveSessions({
    operations: () => ({
      canPersist: () => state.writable,
      read: async () => ({
        relativePath: target.relativePath,
        contents: state.disk,
        truncated: false,
        byteLength: state.disk.length,
      }),
      write,
    }),
    stage: (_, contents) => {
      state.local = contents;
    },
    discard: () => {
      state.local = null;
    },
    confirm: (_, contents) => {
      if (state.local !== contents) return false;
      state.local = null;
      return true;
    },
  });
  const acquire = () => sessions.acquire(target, pending);
  const draft = () => sessions.snapshot(target);
  const save = () => sessions.save(target, draft()!, pending);
  return { state, sessions, write, pending, acquire, draft, save };
}

describe("file save sessions", () => {
  it("keeps edits local across a close and reopen until an explicit Save", async () => {
    const h = setup();
    const release = h.acquire();
    h.sessions.change(target, "original", "a");
    h.sessions.change(target, "a", "ab");
    expect(h.pending).toHaveBeenLastCalledWith("file.txt", true);
    release();
    h.sessions.change(target, "ab", "retired");
    h.acquire();
    expect(h.draft()?.contents).toBe("ab");
    expect(h.write).not.toHaveBeenCalled();
    await h.save();
    expect(h.write).toHaveBeenCalledExactlyOnceWith("ab", "original");
    expect(h.pending).toHaveBeenLastCalledWith("file.txt", false);
    expect(h.draft()).toBeUndefined();
  });

  it("keeps later typing across navigation without queuing it behind an earlier save", async () => {
    const h = setup();
    const release = h.acquire();
    const writing = Promise.withResolvers<FileSaveResult>();
    h.write.mockReturnValueOnce(writing.promise);
    h.sessions.change(target, "original", "first");
    const first = h.save();
    await h.save();
    release();
    h.acquire();
    h.sessions.change(target, "first", "second");
    h.sessions.discard(target, h.draft()!);
    h.state.disk = "first";
    writing.resolve("saved");
    await first;
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.state.local).toBe("second");
    expect(h.draft()).toMatchObject({ original: "first", contents: "second", status: "modified" });
    await h.save();
    expect(h.state.disk).toBe("second");
  });

  it("preserves failed writes and reconciles a lost reply before any retry", async () => {
    const h = setup();
    h.acquire();
    h.sessions.change(target, "original", "keep me");
    h.write.mockImplementationOnce(async (contents) => {
      h.state.disk = contents;
      throw new Error("connection closed");
    });
    await h.save();
    expect(h.draft()?.status).toBe("failed");
    expect(h.state.local).toBe("keep me");
    await h.save();
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.draft()).toBeUndefined();
  });

  it("keeps a conflict on reconnect and rejects a discard for an older draft", async () => {
    const h = setup();
    h.acquire();
    h.sessions.change(target, "original", "before");
    h.state.writable = false;
    await h.save();
    expect(h.draft()?.status).toBe("readonly");
    h.state.disk = "external";
    h.state.writable = true;
    await h.save();
    expect(h.draft()?.status).toBe("conflict");
    const reviewed = h.draft()!;
    h.sessions.change(target, "before", "after");
    h.sessions.discard(target, reviewed);
    expect(h.state.local).toBe("after");
    h.sessions.discard(target, h.draft()!);
    expect(h.state.local).toBeNull();
    expect(h.state.disk).toBe("external");
    expect(h.write).not.toHaveBeenCalled();
  });

  it("isolates the same path on different hosts and working copies, including undo", () => {
    const h = setup();
    h.acquire();
    h.sessions.change(target, "original", "draft");
    expect(
      h.sessions.snapshot({ ...target, environmentId: EnvironmentId.make("other") }),
    ).toBeUndefined();
    expect(h.sessions.snapshot({ ...target, cwd: "/other" })).toBeUndefined();
    h.sessions.change(target, "draft", "original");
    expect(h.draft()).toBeUndefined();
    expect(h.state.local).toBeNull();
  });
});
