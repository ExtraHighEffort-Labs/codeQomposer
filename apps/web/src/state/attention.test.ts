import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import { attentionRequests, buildAttentionItems } from "./attention";

const LOCAL = EnvironmentId.make("local");

const thread = (
  id: string,
  updatedAt: string,
  extra: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell => ({
  ...makeThreadFixture({ environmentId: LOCAL, id: ThreadId.make(id), title: id }),
  updatedAt,
  ...extra,
});

it("shows a waiting request once for its own conversation", () => {
  const waiting = thread("waiting", "2026-08-01T00:00:00Z", { hasPendingUserInput: true });
  const items = buildAttentionItems([waiting], () => null);
  expect(items.map((item) => item.kind)).toEqual(["question"]);
  expect(items[0]?.thread).toBe(waiting);
});

it("keeps only the nearest relay when a nested delegated request is missing from the shell list", () => {
  const parent = makeThreadFixture({ environmentId: LOCAL, pendingSubagentRequest: "approval" });
  const task = {
    ...parent,
    environmentId: EnvironmentId.make("remote"),
    delegatedFrom: { environmentId: LOCAL, threadId: parent.id, title: parent.title },
  };
  const worker = presentThreadShell(task.environmentId, {
    ...task.source,
    id: ThreadId.make("nested"),
    status: "waiting",
    lineage: { rootThreadId: task.id, parentThreadId: task.id, relationshipToParent: "subagent" },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("run"),
      kind: "command",
      createdAt: parent.source.createdAt,
    },
  });
  const rows = (threads: EnvironmentThreadShell[]) => buildAttentionItems(threads, () => null);
  expect(attentionRequests(rows([parent, task]))).toHaveLength(1);
  const full = rows([parent, worker, task]);
  expect(full.map((item) => item.thread)).toEqual([parent]);
  expect(attentionRequests(full).map((item) => item.thread)).toEqual([worker]);
});

it("keeps a private worker question alongside an approval without counting internal or stale requests", () => {
  const parent = makeThreadFixture({ pendingSubagentRequest: "approval" });
  const child = (id: string, kind: "command" | "user_input", userOnly = false) =>
    presentThreadShell(parent.environmentId, {
      ...parent.source,
      id: ThreadId.make(id),
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
      status: "waiting",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make(id),
        kind,
        createdAt: parent.source.createdAt,
        userOnly,
      },
    });
  const approve = child("approve", "command");
  const secret = child("secret", "user_input", true);
  const rows = buildAttentionItems(
    [
      parent,
      approve,
      secret,
      child("coordinator", "user_input"),
      presentThreadShell(parent.environmentId, {
        ...child("native", "command").source,
        creationSource: "provider",
      }),
      presentThreadShell(parent.environmentId, {
        ...child("done", "command").source,
        activityRunStatus: null,
      }),
      { ...child("gone", "command"), deletedAt: parent.updatedAt },
    ],
    () => null,
  );
  expect(
    attentionRequests(rows).map(({ thread, conversation }) => [thread.id, conversation?.id]),
  ).toEqual([
    [approve.id, parent.id],
    [secret.id, parent.id],
  ]);
});
