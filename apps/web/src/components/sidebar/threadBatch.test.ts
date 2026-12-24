import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { useThreadSelectionStore } from "../../threadSelectionStore";
import { toastManager } from "../ui/toast";
import { runThreadBatch, threadActionOutcome } from "./threadBatch";

function setup() {
  const threads = ["east", "west", "north"].map((host) => ({
    environmentId: EnvironmentId.make(host),
    id: ThreadId.make("shared"),
    title: "Release triage",
  }));
  const keys = threads.map(({ environmentId, id }) =>
    scopedThreadKey({ environmentId, threadId: id }),
  );
  const store = useThreadSelectionStore.getState();
  store.startSelection(keys);
  return {
    threads,
    selected: () => [...useThreadSelectionStore.getState().selectedThreadKeys],
    [Symbol.dispose]: store.clearSelection,
  };
}

describe("thread batch recovery", () => {
  it.each(["confirmation", "execution"])(
    "keeps only the denied host after access changes during %s",
    async (phase) => {
      using batch = setup();
      using add = vi.spyOn(toastManager, "add").mockReturnValue("error");
      const writes: string[] = [];
      let denied = phase === "confirmation";
      const archive = (threads: typeof batch.threads) =>
        runThreadBatch({
          threads,
          serial: true,
          failureTitle: "Archive failed",
          canOperate: (thread) => !denied || thread.environmentId !== "west",
          run: async (ref) => {
            writes.push(ref.environmentId);
            denied = true;
            return { status: "success" };
          },
        });
      await archive(batch.threads);
      expect(writes).toEqual(["east", "north"]);
      expect(batch.selected()).toEqual(["west:shared"]);
      expect(add).toHaveBeenCalledOnce();
      expect(add.mock.calls[0]![0].description).toContain("Release triage · west:shared");
      denied = false;
      await archive(
        batch.threads.filter(({ environmentId, id }) =>
          batch.selected().includes(scopedThreadKey({ environmentId, threadId: id })),
        ),
      );
      expect(writes).toEqual(["east", "north", "west"]);
      expect(useThreadSelectionStore.getState().selecting).toBe(false);
    },
  );

  it("retains failed and newly selected rows while other hosts finish", async () => {
    using batch = setup();
    using add = vi.spyOn(toastManager, "add").mockReturnValue("error");
    const gate = Promise.withResolvers<void>();
    const pending = runThreadBatch({
      threads: batch.threads,
      failureTitle: "Snooze failed",
      run: async (ref) => {
        if (ref.environmentId === "west") {
          return threadActionOutcome(AsyncResult.failure(Cause.fail(new Error("Read only"))));
        }
        await gate.promise;
        return { status: "success" };
      },
    });
    useThreadSelectionStore.getState().toggleThread("east:unrelated");
    gate.resolve();
    await pending;
    expect(batch.selected()).toEqual(["west:shared", "east:unrelated"]);
    expect(add.mock.calls[0]![0].description).toContain("Release triage · west:shared · Read only");
  });

  it("stops serial work on interruption and leaves cancelled and unprocessed rows selected", async () => {
    using batch = setup();
    using add = vi.spyOn(toastManager, "add").mockReturnValue("error");
    const attempted: string[] = [];
    await runThreadBatch({
      threads: batch.threads,
      serial: true,
      failureTitle: "Unpin failed",
      run: async (ref) => {
        attempted.push(ref.environmentId);
        if (ref.environmentId === "east") return { status: "skipped" };
        return threadActionOutcome(AsyncResult.failure(Cause.interrupt()));
      },
    });
    expect(attempted).toEqual(["east", "west"]);
    expect(batch.selected()).toEqual(["east:shared", "west:shared", "north:shared"]);
    expect(add).not.toHaveBeenCalled();
  });
});
