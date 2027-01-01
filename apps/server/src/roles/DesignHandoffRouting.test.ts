import { expect, it } from "@effect/vitest";
import { DesignSnapshotId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  DESIGN_FEEDBACK_INSTRUCTIONS,
  DESIGN_HANDOFF_INSTRUCTIONS,
  DIRECT_REVIEW_HANDOFF_INSTRUCTIONS,
  FIX_HANDOFF_INSTRUCTIONS,
  HANDOFF_CARD_INSTRUCTIONS,
  REVIEW_HANDOFF_INSTRUCTIONS,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import * as Effect from "effect/Effect";

import * as RoleFixtures from "../../testkit/RoleFixtures.ts";
import { roleHandoffContext } from "./DesignHandoffRouting.ts";
import * as RoleStore from "./RoleStore.ts";

type Turn = Parameters<typeof roleHandoffContext>[1];
type Role = NonNullable<Turn["role"]>;

const guidance = (...parts: readonly string[]) => [...parts, HANDOFF_CARD_INSTRUCTIONS].join("\n");
const DESIGN_PARTS = [DESIGN_HANDOFF_INSTRUCTIONS, DESIGN_FEEDBACK_INSTRUCTIONS] as const;
const DESIGN = guidance(...DESIGN_PARTS);
const FEEDBACK = guidance(DESIGN_FEEDBACK_INSTRUCTIONS);
const DIRECT = guidance(DIRECT_REVIEW_HANDOFF_INSTRUCTIONS);
const DESIGN_AND_DIRECT = guidance(...DESIGN_PARTS, DIRECT_REVIEW_HANDOFF_INSTRUCTIONS);
const REVIEW = guidance(REVIEW_HANDOFF_INSTRUCTIONS);
const FIX = guidance(FIX_HANDOFF_INSTRUCTIONS);

const projectId = ProjectId.make("project:routing");
const threadId = ThreadId.make("thread:lead");

const lineage = { relationshipToParent: null } as Turn["thread"]["lineage"];
const message = {
  createdBy: "user",
  creationSource: "web",
  role: "user",
} as Turn["message"];

type Handoff = NonNullable<NonNullable<Turn["message"]["context"]>["roleHandoff"]>;
const handedOverBy = (sourceRoleId: string, more: Partial<Handoff> = {}): Turn["message"] => ({
  ...message,
  context: {
    version: 1,
    records: [],
    roleHandoff: {
      handoffId: "handoff-1",
      sourceRoleId,
      sourceName: sourceRoleId,
      sourceThreadId: ThreadId.make("thread:source"),
      summary: "Redesign the Inbox.",
      notes: [],
      ...more,
    },
  },
});

const arrange = Effect.gen(function* () {
  const store = yield* RoleStore.RoleStore;
  const save = (slug: string, card: Partial<Role>) =>
    store.save({
      projectId,
      expectedRevision: null,
      role: { ...RoleFixtures.draft(slug), permissionMode: "auto", ...card },
    });
  const role = yield* save("lead-dev", { workspaceMode: "swarm" });
  const designer = yield* save("ui-designer", { workspaceMode: "design" });
  const auditor = yield* save("night-audit", { permissionMode: "read-only" });
  yield* store.bind({ projectId, threadId, roleId: role.id });
  const turn: Turn = {
    role,
    thread: { id: threadId, projectId, lineage, interactionMode: "default" },
    run: {},
    message,
    features: { roles: true, design: true },
    leading: false,
    building: false,
  };
  return { store, save, role, designer, auditor, turn };
});
const layer = () => RoleFixtures.setup(new Map(), { projectId, threadIds: [threadId] });

const buildsDesign: Turn["run"] = {
  design: {
    mode: "code",
    referenceSnapshotId: DesignSnapshotId.make("00000000-0000-4000-8000-0000000000d2"),
  },
};

it.effect("points a role at its teammates only on a turn that can hand work over", () =>
  Effect.gen(function* () {
    const { store, role, turn } = yield* arrange;
    expect(yield* roleHandoffContext(store, turn)).toBe(DESIGN_AND_DIRECT);

    const { thread } = turn;
    const skipped: Record<string, Partial<Turn>> = {
      "no role": { role: null },
      "archived role": { role: { ...role, archived: true } },
      "the designer": { role: { ...role, workspaceMode: "design" } },
      "Team off": { features: { roles: false, design: true } },
      "unread settings": { features: undefined },
      "Plan mode": { thread: { ...thread, interactionMode: "plan" } },
      subagent: {
        thread: { ...thread, lineage: { ...lineage, relationshipToParent: "subagent" } },
      },
      "side chat": { thread: { ...thread, lineage: { ...lineage, sideChat: true } } },
      "Design turn": { run: { design: { mode: "design" } } },
      "agent message": { message: { ...message, createdBy: "agent" } },
    };
    for (const [name, change] of Object.entries(skipped)) {
      expect(yield* roleHandoffContext(store, { ...turn, ...change }), name).toBe("");
    }
    // The design is settled here, so only the finished work may still go to a reviewer.
    const settled: Record<string, Partial<Turn>> = {
      "Design off": { features: { roles: true, design: false } },
      "build turn": { run: buildsDesign },
      "designer's handoff": { message: handedOverBy("ui-designer") },
      "unknown sender's handoff": { message: handedOverBy("gone") },
      "approved design from a role that no longer designs": {
        message: handedOverBy("night-audit", {
          designSnapshotId: DesignSnapshotId.make("00000000-0000-4000-8000-0000000000d2"),
        }),
      },
    };
    for (const [name, change] of Object.entries(settled)) {
      expect(yield* roleHandoffContext(store, { ...turn, ...change }), name).toBe(DIRECT);
    }
    const busy = { ...turn, building: true };
    expect(yield* roleHandoffContext(store, busy), "feedback during a Swarm").toBe(FEEDBACK);
  }).pipe(Effect.provide(layer())),
);

it.effect("asks for a review of direct work once, and only while another role can give one", () =>
  Effect.gen(function* () {
    const { store, save, role, auditor, turn } = yield* arrange;
    const build = { ...turn, run: buildsDesign };
    const proposal = { projectId, threadId, targetRoleId: auditor.id, summary: "Review search." };
    const handoff = yield* store.propose(proposal, "agent");
    const tester = yield* save("tester", { permissionMode: "approval-required" });
    expect(yield* roleHandoffContext(store, build), "a review waits").toBe("");
    yield* store.decide({ projectId, threadId, handoffId: handoff.id, decision: "dismiss" }, null);
    expect(yield* roleHandoffContext(store, build)).toBe(DIRECT);
    const reader = { ...role, permissionMode: "read-only" } as const;
    expect(yield* roleHandoffContext(store, { ...build, role: reader }), "cannot edit").toBe("");

    for (const { id, revision } of [auditor, tester]) {
      yield* store.archive({ projectId, roleId: id, expectedRevision: revision, archived: true });
    }
    expect(yield* roleHandoffContext(store, build), "nobody reviews").toBe("");
  }).pipe(Effect.provide(layer())),
);

it.effect("routes design work that another role handed over, except to a read-only role", () =>
  Effect.gen(function* () {
    const { store, role, turn } = yield* arrange;
    const passed = { ...turn, message: handedOverBy("night-audit") };
    expect(yield* roleHandoffContext(store, passed)).toBe(DESIGN_AND_DIRECT);
    const reader = { ...role, permissionMode: "read-only" } as const;
    expect(yield* roleHandoffContext(store, { ...passed, role: reader })).not.toContain(
      DESIGN_HANDOFF_INSTRUCTIONS,
    );
  }).pipe(Effect.provide(layer())),
);

it.effect("asks a Swarm's Lead for a review only while someone else can give one", () =>
  Effect.gen(function* () {
    const { store, save, auditor, turn } = yield* arrange;
    const report = { ...message, createdBy: "agent", creationSource: "mcp" } as const;
    const lead: Turn = { ...turn, message: report, leading: true, building: true };
    expect(yield* roleHandoffContext(store, lead)).toBe(REVIEW);
    expect(yield* roleHandoffContext(store, { ...turn, leading: true })).toBe(
      guidance(...DESIGN_PARTS, REVIEW_HANDOFF_INSTRUCTIONS, DIRECT_REVIEW_HANDOFF_INSTRUCTIONS),
    );

    const proposal = { projectId, threadId, targetRoleId: auditor.id, summary: "Review T-1." };
    const handoff = yield* store.propose(proposal, "agent");
    expect(yield* roleHandoffContext(store, lead)).toBe("");
    yield* store.decide({ projectId, threadId, handoffId: handoff.id, decision: "dismiss" }, null);

    yield* store.archive({
      projectId,
      roleId: auditor.id,
      expectedRevision: auditor.revision,
      archived: true,
    });
    expect(yield* roleHandoffContext(store, lead)).toBe("");

    const swarmMode = { permissionMode: "read-only", workspaceMode: "swarm" } as const;
    yield* save("release-auditor", swarmMode);
    expect(yield* roleHandoffContext(store, lead)).toBe(REVIEW);
  }).pipe(Effect.provide(layer())),
);

it.effect("asks a reviewer to hand a fix to someone who can edit code", () =>
  Effect.gen(function* () {
    const { store, save, role, auditor, turn } = yield* arrange;
    const tester = yield* save("tester", { permissionMode: "approval-required" });
    const review = { ...turn, message: handedOverBy(role.id) };
    for (const reviewer of [auditor, tester]) {
      const guided = yield* roleHandoffContext(store, { ...review, role: reviewer });
      expect(guided, reviewer.id).toContain(FIX_HANDOFF_INSTRUCTIONS);
    }
    expect(yield* roleHandoffContext(store, { ...review, role: auditor })).toBe(FIX);

    for (const { id, revision } of [role, tester]) {
      yield* store.archive({ projectId, roleId: id, expectedRevision: revision, archived: true });
    }
    expect(yield* roleHandoffContext(store, { ...review, role: auditor })).toBe("");
    // Another reviewer is no one to fix it, even one that can write.
    yield* save("reviewer", {});
    expect(yield* roleHandoffContext(store, { ...review, role: auditor })).toBe("");
  }).pipe(Effect.provide(layer())),
);

it.effect("stops while a design handoff waits and once no active role designs", () =>
  Effect.gen(function* () {
    const { store, save, designer, auditor, turn } = yield* arrange;
    const proposal = { projectId, threadId, targetRoleId: auditor.id, summary: "Review T-1." };
    const review = yield* store.propose(proposal, "agent");
    expect(yield* roleHandoffContext(store, turn), "a review waits").toBe(DESIGN);
    yield* store.decide({ projectId, threadId, handoffId: review.id, decision: "dismiss" }, null);

    const second = yield* save("brand-designer", { workspaceMode: "design" });
    const summary = "Redesign the Inbox.";
    const handoff = yield* store.propose(
      { projectId, threadId, targetRoleId: designer.id, summary },
      "agent",
    );
    expect(yield* roleHandoffContext(store, turn), "another designer is free").toBe(DIRECT);
    yield* store.decide({ projectId, threadId, handoffId: handoff.id, decision: "dismiss" }, null);
    expect(yield* roleHandoffContext(store, turn)).toBe(DESIGN_AND_DIRECT);

    for (const { id, revision } of [designer, second]) {
      yield* store.archive({ projectId, roleId: id, expectedRevision: revision, archived: true });
    }
    expect(yield* roleHandoffContext(store, turn)).toBe(DIRECT);
  }).pipe(Effect.provide(layer())),
);
