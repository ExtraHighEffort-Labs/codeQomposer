import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { Thread } from "../../types";
import { isClosedBySettling } from "./settledComposer.logic";

function thread(overrides: Partial<Thread> = {}): Thread {
  return {
    settledOverride: "settled",
    archivedAt: null,
    runtime: null,
    lineage: { parentThreadId: null, relationshipToParent: null },
    ...overrides,
  } as Thread;
}

const child = (lineage: object) =>
  ({ parentThreadId: ThreadId.make("parent"), ...lineage }) as Thread["lineage"];

describe("isClosedBySettling", () => {
  it("closes a settled thread, and leaves side chats, subagents and running threads open", () => {
    expect(isClosedBySettling(thread())).toBe(true);
    for (const open of [
      thread({ settledOverride: "active" }),
      thread({ lineage: child({ sideChat: true, relationshipToParent: "fork" }) }),
      thread({ lineage: child({ relationshipToParent: "subagent" }) }),
      thread({ runtime: { status: "running" } as Thread["runtime"] }),
    ])
      expect(isClosedBySettling(open)).toBe(false);
  });
});
