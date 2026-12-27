import { assert, it } from "@effect/vitest";
import {
  CommandId,
  type DesignState,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type TicketAction,
  type TicketPlan,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ChildProcessSpawner } from "effect/process";
import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadWorkService from "../mcp/ThreadWorkService.ts";
import type { Caller } from "../mcp/threadAccess.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import * as Tickets from "./TicketOrchestrationService.ts";

const threadId = ThreadId.make("lead");
const projectId = ProjectId.make("invoices");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const model = "test";
const selection = { instanceId, model };
const snapshotId = "00000000-0000-4000-8000-000000000001";
const verify = {
  type: "ticket_verify",
  ticketId: "T-1",
  evidence: "Reviewed handler and ran the status test",
  specVersion: 1,
} as const;
const api: TicketPlan = {
  title: "API",
  task: "Add invoice alerts",
  checklist: ["Check status codes"],
  isolation: "shared",
};

const base = McpToolkitSupport.makeMcpTestBaseLayer({
  name: "ticket-orchestration",
  design: DesignFixtures.makeLayer({
    setReference: (input) => {
      assert.equal(input.snapshotId, snapshotId);
      return Effect.succeed({} as DesignState);
    },
  }),
  adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
    McpToolkitSupport.makeScriptedProviderAdapter({
      ...selection,
      driver,
      cwd: "/acme",
      capabilities: CodexProviderCapabilities,
      turns: [],
    }),
  ]),
  providerRegistry: ProviderRegistryMock.layer([
    {
      instanceId,
      driver,
      enabled: true,
      installed: true,
      version: "test",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-06-17T00:00:00.000Z",
      models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
    },
  ]),
});

const layer = Tickets.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(TicketStore.layer, OrchestratorMcpService.layer, ThreadWorkService.layer),
  ),
  Layer.provideMerge(base),
);

const setup = Effect.fn("test.setup")(function* (autoDispatch: boolean) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const service = yield* Tickets.TicketOrchestrationService;
  const store = yield* TicketStore.TicketStore;
  yield* orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make("create"),
    threadId,
    projectId,
    title: "Invoices",
    modelSelection: selection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make("start"),
    threadId,
    messageId: MessageId.make("request"),
    text: "Add invoice alerts",
    attachments: [],
    modelSelection: selection,
    dispatchMode: { type: "start_immediately" },
  });
  const context = Effect.fn("test.caller")(function* (id: ThreadId) {
    const caller = yield* threads.getThreadShell(id);
    assert.isNotNull(caller);
    const subagent = id !== threadId;
    return {
      caller,
      threads,
      scope: {
        capabilities: new Set(["orchestration", subagent ? "ticket-child" : "tickets"]),
        thread: { threadId: id, providerSessionId: id, providerInstanceId: instanceId, subagent },
        requestNamespace: id,
        issuedAt: 1,
        environmentId: EnvironmentId.make("env-local"),
        client: undefined,
      },
      limits: caller,
    } satisfies Caller;
  });
  const lead = yield* context(threadId);
  assert.isNotNull(lead.caller.activeRunId);
  yield* store.start({ threadId, projectId, runId: lead.caller.activeRunId, autoDispatch });
  const execute = (action: TicketAction) => service.execute(lead, action);
  const finish = Effect.fn("test.finish")(function* (childId: ThreadId) {
    const projection = yield* ProjectionStoreV2;
    const run = (yield* threads.getThreadRecords(childId, ["runs"])).runs.at(-1)!;
    const task = (yield* threads.getThreadRecords(threadId, ["subagents"])).subagents.find(
      (item) =>
        item.childThreadId === childId && (!run.delegatedTaskId || item.id === run.delegatedTaskId),
    )!;
    yield* projection.apply({
      type: "run.updated",
      id: EventId.make("finished"),
      threadId: childId,
      occurredAt: run.requestedAt,
      payload: { ...run, status: "completed", completedAt: run.requestedAt },
    });
    yield* projection.apply({
      type: "subagent.updated",
      id: EventId.make("task-finished"),
      threadId,
      occurredAt: run.requestedAt,
      payload: { ...task, status: "completed", completedAt: run.requestedAt },
    });
  });
  return { context, execute, finish, lead, service, store, threads };
});

it.effect(
  "only human resume dispatches a paused board and only a verified dependency unlocks its child",
  () =>
    Effect.gen(function* () {
      const { context, execute, finish, lead, service, store, threads } = yield* setup(false);
      const paused = yield* execute({
        type: "spec_write",
        content: "Use the invoice relay",
        tickets: [
          { ...api, target: { projectId } },
          { ...api, title: "Client", dependsOn: ["T-1"] },
        ],
      });
      assert.isTrue(paused.paused);
      assert.equal(paused.spec?.artifactVersion, 1);
      yield* Effect.flip(execute({ type: "ticket_dispatch" }));
      assert.lengthOf((yield* threads.getThreadRecords(threadId, ["subagents"])).subagents, 0);
      yield* store.apply(threadId, { type: "resume" }, paused.revision);
      const started = yield* execute({ type: "ticket_dispatch" });
      const childId = started.tickets[0]?.childThreadId;
      assert.isDefined(childId);
      assert.equal(started.tickets[1]?.status, "queued");
      const child = yield* context(childId);
      yield* Effect.flip(service.execute(child, verify));
      yield* Effect.flip(service.execute(lead, { type: "ticket_message_lead", message: "Forged" }));
      yield* Effect.flip(execute(verify));
      yield* service.execute(child, { type: "ticket_progress", specVersion: 1, completed: [0] });
      yield* service.execute(child, {
        type: "ticket_submit_for_review",
        specVersion: 1,
        summary: "Status test passed",
      });
      const waiting = yield* Effect.flip(execute(verify));
      assert.include(waiting.message, "Wait");
      assert.equal((yield* store.read(threadId))?.tickets[1]?.status, "queued");
      const run = (yield* threads.getThreadRecords(childId, ["runs"])).runs[0]!;
      assert.equal((yield* store.read(threadId))?.tickets[0]?.submittedRunId, run.id);
      yield* finish(childId);
      const pending = {
        ...lead,
        threads: { ...threads, delegatedTaskResultPending: () => Effect.succeed(true) },
      };
      assert.include((yield* Effect.flip(service.execute(pending, verify))).message, "Wait");
      const verified = yield* execute(verify);
      assert.equal(verified.tickets[0]?.evidence, verify.evidence);
      assert.isDefined(verified.tickets[1]?.childThreadId);
      yield* execute({ type: "ticket_dispatch" });
      assert.lengthOf((yield* threads.getThreadRecords(threadId, ["subagents"])).subagents, 2);
    }).pipe(Effect.provide(layer)),
);

it.effect("requires a fresh submission after a failed or superseded child run", () =>
  Effect.gen(function* () {
    const { context, execute, finish, service, store, threads } = yield* setup(true);
    const board = yield* execute({ type: "spec_write", content: "Return 202", tickets: [api] });
    const childId = board.tickets[0]!.childThreadId!;
    const ticketId = "T-1";
    const submit = Effect.fn("test.submit")(function* () {
      const child = yield* context(childId);
      yield* service.execute(child, { type: "ticket_progress", specVersion: 1, completed: [0] });
      const review = yield* service.execute(child, {
        type: "ticket_submit_for_review",
        specVersion: 1,
        summary: "Checked the response",
      });
      assert.equal(review.tickets[0]?.submittedRunId, child.caller.activeRunId);
    });
    const followUp = (id: string) =>
      threads.sendToThread({
        commandId: CommandId.make(id),
        messageId: MessageId.make(id),
        threadId: childId,
        projectId,
        createdBy: "user",
        creationSource: "web",
        mode: "auto",
        attachments: [],
        text: "Recheck the status",
      });
    yield* submit();
    const projection = yield* ProjectionStoreV2;
    const run = (yield* threads.getThreadRecords(childId, ["runs"])).runs[0]!;
    yield* projection.apply({
      type: "run.updated",
      id: EventId.make("failed"),
      threadId: childId,
      occurredAt: run.requestedAt,
      payload: { ...run, status: "failed", completedAt: run.requestedAt },
    });
    assert.include((yield* Effect.flip(execute(verify))).message, "Steer");
    const steer = { type: "message", ticketId, from: "human", text: "Recheck" } as const;
    yield* store.apply(threadId, steer);
    yield* followUp("restart");
    yield* submit();
    yield* finish(childId);
    yield* followUp("later-run");
    yield* finish(childId);
    assert.include((yield* Effect.flip(execute(verify))).message, "fresh submission");
    const blocked = (yield* store.read(threadId))!.tickets[0]!;
    assert.equal(blocked.status, "blocked");
    assert.isUndefined(blocked.submittedRunId);
    assert.isFalse(blocked.checklist[0]?.done);
    yield* store.apply(threadId, steer);
    const fresh = yield* followUp("resubmit");
    yield* submit();
    yield* finish(childId);
    const verified = yield* execute(verify);
    assert.equal(verified.tickets[0]?.status, "verified");
    assert.equal(verified.tickets[0]?.submittedRunId, fresh.run.id);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "routes a child question to its lead and fans out the answer, invalidating review on edits",
  () =>
    Effect.gen(function* () {
      const { context, execute, service, threads } = yield* setup(true);
      const board = yield* execute({
        type: "spec_write",
        content: "Return a status code",
        tickets: [api, { ...api, title: "UI", task: "Render status" }],
      });
      const first = board.tickets[0]?.childThreadId;
      const second = board.tickets[1]?.childThreadId;
      assert.isDefined(first);
      assert.isDefined(second);
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        threadId: first,
        commandId: CommandId.make("lower-child-mode"),
        runtimeMode: "approval-required",
      });
      const child = yield* context(first);
      assert.equal(child.caller.runtimeMode, "approval-required");
      const question = yield* service.execute(child, {
        type: "ticket_message_lead",
        message: "202 or 204?",
      });
      assert.equal(question.tickets[0]?.status, "talking_to_lead");
      const leadMessages = (yield* threads.getThreadRecords(threadId, ["messages"])).messages;
      assert.isTrue(
        leadMessages.some((m) => m.senderThreadId === first && m.text.includes("202 or 204?")),
      );
      yield* execute({
        type: "ticket_reply",
        ticketId: "T-1",
        siblings: ["T-2"],
        message: "Use 202",
      });
      for (const id of [first, second]) {
        const messages = (yield* threads.getThreadRecords(id, ["messages"])).messages;
        assert.isTrue(
          messages.some((m) => m.senderThreadId === threadId && m.text.includes("Use 202")),
        );
      }
      const review = Effect.fn("test.review")(function* (specVersion: number) {
        yield* service.execute(child, { type: "ticket_progress", specVersion, completed: [0] });
        yield* service.execute(child, {
          type: "ticket_submit_for_review",
          specVersion,
          summary: "Status test passed",
        });
      });
      yield* review(1);
      const updated = yield* execute({
        type: "spec_update",
        expectedVersion: 1,
        content: "Use HTTP 202",
      });
      assert.equal(updated.spec?.artifactId, board.spec?.artifactId);
      assert.equal(updated.spec?.artifactVersion, 2);
      yield* Effect.flip(
        service.execute(child, { type: "ticket_progress", specVersion: 1, completed: [0] }),
      );
      yield* Effect.flip(
        execute({ type: "ticket_verify", ticketId: "T-1", evidence: "old check", specVersion: 1 }),
      );
      for (let i = 1; i <= 3; i++) {
        yield* review(2);
        const result = yield* execute({
          type: "ticket_update",
          ticketId: "T-1",
          action: "fix",
          message: `Correction ${i}`,
        });
        assert.equal(result.tickets[0]?.status, i === 3 ? "blocked" : "working");
      }
      const final = (yield* threads.getThreadRecords(first, ["messages"])).messages;
      assert.isFalse(final.some((m) => m.text.includes("Correction 3")));
    }).pipe(Effect.provide(layer)),
);

it.effect("lead replies and spec sync reopen submitted work within the fix limit", () =>
  Effect.gen(function* () {
    const { context, execute, finish, service, threads } = yield* setup(true);
    const board = yield* execute({ type: "spec_write", content: "Return 202", tickets: [api] });
    const childId = board.tickets[0]!.childThreadId!;
    const ticketId = "T-1";
    const actions = [
      { type: "ticket_reply", ticketId, message: "Check the body" },
      { type: "ticket_sync_spec", ticketId },
      { type: "ticket_reply", ticketId, message: "Correction 3" },
    ] as const;
    for (const [index, action] of actions.entries()) {
      const child = yield* context(childId);
      yield* service.execute(child, { type: "ticket_message_lead", message: "Checking now" });
      yield* service.execute(child, { type: "ticket_progress", specVersion: 1, completed: [0] });
      yield* service.execute(child, {
        type: "ticket_submit_for_review",
        specVersion: 1,
        summary: "Checked the response",
      });
      yield* finish(childId);
      const result = yield* execute(action);
      const ticket = result.tickets[0]!;
      yield* Effect.flip(execute(verify));
      if (index === 2) {
        assert.equal(ticket.status, "blocked");
        const messages = (yield* threads.getThreadRecords(childId, ["messages"])).messages;
        assert.isFalse(messages.some((m) => m.text.includes("Correction 3")));
      } else {
        assert.equal(ticket.status, "working");
        assert.isUndefined(ticket.submittedRunId);
        assert.isUndefined(ticket.summary);
        assert.isFalse(ticket.checklist[0]?.done);
      }
    }
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "recovers a launch interrupted before binding and only retries an unbound blocker by ID",
  () =>
    Effect.gen(function* () {
      const { execute, lead, service, store, threads } = yield* setup(false);
      const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
      const initial = yield* execute({
        type: "spec_write",
        content: "Invoice alerts",
        tickets: [api, { ...api, title: "UI", target: { projectId } }],
      });
      yield* store.apply(threadId, { type: "resume" });
      yield* store.apply(threadId, { type: "prepare", ticketId: "T-1", specVersion: 1 });
      yield* store.apply(threadId, { type: "spec", content: "API", expectedVersion: 1 });
      const work = yield* ThreadWorkService.ThreadWorkService;
      yield* work.publish(lead, {
        kind: "artifact",
        data: { title: "Spec v2", format: "markdown", body: "API" },
        edit: { artifactId: initial.spec!.artifactId!, expectedVersion: 1 },
      });
      yield* store.apply(threadId, { type: "spec", content: "API and UI", expectedVersion: 2 });
      const synced = yield* execute({ type: "ticket_sync_spec" });
      assert.equal(synced.spec?.publishedSpecVersion, 3);
      assert.equal(synced.spec?.artifactVersion, 3);
      assert.equal(synced.spec?.artifactId, initial.spec?.artifactId);
      yield* store.apply(threadId, { type: "block", ticketId: "T-2", issue: "Missing workspace" });
      const receipt = yield* orchestrator.delegateTask(
        lead.scope,
        { mode: "async", task: api.task, clientRequestId: `${initial.runId}:T-1` },
        { ticket: { ticketId: "T-1", mode: "code" } },
      );
      const resumed = { ...lead, scope: { ...lead.scope, requestNamespace: "new-session" } };
      const board = yield* service.execute(resumed, { type: "ticket_dispatch" });
      assert.equal(board.tickets[0]?.childThreadId, receipt.childThreadId);
      const messages = (yield* threads.getThreadRecords(receipt.childThreadId!, ["messages"]))
        .messages;
      assert.isTrue(messages.some((message) => message.text.includes("API and UI")));
      assert.equal(board.tickets[1]?.status, "blocked");
      assert.lengthOf((yield* threads.getThreadRecords(threadId, ["subagents"])).subagents, 1);
      const retry = execute({ type: "ticket_dispatch", ticketId: "T-2" });
      const [first, second] = yield* Effect.all([retry, retry], { concurrency: "unbounded" });
      assert.isDefined(first.tickets[1]?.childThreadId);
      assert.equal(first.tickets[1]?.childThreadId, second.tickets[1]?.childThreadId);
      assert.lengthOf((yield* threads.getThreadRecords(threadId, ["subagents"])).subagents, 2);
    }).pipe(Effect.provide(layer)),
);

it.effect("reuses a published spec after the board receipt is lost", () =>
  Effect.gen(function* () {
    const { execute, lead, store } = yield* setup(false);
    const work = yield* ThreadWorkService.ThreadWorkService;
    const initial = yield* execute({ type: "spec_write", content: "Invoices", tickets: [api] });
    const artifactId = initial.spec!.artifactId!;
    const content = "Invoice ".repeat(3000);
    yield* store.apply(threadId, { type: "spec", expectedVersion: 1, content });
    yield* work.publish(lead, {
      kind: "artifact",
      data: { title: "Spec v2", format: "markdown", body: content },
      edit: { artifactId, expectedVersion: 1 },
    });
    const recovered = yield* execute({ type: "ticket_sync_spec" });
    assert.equal(recovered.spec?.publishedSpecVersion, 2);
    assert.equal(recovered.spec?.artifactVersion, 2);
    assert.equal(recovered.spec?.artifactId, artifactId);
  }).pipe(Effect.provide(layer)),
);

it.effect("isolated verification requires a clean child HEAD integrated in the lead", () =>
  Effect.gen(function* () {
    const { execute, finish, lead, store, threads } = yield* setup(false);
    const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
    const initial = yield* execute({
      type: "spec_write",
      content: "Isolate the API",
      tickets: [{ ...api, isolation: "worktree" }],
    });
    yield* store.apply(threadId, { type: "resume" });
    const ticketId = "T-1";
    const receipt = yield* orchestrator.delegateTask(
      lead.scope,
      { mode: "async", task: api.task, clientRequestId: `${initial.runId}:T-1` },
      { ticket: { ticketId, mode: "code" } },
    );
    const childThreadId = receipt.childThreadId!;
    const child = yield* threads.getThreadShell(childThreadId);
    assert.isNotNull(child);
    const worktree = "/synthetic/child";
    const identity = { ticketId, specVersion: 1 };
    assert(child.forkedFrom?.type === "node");
    yield* store.apply(threadId, {
      ...identity,
      type: "bind",
      taskId: child.forkedFrom.nodeId,
      childThreadId,
      worktree,
    });
    yield* store.apply(threadId, { ...identity, type: "progress", completed: [0] });
    yield* store.apply(threadId, {
      ...identity,
      type: "submit",
      runId: child.activeRunId!,
      summary: "Ready",
    });
    yield* finish(childThreadId);
    const caller = {
      ...lead,
      threads: {
        ...threads,
        getThreadShell: (id: ThreadId) =>
          threads.getThreadShell(id).pipe(
            Effect.map(
              (shell) =>
                shell && {
                  ...shell,
                  worktreePath: id === threadId ? "/synthetic/lead" : worktree,
                },
            ),
          ),
      },
    };
    let dirty = true;
    let integrated = false;
    const git = yield* GitVcsDriver;
    const service = yield* Tickets.TicketOrchestrationService.pipe(
      Effect.provide(Layer.fresh(Tickets.layer)),
      Effect.provideService(GitVcsDriver, {
        ...git,
        statusDetailsLocal: (cwd, options) => {
          assert.equal(cwd, worktree);
          assert.isTrue(options?.fullStatCheck);
          return Effect.succeed({
            isRepo: true,
            hasOriginRemote: false,
            isDefaultBranch: false,
            branch: "child",
            headSha: "abc123",
            upstreamRef: null,
            hasWorkingTreeChanges: dirty,
            workingTree: { files: [], insertions: 0, deletions: 0 },
            hasUpstream: false,
            aheadCount: 0,
            behindCount: 0,
            aheadOfDefaultCount: 0,
          });
        },
        execute: ({ cwd, args }) => {
          assert.isFalse(dirty);
          assert.equal(cwd, "/synthetic/lead");
          assert.deepEqual(args, ["merge-base", "--is-ancestor", "abc123", "HEAD"]);
          return Effect.succeed({
            exitCode: ChildProcessSpawner.ExitCode(integrated ? 0 : 1),
            stdout: "",
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          });
        },
      }),
    );
    const check = service.execute(caller, verify);
    assert.include((yield* Effect.flip(check)).message, "integration");
    dirty = false;
    assert.include((yield* Effect.flip(check)).message, "integration");
    integrated = true;
    assert.equal((yield* check).tickets[0]?.status, "verified");
  }).pipe(Effect.provide(layer)),
);

it.effect("a Design ticket requires a completed run implementing an approved snapshot", () =>
  Effect.gen(function* () {
    const { context, execute, finish, service, threads } = yield* setup(true);
    const board = yield* execute({
      type: "spec_write",
      content: "Design a status badge",
      tickets: [{ ...api, mode: "design" }],
    });
    const id = board.tickets[0]?.childThreadId;
    assert.isDefined(id, board.tickets[0]?.issue);
    const child = yield* context(id);
    assert.equal(child.caller.design?.mode, "design");
    yield* service.execute(child, { type: "ticket_message_lead", message: "Which color?" });
    yield* service.execute(child, { type: "ticket_progress", specVersion: 1, completed: [0] });
    const denied = yield* Effect.flip(
      service.execute(child, {
        type: "ticket_submit_for_review",
        specVersion: 1,
        summary: "Only a draft",
      }),
    );
    assert.include(denied.message, "implement");
    yield* finish(id);
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      threadId: id,
      commandId: CommandId.make("implement"),
      messageId: MessageId.make("implement"),
      text: "Implement the badge",
      implementDesign: snapshotId,
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
      attachments: [],
    });
    const implementing = yield* context(id);
    const runs = (yield* threads.getThreadRecords(id, ["runs"])).runs;
    assert.deepEqual(runs.at(-1)?.design, { mode: "code", referenceSnapshotId: snapshotId });
    yield* service.execute(implementing, {
      type: "ticket_submit_for_review",
      specVersion: 1,
      summary: "Implemented the badge",
    });
    assert.include((yield* Effect.flip(execute(verify))).message, "Wait");
    yield* finish(id);
    assert.equal((yield* execute(verify)).tickets[0]?.status, "verified");
  }).pipe(Effect.provide(layer)),
);
