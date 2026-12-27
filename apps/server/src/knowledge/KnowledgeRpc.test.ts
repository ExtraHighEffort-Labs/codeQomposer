import { expect, it } from "@effect/vitest";
import { type KnowledgeState, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { makeKnowledgeRpc } from "./KnowledgeRpc.ts";

const projectId = ProjectId.make("project-a");
const other = ProjectId.make("project-b");
const thread = { projectId, threadId: ThreadId.make("thread-a") };
const state: KnowledgeState = {
  connected: true,
  policy: "balanced",
  budget: 600,
  mapTokens: 0,
  notes: [],
  receipts: [],
  warnings: [],
};
const unexpected = () => Effect.die("The request must not reach the vault.");
const vault = {
  changes: () => Stream.die("The subscription must not reach the vault."),
  browse: unexpected,
  importVault: unexpected,
  read: unexpected,
  lookup: unexpected,
  receipt: unexpected,
  write: unexpected,
  decide: unexpected,
};

it.effect("blocks missing projects and cross-project thread access before opening the vault", () =>
  Effect.gen(function* () {
    const rpc = makeKnowledgeRpc(
      vault,
      (id) => Effect.succeed(id === projectId ? Option.some({}) : Option.none()),
      () => Effect.succeed({ projectId: other, deletedAt: null }),
    );
    const receipt = { ...thread, id: "receipt" };
    for (const call of [
      Stream.runDrain(rpc.changes(thread)),
      Stream.runDrain(rpc.changes({ projectId: other })),
      rpc.importVault({ projectId: other, source: "/vault" }),
      rpc.read({ projectId: other, noteId: "vault/Rules.md" }),
      rpc.lookup({ projectId: other, query: "rules" }),
      rpc.receipt(receipt),
      rpc.write({ ...thread, title: "Rules", content: "New text" }),
      rpc.decide({ ...receipt, action: "approve" }),
    ]) {
      expect(yield* Effect.flip(Effect.asVoid(call))).toMatchObject({ _tag: "KnowledgeError" });
    }
  }),
);

it.effect("stops sending updates when a thread leaves its subscribed project", () =>
  Effect.gen(function* () {
    let current = projectId;
    const rpc = makeKnowledgeRpc(
      { ...vault, changes: () => Stream.make(state, state) },
      () => Effect.succeedSome({}),
      () => Effect.succeed({ projectId: current, deletedAt: null }),
    );
    const seen: KnowledgeState[] = [];
    const result = yield* rpc.changes(thread).pipe(
      Stream.runForEach((value) =>
        Effect.sync(() => {
          seen.push(value);
          current = other;
        }),
      ),
      Effect.flip,
    );
    expect(result._tag).toBe("KnowledgeError");
    expect(seen).toEqual([state]);
  }),
);
