import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  decisionKey,
  inboxHistory,
  recordDecision,
  type InboxDecision,
} from "./InboxHistory.logic";

const local = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("one"));
const remote = scopeThreadRef(EnvironmentId.make("remote"), local.threadId);
const other = scopeThreadRef(local.environmentId, ThreadId.make("two"));
const now = "2026-11-27T10:00:00.000Z";
const later = "2026-11-27T11:00:00.000Z";

function decision(request: string, thread = local): InboxDecision {
  return {
    key: decisionKey(thread, RuntimeRequestId.make(request)),
    thread,
    state: "sent",
    outcome: "answered",
    timestamp: now,
  };
}

describe("Inbox decisions", () => {
  it("locks a request at submission, allows retry on failure, and keeps a success final", () => {
    const sent = decision("question");
    const pending = { ...sent, state: "sending" } as const;
    const first = recordDecision([], pending);
    expect(recordDecision(first, pending)).toBe(first);
    const failed = recordDecision(first, { ...sent, state: "failed" });
    const retry = recordDecision(failed, pending);
    expect(retry).toEqual([pending]);
    const done = recordDecision(retry, sent);
    expect(recordDecision(done, pending)).toBe(done);
    expect(recordDecision(done, sent)).toBe(done);
    expect(recordDecision(done, { ...sent, state: "failed" })).toBe(done);
  });

  it("bounds settled decisions without unlocking older replies still in flight", () => {
    const pending = { ...decision("waiting"), state: "sending" } as const;
    let book = recordDecision([], pending);
    for (let i = 0; i <= 100; i++) book = recordDecision(book, decision(String(i)));
    expect(book).toHaveLength(101);
    expect(book).toContainEqual(pending);
    expect(book).not.toContainEqual(decision("0"));
    expect(book[0]).toEqual(decision("100"));
    expect(recordDecision(book, pending)).toBe(book);
  });
});

describe("Inbox history", () => {
  it("scopes reused request IDs by machine and thread and hides inaccessible or unconfirmed rows", () => {
    const thread = makeThreadFixture({ environmentId: local.environmentId, id: local.threadId });
    const otherThread = { ...thread, id: other.threadId };
    const remoteThread = { ...thread, environmentId: remote.environmentId };
    const book = [
      decision("same"),
      { ...decision("same", remote), outcome: "session" },
      decision("same", other),
      { ...decision("retry"), state: "failed" },
      { ...decision("sending"), state: "sending" },
      { ...decision("unknown"), outcome: undefined },
    ] as const;
    const all = inboxHistory([thread, otherThread, remoteThread], book);
    expect(new Set(all.map((row) => row.item.key)).size).toBe(3);
    const visible = inboxHistory([remoteThread], book);
    expect(visible).toMatchObject([
      { item: { kind: "approval", thread: remoteThread }, outcome: "session" },
    ]);
    for (const hidden of [
      { ...thread, archivedAt: later },
      { ...thread, deletedAt: later },
      { ...thread, lineage: { ...thread.lineage, sideChat: true } },
    ]) {
      expect(inboxHistory([hidden], book)).toEqual([]);
    }
  });
});
