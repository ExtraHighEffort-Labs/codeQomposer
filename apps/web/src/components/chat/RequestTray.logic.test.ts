import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, RuntimeRequestId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import {
  privateRequestKind,
  requestSelection,
  requestTrayRows,
  type HandledRequest,
} from "./RequestTray.logic";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const earlier = "2026-11-27T09:00:00.000Z";
const later = "2026-11-27T10:00:00.000Z";
const requestId = RuntimeRequestId.make("same-request");

function pending(
  id: string,
  kind: "user_input" | "command" | "auth_refresh" = "user_input",
  options: { blocking?: boolean; userOnly?: boolean } = {},
) {
  const { source } = makeThreadFixture({ id: ThreadId.make(id), environmentId: local });
  return presentThreadShell(local, {
    ...source,
    pendingRuntimeRequest: { id: requestId, kind, createdAt: source.createdAt, ...options },
  });
}

const ref = (thread: EnvironmentThreadShell) => scopeThreadRef(thread.environmentId, thread.id);

describe("chat requests", () => {
  it("includes only requests for a person and distinguishes nonblocking and private inputs", () => {
    const { waiting } = requestTrayRows(
      [
        pending("ask"),
        pending("background", "user_input", { blocking: false }),
        pending("command", "command"),
        pending("private", "user_input", { userOnly: true }),
        pending("authentication", "auth_refresh"),
        makeThreadFixture({ pendingGuestMessageCount: 1, hasActionableProposedPlan: true }),
        { ...pending("archived"), archivedAt: earlier },
        { ...pending("deleted"), deletedAt: earlier },
      ],
      [],
    );
    expect(waiting.map(({ thread, kind }) => [thread.id, kind])).toEqual([
      ["command", "approval"],
      ["ask", "question"],
      ["background", "async"],
      ["private", "private"],
    ]);
    const items = [
      { type: "secret_request", id: TurnItemId.make("value") },
      { type: "link_request", id: TurnItemId.make("machine") },
    ] as const;
    expect(privateRequestKind("machine", items)).toBe("link");
    expect(privateRequestKind("value", items)).toBe("secret");
    expect(privateRequestKind("another", items)).toBe("private");
    expect(privateRequestKind("value", undefined)).toBe("private");
  });

  it("keeps new and remote requests when an older local answer precedes its shell update", () => {
    const first = pending("chat");
    const second = { ...first, environmentId: remote };
    const third = pending("elsewhere");
    const answer: HandledRequest = {
      kind: "question",
      thread: ref(first),
      requestId,
      timestamp: later,
    };
    const history = [
      answer,
      { ...answer, timestamp: earlier },
      { ...answer, requestId: "old", timestamp: earlier },
    ];
    const rows = requestTrayRows([first, second, third], history);
    expect(rows.waiting.map((item) => ref(item.thread))).toEqual([ref(third), ref(second)]);
    expect(rows.done.map((item) => item.handledAt)).toEqual([later, earlier]);
    expect(requestSelection(rows, ref(first))).toEqual({
      current: rows.done[0],
      next: rows.waiting[0],
    });
    expect(requestSelection(rows, ref(second))).toEqual({
      current: rows.waiting[1],
      next: rows.waiting[0],
    });
    expect(requestSelection(rows, ref(third)).next).toBe(rows.waiting[1]);
    expect(requestTrayRows([second, third], history).done).toEqual([]);
    expect(requestTrayRows([{ ...first, deletedAt: later }], history).done).toEqual([]);
    const updated = {
      ...first,
      source: {
        ...first.source,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("new"),
          kind: "user_input" as const,
          createdAt: first.source.createdAt,
        },
      },
    };
    const fresh = requestTrayRows([updated], history);
    expect(requestSelection(fresh, ref(first))).toMatchObject({
      current: { kind: "question", thread: updated },
      next: undefined,
    });
  });

  it("keeps an inline child approval distinct from the parent's own question and returns to that parent", () => {
    const parent = { ...pending("parent"), pendingSubagentRequest: "approval" as const };
    const child = {
      ...pending("child", "command"),
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent" as const,
      },
    };
    const rows = requestTrayRows([parent, child], []);
    expect(rows.waiting.map(({ kind, thread }) => [kind, thread.id])).toEqual([
      ["child", "parent"],
      ["question", "parent"],
    ]);
    expect(requestSelection(rows, ref(parent)).current?.kind).toBe("question");
    expect(requestSelection(rows, ref(parent)).next).toBeUndefined();
    const handled: HandledRequest = {
      thread: ref(child),
      requestId,
      kind: "child",
      timestamp: later,
    };
    const updated = requestTrayRows([pending("parent"), child], [handled]);
    expect(updated.done.map((item) => item.thread.id)).toEqual([parent.id]);
    expect(updated.waiting.map((item) => item.kind)).toEqual(["question"]);
    expect(requestTrayRows([child], [handled]).done).toEqual([]);
    const ask = {
      ...parent,
      pendingSubagentRequest: "user_input" as const,
      hasPendingUserInput: false,
    };
    expect(requestTrayRows([ask], []).waiting).toMatchObject([
      { kind: "child", childQuestion: true },
    ]);
  });
});
