import { assert, it } from "@effect/vitest";
import {
  CommandId,
  type DesignState,
  EnvironmentId,
  EventId,
  MessageId,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type TicketAction,
  type TicketPlan,
  type TicketState,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import { ChildProcessSpawner } from "effect/process";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as RoleFixtures from "../../testkit/RoleFixtures.ts";
import { makeTurnItem, turnItemUpdatedEvent } from "../../testkit/PersistenceFixtures.ts";
import { ServerConfig } from "../config.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadWorkService from "../mcp/ThreadWorkService.ts";
import type { Caller } from "../mcp/threadAccess.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Quiescence from "@t3tools/shared/Quiescence";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderContinuationService from "../orchestration-v2/ProviderContinuationService.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { RoleStore } from "../roles/RoleStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { ticketAccess } from "../mcp/ticketAccess.ts";
import * as TicketStore from "../workflows/TicketStore.ts";
import * as Tickets from "./TicketOrchestrationService.ts";
import { nextChange } from "./TicketDispatch.ts";
import { routableFindings, routeRejections } from "./TicketReviewer.ts";
import { teamReviewers } from "./TicketReviewerRole.ts";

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
  checkIds: ["check"],
  evidence: "Reviewed handler and ran the status test",
  specVersion: 1,
} as const;
const api: TicketPlan = {
  title: "API",
  task: "Add invoice alerts",
  checklist: ["Check status codes"],
  isolation: "shared",
};

const gitStatus = (headSha: string, hasWorkingTreeChanges = false) => ({
  isRepo: true,
  hasOriginRemote: false,
  isDefaultBranch: false,
  branch: "work",
  headSha,
  upstreamRef: null,
  hasWorkingTreeChanges,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasUpstream: false,
  aheadCount: 0,
  behindCount: 0,
  aheadOfDefaultCount: 0,
});
const gitOutput = (exitCode: number, stdout: string) => ({
  exitCode: ChildProcessSpawner.ExitCode(exitCode),
  stdout,
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
});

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
      models: [
        {
          slug: model,
          name: model,
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                options: [
                  { id: "low", label: "Low" },
                  { id: "high", label: "High" },
                ],
              },
              { id: "fastMode", label: "Fast", type: "boolean" },
            ],
          },
        },
      ],
      slashCommands: [],
      skills: [],
      design: { available: true, protection: "enforced" },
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
  const fs = yield* FileSystem.FileSystem;
  const gitDriver = yield* GitVcsDriver;
  const leadPath = yield* fs.makeTempDirectoryScoped({ prefix: "lead-review-" });
  const git = (...args: string[]) =>
    gitDriver.execute({ cwd: leadPath, operation: "test.swarm-lead", args });
  yield* git("init", "-b", "main");
  yield* git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "Initial",
  );
  const leadHead = (yield* git("rev-parse", "HEAD")).stdout.trim();
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projection = yield* ProjectionStoreV2;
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
      threads: {
        ...threads,
        getThreadShell: (shellId: ThreadId) =>
          threads
            .getThreadShell(shellId)
            .pipe(
              Effect.map((shell) =>
                shell && shellId === threadId ? { ...shell, worktreePath: leadPath } : shell,
              ),
            ),
      },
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
  const record = (item: OrchestrationV2TurnItem) =>
    projection.apply(turnItemUpdatedEvent(item.id, item));
  // The test clock stays at zero, so this one check follows every submission.
  const checkedAt = DateTime.makeUnsafe(1000);
  yield* record(
    makeTurnItem(threadId, TurnItemId.make("check"), checkedAt, {
      type: "command_execution",
      runId: lead.caller.activeRunId,
      ordinal: 100,
      input: "vp test",
      output: "ok",
      exitCode: 0,
      swarmCheck: { headSha: leadHead, observedAt: DateTime.formatIso(checkedAt) },
    }),
  );
  const finish = Effect.fn("test.finish")(function* (childId: ThreadId, index = -1) {
    const run = (yield* threads.getThreadRecords(childId, ["runs"])).runs.at(index)!;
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
  const submit = Effect.fn("test.submit")(function* (ticketId: string, specVersion = 1) {
    const board = yield* store.read(threadId);
    const childId = board?.tickets.find(({ id }) => id === ticketId)?.childThreadId;
    assert.isDefined(childId);
    const child = yield* context(childId);
    yield* service.execute(child, { type: "ticket_progress", specVersion, completed: [0] });
    yield* service.execute(child, {
      type: "ticket_submit_for_review",
      specVersion,
      summary: "Status test passed",
    });
    yield* finish(childId);
  });
  const texts = Effect.fn("test.texts")(function* (id: ThreadId) {
    return (yield* threads.getThreadRecords(id, ["messages"])).messages.map(({ text }) => text);
  });
  const resumes = Effect.fn("test.resumes")(function* () {
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
    return runs.flatMap(({ status, userMessageId }) =>
      userMessageId.startsWith("ticket-resume:") ? [status] : [],
    );
  });
  return {
    context,
    execute,
    finish,
    lead,
    leadPath,
    leadHead,
    git,
    record,
    resumes,
    service,
    store,
    submit,
    texts,
    threads,
  };
});

it.effect(
  "only human resume dispatches a paused board and only a verified dependency unlocks its child",
  () =>
    Effect.gen(function* () {
      const { context, execute, finish, lead, leadHead, record, service, store, texts, threads } =
        yield* setup(false);
      const target = { projectId, providerInstanceId: instanceId, model };
      const paused = yield* execute({
        type: "spec_write",
        content: "Use the invoice relay",
        tickets: [
          { ...api, target },
          { ...api, title: "Client", dependsOn: ["T-1"] },
        ],
      });
      assert.isTrue(paused.paused);
      assert.equal(paused.spec?.artifactVersion, 1);
      yield* Effect.flip(execute({ type: "ticket_dispatch" }));
      assert.lengthOf((yield* threads.getThreadRecords(threadId, ["subagents"])).subagents, 0);
      const options = [{ id: "reasoningEffort", value: "low" }];
      const edited = yield* store.apply(threadId, {
        type: "edit",
        ticketId: "T-1",
        planVersion: 1,
        edit: { target: { ...target, options } },
      });
      yield* store.apply(threadId, { type: "resume" }, edited.revision);
      const started = yield* execute({ type: "ticket_dispatch" });
      const childId = started.tickets[0]?.childThreadId;
      assert.isDefined(childId);
      assert.equal(started.tickets[1]?.status, "queued");
      const child = yield* context(childId);
      assert.deepEqual(started.tickets[0]?.target, { ...target, options });
      assert.deepEqual(child.caller.modelSelection.options, options);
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
        threads: { ...lead.threads, delegatedTaskResultPending: () => Effect.succeed(true) },
      };
      assert.include((yield* Effect.flip(service.execute(pending, verify))).message, "Wait");
      const unchecked = yield* Effect.flip(execute({ ...verify, checkIds: ["other"] }));
      assert.include(unchecked.message, "passing Lead checks");
      const confirmedAt = DateTime.makeUnsafe(1100);
      yield* record(
        makeTurnItem(threadId, TurnItemId.make("native-check"), confirmedAt, {
          type: "command_execution",
          runId: lead.caller.activeRunId!,
          ordinal: 101,
          input: "node --test",
          output: "ok",
          swarmCheck: {
            headSha: leadHead,
            observedAt: DateTime.formatIso(confirmedAt),
            confirmedBy: "claude",
          },
        }),
      );
      const verified = yield* execute({ ...verify, checkIds: ["check", "native-check"] });
      assert.equal(verified.tickets[0]?.evidence, verify.evidence);
      assert.equal(verified.tickets[0]?.verification?.headSha, leadHead);
      assert.deepEqual(verified.tickets[0]?.verification?.checks, [
        { itemId: "check", command: "vp test", exitCode: 0, outputTail: "ok" },
        {
          itemId: "native-check",
          command: "node --test",
          exitCode: null,
          confirmedBy: "claude",
          outputTail: "ok",
        },
      ]);
      const unlocked = verified.tickets[1]?.childThreadId;
      assert.isDefined(unlocked);
      assert.include((yield* texts(unlocked))[0] ?? "", "Passed: vp test");
      yield* execute({ type: "ticket_dispatch" });
      assert.lengthOf((yield* threads.getThreadRecords(threadId, ["subagents"])).subagents, 2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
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
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "routes a child question to its lead and fans out the answer, invalidating review on edits",
  () =>
    Effect.gen(function* () {
      const { context, execute, finish, resumes, service, store, texts, threads } =
        yield* setup(true);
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
      const update = { type: "spec_update", expectedVersion: 1, content: "Use HTTP 202" } as const;
      const updated = yield* execute(update);
      assert.equal(updated.spec?.artifactId, board.spec?.artifactId);
      assert.equal(updated.spec?.artifactVersion, 2);
      assert.deepEqual(updated.reconciliation, { fromVersion: 1 });
      assert.deepEqual(yield* execute(update), updated);
      assert.deepEqual(yield* resumes(), ["queued"]);
      yield* Effect.flip(
        service.execute(child, { type: "ticket_progress", specVersion: 1, completed: [0] }),
      );
      for (const action of [verify, { type: "ticket_dispatch" }] as const) {
        const stale = yield* Effect.flip(execute(action));
        assert.include(stale.message, "ticket_reconcile");
      }
      assert.deepEqual(yield* store.read(threadId), updated);
      for (const id of [first, second]) {
        assert.isFalse((yield* texts(id)).some((text) => text.includes(update.content)));
      }
      // Told to wait for the Lead, this child ended its turn, so only the Lead can start it again.
      // Finish both the initial run and the reply queued behind it.
      yield* finish(second, 0);
      yield* finish(second);
      assert.isNull((yield* threads.getThreadShell(second))?.activeRunId);
      const reconciled = yield* execute({
        type: "ticket_reconcile",
        specVersion: 2,
        tickets: [
          { ticketId: "T-1", affected: true, reason: "The status code is fixed now" },
          { ticketId: "T-2", affected: false, reason: "It renders any code" },
        ],
      });
      assert.isUndefined(reconciled.tickets[0]?.submittedRunId);
      assert.deepEqual(yield* resumes(), ["cancelled"]);
      const changed = (yield* texts(first)).filter((text) => text.includes(update.content));
      assert.lengthOf(changed, 1);
      assert.isFalse((yield* texts(second)).some((text) => text.includes(update.content)));
      const resumed = (yield* texts(second)).filter((text) => text.includes("It renders any code"));
      assert.lengthOf(resumed, 1);
      assert.include(resumed[0]!, "specVersion 2");
      assert.isOk((yield* threads.getThreadShell(second))?.activeRunId);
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
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a spec change reopens affected work in dependency order and leaves the rest alone", () =>
  Effect.gen(function* () {
    const { execute, submit, texts } = yield* setup(true);
    const board = yield* execute({
      type: "spec_write",
      content: "Return 202",
      tickets: [
        api,
        { ...api, title: "Client", dependsOn: ["T-1"] },
        { ...api, title: "Docs", dependsOn: ["T-2"] },
        { ...api, title: "Audit log" },
      ],
    });
    const accept = Effect.fn("test.accept")(function* (ticketId: string, specVersion: number) {
      yield* submit(ticketId, specVersion);
      return yield* execute({ ...verify, ticketId, specVersion });
    });
    yield* accept("T-1", 1);
    const client = (yield* accept("T-2", 1)).tickets[1]?.childThreadId;
    assert.isDefined(client);
    yield* accept("T-3", 1);
    yield* execute({ type: "spec_update", expectedVersion: 1, content: "Return 204" });
    const reconciled = yield* execute({
      type: "ticket_reconcile",
      specVersion: 2,
      tickets: [
        { ticketId: "T-1", affected: true, reason: "The status changed" },
        ...["T-2", "T-3", "T-4"].map((ticketId) => ({
          ticketId,
          affected: false,
          reason: "It accepts any status",
        })),
      ],
    });
    const delivered = ({ tickets }: TicketState) => tickets.map(({ rework }) => rework?.sent);
    assert.deepEqual(delivered(reconciled), [true, false, false, undefined]);
    assert.lengthOf(yield* texts(client), 1);
    assert.deepEqual(delivered(yield* accept("T-1", 2)), [undefined, true, false, undefined]);
    assert.include((yield* texts(client))[1] ?? "", "T-1 changed");
    assert.deepEqual(delivered(yield* accept("T-2", 2)), [undefined, undefined, true, undefined]);
    yield* accept("T-3", 2);
    yield* submit("T-4", 1);
    const settled = yield* execute({ ...verify, ticketId: "T-4", specVersion: 2 });
    assert.isTrue(settled.tickets.every(({ status }) => status === "verified"));
    assert.lengthOf(yield* texts(board.tickets[3]!.childThreadId!), 1);
    assert.lengthOf(yield* texts(client), 2);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("overlapping shared tasks take turns, and a cancelled one never starts", () =>
  Effect.gen(function* () {
    const { execute, leadPath, record, store, submit, texts } = yield* setup(true);
    const board = yield* execute({
      type: "spec_write",
      content: "Return 202",
      tickets: [
        { ...api, scope: ["src/api"] },
        { ...api, title: "Client", scope: ["src"] },
        { ...api, title: "Docs", scope: ["docs"] },
        { ...api, title: "Old API", scope: ["src/api/old"] },
      ],
    });
    const started = ({ tickets }: TicketState) =>
      tickets.map(({ childThreadId }) => childThreadId !== undefined);
    assert.deepEqual(started(board), [true, false, true, false]);
    const cancelled = yield* execute({ type: "ticket_cancel", ticketId: "T-4" });
    assert.equal(cancelled.tickets[3]?.status, "cancelled");
    yield* Effect.flip(execute({ type: "ticket_cancel", ticketId: "T-1" }));

    const edit = { task: "Document the alerts for admins" };
    yield* store.apply(threadId, { type: "edit", ticketId: "T-3", planVersion: 1, edit });
    for (let i = 0; i < 2; i++) {
      yield* execute({ type: "ticket_edit", ticketId: "T-3", planVersion: 1, ...edit });
    }
    const docs = yield* texts(board.tickets[2]!.childThreadId!);
    assert.lengthOf(
      docs.filter((text) => text.includes(edit.task)),
      1,
    );

    const worker = board.tickets[0]!.childThreadId!;
    yield* record(
      makeTurnItem(worker, TurnItemId.make("stray-edit"), yield* DateTime.now, {
        type: "file_change",
        fileName: `${leadPath}/docs/api.md`,
      }),
    );
    yield* submit("T-1");
    assert.isTrue(
      (yield* texts(threadId)).some((text) =>
        text.includes("Changed outside its scope: docs/api.md"),
      ),
    );
    assert.deepEqual(started(yield* execute(verify)), [true, true, true, false]);

    // Its new scope reopens the verified task, which now waits for the one that took its place.
    const scope = ["src/api", "src/web"];
    const widened = yield* execute({ type: "ticket_edit", ticketId: "T-1", scope });
    assert.equal(widened.tickets[0]?.status, "working");
    assert.isFalse(widened.tickets[0]?.rework?.sent);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("shows a blocked reviewer attempt until a fresh launch succeeds", () =>
  Effect.gen(function* () {
    const { execute, git, leadPath, record, store, submit, texts } = yield* setup(true);
    const fs = yield* FileSystem.FileSystem;
    const board = yield* execute({
      type: "spec_write",
      content: "Return 202",
      tickets: [{ ...api, scope: ["handler.ts", "status.ts"] }],
    });
    const childId = board.tickets[0]!.childThreadId!;
    const commit = Effect.fn("test.commit")(function* (file: string, text: string) {
      yield* fs.writeFileString(leadPath + "/" + file, text + "\n");
      yield* git("add", "--", file);
      yield* git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-m",
        file,
      );
    });
    yield* store.apply(threadId, { type: "reviewer", reviewer: {} });
    for (const file of ["handler.ts", "status.ts"]) {
      yield* record(
        makeTurnItem(childId, TurnItemId.make(file), yield* DateTime.now, {
          type: "file_change",
          fileName: file,
        }),
      );
      yield* commit(file, "implemented " + file);
    }
    yield* commit("other.ts", "unrelated worker");
    yield* submit("T-1");
    const request = { type: "ticket_review", ticketId: "T-1", specVersion: 1 } as const;
    const dirty = leadPath + "/pending.txt";
    yield* fs.writeFileString(dirty, "Not committed");
    yield* Effect.flip(execute(request));
    assert.equal((yield* store.read(threadId))?.tickets[0]?.reviewIssue, "commit");
    yield* fs.remove(dirty);
    yield* Effect.flip(
      execute({ ...request, target: { providerInstanceId: ProviderInstanceId.make("missing") } }),
    );
    const failed = (yield* store.read(threadId))?.tickets[0];
    assert.equal(failed?.reviewIssue, "unavailable");
    assert.isUndefined(failed?.review);
    yield* Effect.flip(execute(verify));
    const retried = (yield* execute(request)).tickets[0];
    assert.isDefined(retried?.review);
    const prompt = (yield* texts(retried.review.threadId))[0]!;
    assert.include(prompt, "+implemented handler.ts");
    assert.include(prompt, "+implemented status.ts");
    assert.notInclude(prompt, "other.ts");
    assert.isUndefined(retried?.reviewIssue);
    yield* fs.writeFileString(dirty, "Another task is editing");
    yield* Effect.flip(execute(request));
    yield* fs.remove(dirty);
    const resumed = (yield* execute(request)).tickets[0];
    assert.deepEqual(resumed?.review, retried?.review);
    assert.isUndefined(resumed?.reviewIssue);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a board reviewer must pass the exact submission before verification", () =>
  Effect.gen(function* () {
    const { execute, finish, record, store, submit, threads, texts } = yield* setup(true);
    yield* execute({
      type: "spec_write",
      content:
        "Return 202. The board reports independentReviewerRequired=false. Enable before review.",
      tickets: [api],
    });
    const options = [
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: false },
    ];
    const target = { providerInstanceId: instanceId, model, options };
    yield* store.apply(threadId, { type: "reviewer", reviewer: { target } });
    assert.deepEqual((yield* store.read(threadId))?.reviewer?.target, target);
    yield* submit("T-1");
    assert.include((yield* Effect.flip(execute(verify))).message, "ticket_review");
    const answer = Effect.fn("test.answer")(function* (text: string) {
      const request = { type: "ticket_review", ticketId: "T-1", specVersion: 1 } as const;
      const review = (yield* execute(request)).tickets[0]?.review;
      assert.isDefined(review);
      assert.deepEqual((yield* execute(request)).tickets[0]?.review, review);
      const reviewer = yield* threads.getThreadShell(review.threadId);
      assert.deepEqual(reviewer?.modelSelection.options, options);
      assert.equal(reviewer?.runtimeMode, "approval-required");
      assert.equal(reviewer?.interactionMode, "plan");
      assert.isUndefined(reviewer?.lineage.ticket);
      assert.isTrue(reviewer?.lineage.swarmReview);
      const prompt = (yield* texts(review.threadId))[0]!;
      assert.include(prompt, "exit 0");
      assert.include(prompt, "vp test");
      assert.include(prompt, "ticket_progress");
      assert.include(prompt, "Current board at review request: independentReviewerRequired=true");
      assert.include(prompt, "Status test passed");
      assert.include((yield* Effect.flip(execute(verify))).message, "Wait for the reviewer");
      const run = (yield* threads.getThreadRecords(review.threadId, ["runs"])).runs[0]!;
      const itemId = TurnItemId.make(`answer:${review.threadId}`);
      yield* record(
        makeTurnItem(review.threadId, itemId, run.requestedAt, {
          type: "assistant_message",
          runId: run.id,
          messageId: MessageId.make(itemId),
          text,
          streaming: false,
        }),
      );
      yield* finish(review.threadId);
      return review.threadId;
    });
    const unclear = yield* answer("Looks fine to me.");
    assert.include((yield* Effect.flip(execute(verify))).message, "inconclusive");
    yield* TestClock.adjust(1);
    const editor = yield* answer("I corrected the status.\nVERDICT: PASS");
    yield* record(
      makeTurnItem(editor, TurnItemId.make("reviewer-edit"), yield* DateTime.now, {
        type: "file_change",
        fileName: "handler.ts",
      }),
    );
    assert.include((yield* Effect.flip(execute(verify))).message, "reviewer edited a file");
    yield* TestClock.adjust(1);
    yield* answer("The handler still returns 200.\nVERDICT: CHANGES");
    assert.include((yield* Effect.flip(execute(verify))).message, "asked for changes");
    yield* execute({
      type: "ticket_update",
      ticketId: "T-1",
      action: "fix",
      message: "Use status 202.",
    });
    yield* submit("T-1");
    const passed = yield* answer("Every status matches.\nVERDICT: PASS");
    assert.notEqual(passed, unclear);
    const receipt = (yield* execute(verify)).tickets[0]?.verification;
    assert.equal(receipt?.review?.threadId, passed);
    assert.equal(receipt?.review?.verdict, "pass");
    assert.equal(receipt?.review?.summary, "Every status matches.");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a team role reviews with its own model and instructions, apart from its memory", () => {
  const notes: RoleFixtures.Notes = new Map();
  const team = Layer.effect(RoleStore, RoleStore.use(Effect.succeed)).pipe(
    Layer.provide(RoleFixtures.setup(notes)),
  );
  return Effect.gen(function* () {
    const { execute, finish, store, submit, texts, threads } = yield* setup(true);
    const roles = yield* RoleStore;
    const settings = yield* ServerSettingsService;
    const registry = yield* ProviderRegistry;
    const roleId = "night-watch";
    const options = [{ id: "reasoningEffort", value: "high" }];
    const card = {
      ...RoleFixtures.draft(roleId, "Audit every status code."),
      // Its name makes it the reviewer. Its own chat may edit, but the review below may not.
      name: "Night Reviewer",
      permissionMode: "auto" as const,
      modelSelection: { ...selection, options },
    };
    const saved = yield* roles.save({ projectId, role: card, expectedRevision: null });
    notes.set(RoleFixtures.noteKey(projectId, `${roleId}.memory`), "PRIVATE MEMORY");

    const listed = yield* registry.getProviders;
    const standing = (providers: typeof listed, enabled = true) =>
      teamReviewers(
        {
          roles,
          settings: {
            ...settings,
            getSettings: settings.getSettings.pipe(
              Effect.map((value) => ({
                ...value,
                features: { ...value.features, roles: enabled },
              })),
            ),
          },
          providers: Effect.succeed(providers),
          project: () => Effect.succeed(null),
        },
        projectId,
      ).pipe(Effect.map((found) => found?.standing));
    assert.deepEqual(yield* standing(listed), { roleId });
    assert.isUndefined(yield* standing(listed, false));
    // Codex without its Windows sandbox would refuse every review.
    const unsafe = { available: false, detail: "Set up the sandbox." };
    assert.isUndefined(yield* standing(listed.map((item) => ({ ...item, design: unsafe }))));

    yield* execute({ type: "spec_write", content: "Return 202", tickets: [api] });
    yield* store.apply(threadId, { type: "reviewer", reviewer: { roleId } });
    yield* submit("T-1");
    const request = { type: "ticket_review", ticketId: "T-1", specVersion: 1 } as const;
    // The Lead cannot trade the role's model for another one.
    const swapped = { providerInstanceId: ProviderInstanceId.make("missing") };
    const review = (yield* execute({ ...request, target: swapped })).tickets[0]?.review;
    assert.isDefined(review);
    assert.deepEqual(review.role, { id: roleId, name: card.name });
    const reviewer = yield* threads.getThreadShell(review.threadId);
    assert.deepEqual(reviewer?.modelSelection.options, options);
    assert.equal(reviewer?.runtimeMode, "approval-required");
    assert.equal(reviewer?.interactionMode, "plan");
    assert.isTrue(reviewer?.lineage.swarmReview);
    const prompt = (yield* texts(review.threadId))[0]!;
    assert.include(prompt, "Audit every status code.");
    assert.notInclude(prompt, "PRIVATE MEMORY");
    // Its access and the verdict rules come after anything the role says.
    assert.isAbove(prompt.indexOf("End with one verdict line."), prompt.indexOf("Audit every"));

    yield* finish(review.threadId);
    assert.include((yield* Effect.flip(execute(verify))).message, "inconclusive");
    const writer = { ...card, name: "Night Watch" };
    yield* roles.save({ projectId, role: writer, expectedRevision: saved.revision });
    yield* TestClock.adjust(1);
    const refused = yield* Effect.flip(execute(request));
    assert.include(refused.message, "Night Watch is no longer eligible to review this Swarm.");
    assert.equal((yield* store.read(threadId))?.tickets[0]?.reviewIssue, "unavailable");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Tickets.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            TicketStore.layer,
            OrchestratorMcpService.layer,
            ThreadWorkService.layer,
            team,
          ),
        ),
        Layer.provideMerge(base),
      ),
    ),
  );
});

const reviewedTask = Effect.fn("test.reviewedTask")(function* () {
  const test = yield* setup(true);
  const { execute, finish, lead, leadPath, record, store, submit, texts, threads } = test;
  const board = yield* execute({
    type: "spec_write",
    content: "Return 202",
    tickets: [{ ...api, scope: ["src"] }],
  });
  const childId = board.tickets[0]!.childThreadId!;
  yield* store.apply(threadId, { type: "reviewer", reviewer: {} });
  const review = Effect.fn("test.review")(function* (...answers: string[]) {
    const state = yield* execute({ type: "ticket_review", ticketId: "T-1", specVersion: 1 });
    const { threadId: reviewId, taskId } = state.tickets[0]!.review!;
    const run = (yield* threads.getThreadRecords(reviewId, ["runs"])).runs[0]!;
    for (const [index, text] of answers.entries()) {
      const itemId = TurnItemId.make(`answer:${reviewId}:${index}`);
      yield* record(
        makeTurnItem(reviewId, itemId, run.requestedAt, {
          type: "assistant_message",
          runId: run.id,
          ordinal: 100 + index,
          messageId: MessageId.make(itemId),
          text,
          streaming: false,
        }),
      );
    }
    yield* finish(reviewId);
    return taskId;
  });
  // The checked-in scope lets the shared range name this task's files.
  const change = Effect.fn("test.change")(function* (text: string) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(`${leadPath}/src`, { recursive: true });
    yield* fs.writeFileString(`${leadPath}/src/handler.ts`, text);
    yield* test.git("add", "--", "src");
    yield* test.git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "Work",
    );
  });
  const routing = {
    threads: lead.threads,
    store,
    git: yield* GitVcsDriver,
    projects: yield* ProjectStoreV2,
  };
  const ticket = store
    .read(threadId)
    .pipe(Effect.map((state) => state!.tickets.find(({ id }) => id === "T-1")!));
  const fixes = texts(childId).pipe(
    Effect.map((all) => all.filter((text) => text.includes("Fix requested."))),
  );
  yield* change("return 200");
  yield* submit("T-1");
  return { ...test, change, childId, fixes, review, routing, ticket };
});

const rejection = "src/handler.ts:1 still returns 200.\nVERDICT: CHANGES";

it.effect("routes a clear rejection to its worker once and leaves the last round to the Lead", () =>
  Effect.gen(function* () {
    const { change, fixes, review, routing, store, submit, ticket } = yield* reviewedTask();
    const route = (taskId: Parameters<typeof routeRejections>[2][number]) =>
      routeRejections(routing, threadId, [taskId]);
    const first = yield* review(rejection);
    // The worker got the message, but the server stopped before the board recorded it.
    const interrupted = {
      ...routing,
      store: {
        ...store,
        apply: (...args: Parameters<typeof store.apply>) =>
          args[1].type === "reworked" ? Effect.die("stopped") : store.apply(...args),
      },
    };
    assert.deepEqual(yield* routeRejections(interrupted, threadId, [first]), []);
    assert.isFalse((yield* ticket).rework?.sent);
    yield* store.apply(threadId, { type: "message", ticketId: "T-1", from: "lead", text: "Note" });
    assert.deepEqual(yield* route(first), [first]);
    assert.deepEqual(yield* route(first), [first]);
    assert.lengthOf(yield* fixes, 1);
    const routed = yield* ticket;
    assert.equal(routed.status, "working");
    assert.equal(routed.fixes, 1);
    assert.isTrue(routed.rework?.sent);
    assert.isUndefined(routed.review);

    yield* change("return 201");
    yield* submit("T-1");
    const second = yield* review(rejection);
    assert.deepEqual(yield* route(first), []);
    assert.deepEqual(yield* route(second), [second]);
    yield* change("return 203");
    yield* submit("T-1");
    const third = yield* review(rejection);
    assert.deepEqual(yield* route(third), []);
    const exhausted = yield* ticket;
    assert.equal(exhausted.status, "reviewing");
    assert.equal(exhausted.review?.verdict, "changes_requested");
    assert.lengthOf(yield* fixes, 2);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("resends a refused rejection under a new ID only when the Lead dispatches it", () =>
  Effect.gen(function* () {
    const { childId, execute, review, routing, store, texts, ticket } = yield* reviewedTask();
    const events = yield* EventSink.EventSinkV2;
    const { threads } = routing;
    const refusing: typeof threads = {
      ...threads,
      sendToThread: (input) =>
        events
          .commitRejectedCommand({
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: "message.dispatch",
            rejectedAt: DateTime.makeUnsafe(0),
            error: "Refused",
          })
          .pipe(Effect.orDie, Effect.andThen(threads.sendToThread(input))),
    };
    const taskId = yield* review(rejection);
    assert.deepEqual(
      yield* routeRejections({ ...routing, threads: refusing }, threadId, [taskId]),
      [],
    );
    const refused = (yield* store.read(threadId))!;
    assert.isFalse((yield* ticket).rework?.sent);
    assert.include(refused.messages.at(-1)?.text, "Call ticket_dispatch for T-1");
    assert.deepEqual(yield* routeRejections(routing, threadId, [taskId]), []);

    yield* execute({ type: "ticket_dispatch", ticketId: "T-1" });
    const sent = (yield* texts(childId)).filter((text) => text.includes("still returns 200"));
    assert.lengthOf(sent, 1);
    assert.include(sent[0], "<reviewer_findings>");
    assert.isTrue((yield* ticket).rework?.sent);
    // A crash that hid this delivery finds it again instead of sending a third one.
    const settled = yield* nextChange(threads, refused, yield* ticket);
    assert.isTrue(settled.delivered);
    assert.match(settled.clientRequestId, /:retry-1$/);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE orchestration_command_receipts RENAME TO unavailable_receipts`;
    const unreadable = yield* Effect.exit(nextChange(threads, refused, yield* ticket)).pipe(
      Effect.ensuring(
        sql`ALTER TABLE unavailable_receipts RENAME TO orchestration_command_receipts`.pipe(
          Effect.orDie,
        ),
      ),
    );
    assert.equal(unreadable._tag, "Failure");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it("routes only definite findings that stay inside the declared scope", () => {
  const cited = "src/handler.ts:1 returns 200";
  for (const text of [
    cited,
    "- **src/handler.ts:4** - returns 200.\n\n2. `src/a.ts` (lines 4-7): returns 200",
    "src/handler.ts:L4 returns 200, unlike `src/routes.ts`.",
  ]) {
    assert.isTrue(routableFindings(["src"], text), text);
    assert.isFalse(routableFindings(undefined, text), text);
  }
  for (const text of [
    "`docs/api.md`:4 is outdated",
    "**docs/api.md**:4 is outdated",
    "docs/api.md:L4 is outdated",
    "docs/api.md (line 4) is outdated",
    "Dockerfile:3 uses an old image",
    "src/../docs/api.md:4 is outdated",
    `${cited}, and docs/api.md still says so.`,
    `${cited}, and docs\\api.md still says so.`,
    `${cited}, and the Dockerfile exposes it.`,
    `${cited}\nI can't tell which status the spec wants. The Lead must decide.`,
    `${cited}, but I can't tell which status the spec wants.`,
    `${cited}\nThe client needs the same change.`,
    `${cited}\n[4000 of 9000 characters shown. Read the reviewer thread for the rest.]`,
  ]) {
    assert.isFalse(routableFindings(["src"], text), text);
  }
});

it.effect.each([
  ["a pass", "Every status matches.\nVERDICT: PASS", undefined],
  ["an unclear verdict", "The handler might be wrong.", undefined],
  ["a rejection without findings", "VERDICT: CHANGES", undefined],
  ["findings outside the scope", "docs/api.md:4 is outdated.\nVERDICT: CHANGES", undefined],
  ["a moved commit", rejection, "commit"],
  ["an uncommitted edit", rejection, "edit"],
  ["a changed spec", rejection, "spec"],
  ["a reviewer turned off", rejection, "reviewer"],
  ["a stopped Lead", rejection, "stop"],
  ["findings split across messages", rejection, "split"],
  ["a fix that has to wait for overlapping work", rejection, "hold"],
] as const)("leaves %s to the Lead", ([, text, interfere]) =>
  Effect.gen(function* () {
    const { change, fixes, leadPath, review, routing, store, ticket } = yield* reviewedTask();
    const earlier = "src/routes.ts:2 drops the header.";
    const taskId = yield* interfere === "split" ? review(earlier, text) : review(text);
    const fs = yield* FileSystem.FileSystem;
    if (interfere === "commit") yield* change("return 204");
    if (interfere === "edit") yield* fs.writeFileString(`${leadPath}/src/handler.ts`, "Edited");
    if (interfere === "spec") {
      yield* store.apply(threadId, { type: "spec", content: "Return 204", expectedVersion: 1 });
    }
    if (interfere === "reviewer") {
      yield* store.apply(threadId, { type: "reviewer", reviewer: null });
    }
    const { threads } = routing;
    const stopped = {
      ...threads,
      getThreadShell: (id: ThreadId) =>
        threads
          .getThreadShell(id)
          .pipe(
            Effect.map((shell) =>
              shell && id === threadId
                ? { ...shell, status: "interrupted" as const, activeRunId: null }
                : shell,
            ),
          ),
    };
    const overlap = (board: TicketState): TicketState => ({
      ...board,
      tickets: [...board.tickets, { ...board.tickets[0]!, id: "T-2", status: "working" }],
    });
    const held: typeof store = {
      ...store,
      read: (id) => store.read(id).pipe(Effect.map((board) => board && overlap(board))),
      apply: (...args) => store.apply(...args).pipe(Effect.map(overlap)),
    };
    const used = {
      ...routing,
      ...(interfere === "stop" && { threads: stopped }),
      ...(interfere === "hold" && { store: held }),
    };
    assert.deepEqual(yield* routeRejections(used, threadId, [taskId]), []);
    const kept = yield* ticket;
    assert.equal(kept.status, "reviewing");
    assert.equal(kept.fixes, 0);
    if (interfere === "split") assert.include(kept.review?.summary, earlier);
    assert.lengthOf(yield* fixes, 0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a routed rejection does not wake the Lead, and a pass still does", () =>
  Effect.gen(function* () {
    const { change, fixes, lead, review, submit, texts, threads } = yield* reviewedTask();
    const projection = yield* ProjectionStoreV2;
    type Request = ProviderContinuationRequests.ProviderContinuationRequest;
    const queue = yield* Queue.unbounded<Request>();
    const taken = yield* Queue.unbounded<void>();
    const background = Quiescence.makeController();
    // The base layer already built this worker with a queue that never delivers.
    yield* Layer.build(
      Layer.fresh(ProviderContinuationService.layer).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(Quiescence.Quiescence, background.tracker),
            Layer.succeed(ThreadManagement.ThreadManagementService, lead.threads),
            Layer.succeed(ProviderContinuationRequests.ProviderContinuationRequests, {
              offer: (request) => Queue.offer(queue, request).pipe(Effect.asVoid),
              take: Queue.take(queue).pipe(
                Effect.map((request) => ({
                  request,
                  release: () => void Queue.offerUnsafe(taken, undefined),
                })),
              ),
            }),
          ),
        ),
      ),
    );
    const target = { threadId, providerThreadId: ProviderThreadId.make("lead-provider"), driver };
    const deliver = Effect.fn("test.deliver")(function* (text: string, generation: number) {
      const taskId = yield* review(text);
      const records = yield* threads.getThreadRecords(threadId, ["runs", "subagents"]);
      const run = records.runs.find(({ id }) => id === lead.caller.activeRunId)!;
      const task = records.subagents.find(({ id }) => id === taskId)!;
      const messageId = MessageId.make(`wake-${generation}`);
      yield* projection.apply({
        type: "run.updated",
        id: EventId.make(`cohort-${generation}`),
        threadId,
        occurredAt: run.requestedAt,
        payload: {
          ...run,
          delegatedCompletion: {
            disposition: "open",
            nextGeneration: generation + 1,
            delivery: { generation, messageId, taskIds: [taskId] },
          },
        },
      });
      yield* projection.apply({
        type: "subagent.updated",
        id: EventId.make(`claimed-${generation}`),
        threadId,
        occurredAt: run.requestedAt,
        payload: { ...task, completionDelivery: { state: "claimed", observedByRunId: null } },
      });
      yield* Queue.offer(queue, {
        ...target,
        detail: null,
        delivery: "message_text",
        delegatedCompletion: { parentRunId: run.id, generation, messageId },
      });
      // The queue releases a request once its handler starts, so wait for the handler too.
      yield* Queue.take(taken);
      yield* background.awaitIdle;
      const after = yield* threads.getThreadRecords(threadId, ["messages", "subagents"]);
      return {
        woken: after.messages.some(({ id }) => id === messageId),
        delivery: after.subagents.find(({ id }) => id === taskId)?.completionDelivery?.state,
      };
    });
    assert.deepEqual(yield* deliver(rejection, 1), { woken: false, delivery: "disposed" });
    assert.lengthOf(yield* fixes, 1);
    assert.isFalse((yield* texts(threadId)).some((text) => text.includes("still returns 200")));
    yield* change("return 202");
    yield* submit("T-1");
    const passed = yield* deliver("Every status matches.\nVERDICT: PASS", 2);
    assert.isTrue(passed.woken);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "a closed Swarm takes no late work and wakes nobody, and the next one starts at once",
  () =>
    Effect.gen(function* () {
      const { childId, context, execute, fixes, lead, review, routing, service, store, texts } =
        yield* reviewedTask();
      const projections = yield* ProjectionStoreV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const taskId = yield* review(rejection);
      const { runId } = (yield* store.read(threadId))!;
      const closed = yield* store.apply(threadId, { type: "close", runId });
      const told = yield* texts(threadId);

      // Handled means the Lead's wake for this verdict is dropped.
      assert.deepEqual(yield* routeRejections(routing, threadId, [taskId]), [taskId]);
      assert.lengthOf(yield* fixes, 0);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("late"),
        threadId: childId,
        messageId: MessageId.make("late"),
        text: "One more thing",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      assert.isUndefined(yield* ticketAccess(projections, store, childId, instanceId, false));
      const worker = yield* context(childId);
      for (const action of [
        { type: "ticket_progress", specVersion: 1, completed: [0] },
        { type: "ticket_message_lead", message: "Late" },
        { type: "ticket_submit_for_review", specVersion: 1, summary: "Late" },
      ] satisfies TicketAction[]) {
        assert.include((yield* Effect.flip(service.execute(worker, action))).message, "closed");
      }
      for (const action of [
        { type: "ticket_create", ticket: api },
        { type: "ticket_dispatch" },
        { type: "spec_update", content: "Return 204", expectedVersion: 1 },
      ] satisfies TicketAction[]) {
        assert.include((yield* Effect.flip(service.execute(lead, action))).message, "closed");
      }
      assert.deepEqual(yield* store.read(threadId), closed);
      assert.deepEqual(yield* texts(threadId), told);

      yield* store.start({ threadId, projectId, runId: RunId.make("next"), autoDispatch: true });
      const next = yield* execute({ type: "spec_write", content: "Export", tickets: [api] });
      assert.equal(next.spec?.version, 2);
      assert.deepEqual(
        next.tickets.map(({ id, status }) => [id, status]),
        [["T-2", "working"]],
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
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
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "recovers a launch interrupted before binding and only retries an unbound blocker by ID",
  () =>
    Effect.gen(function* () {
      const { execute, lead, service, store, texts, threads } = yield* setup(false);
      const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
      const initial = yield* execute({
        type: "spec_write",
        content: "Invoice alerts",
        tickets: [api, { ...api, title: "UI", target: { projectId } }],
      });
      yield* store.apply(threadId, { type: "resume" });
      yield* store.apply(threadId, { type: "block", ticketId: "T-2", issue: "Missing workspace" });
      yield* store.apply(threadId, { type: "prepare", ticketId: "T-1", specVersion: 1 });
      const receipt = yield* orchestrator.delegateTask(
        lead.scope,
        { mode: "async", task: api.task, clientRequestId: `${initial.runId}:T-1` },
        { ticket: { ticketId: "T-1", mode: "code" } },
      );
      yield* store.apply(threadId, { type: "spec", content: "API", expectedVersion: 1 });
      const work = yield* ThreadWorkService.ThreadWorkService;
      yield* work.publish(lead, {
        kind: "artifact",
        data: { title: "Spec v2", format: "markdown", body: "API" },
        edit: { artifactId: initial.spec!.artifactId!, expectedVersion: 1 },
      });
      yield* store.apply(threadId, { type: "spec", content: "API and UI", expectedVersion: 2 });
      const stale = yield* Effect.flip(execute({ type: "ticket_sync_spec" }));
      assert.include(stale.message, "ticket_reconcile");
      const synced = yield* store.read(threadId);
      assert.equal(synced?.spec?.publishedSpecVersion, 3);
      assert.equal(synced?.spec?.artifactVersion, 3);
      assert.equal(synced?.spec?.artifactId, initial.spec?.artifactId);
      const launched = yield* Effect.flip(execute({ type: "ticket_cancel", ticketId: "T-1" }));
      assert.include(launched.message, "already starting");
      const moved = yield* Effect.flip(
        execute({ type: "ticket_edit", ticketId: "T-1", isolation: "worktree" }),
      );
      assert.match(moved.message, /already start/);
      const resumed = { ...lead, scope: { ...lead.scope, requestNamespace: "new-session" } };
      yield* service.execute(resumed, {
        type: "ticket_reconcile",
        specVersion: 3,
        tickets: [
          { ticketId: "T-1", affected: true, reason: "It covers the UI too" },
          { ticketId: "T-2", affected: false, reason: "Its brief still holds" },
        ],
      });
      const board = yield* service.execute(resumed, { type: "ticket_dispatch" });
      assert.equal(board.tickets[0]?.childThreadId, receipt.childThreadId);
      assert.isTrue(board.tickets[0]?.rework?.sent);
      const changes = (yield* texts(receipt.childThreadId!)).filter((text) =>
        text.includes("API and UI"),
      );
      assert.lengthOf(changes, 1);
      assert.equal(board.tickets[1]?.status, "blocked");
      assert.lengthOf((yield* threads.getThreadRecords(threadId, ["subagents"])).subagents, 1);
      const retry = execute({ type: "ticket_dispatch", ticketId: "T-2" });
      const [first, second] = yield* Effect.all([retry, retry], { concurrency: "unbounded" });
      assert.isDefined(first.tickets[1]?.childThreadId);
      assert.equal(first.tickets[1]?.childThreadId, second.tickets[1]?.childThreadId);
      assert.lengthOf((yield* threads.getThreadRecords(threadId, ["subagents"])).subagents, 2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("reuses a published spec after its receipt is lost and stays paused until resumed", () =>
  Effect.gen(function* () {
    const { execute, lead, store, texts } = yield* setup(false);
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
    const recovered = yield* execute({ type: "spec_update", expectedVersion: 1, content });
    assert.equal(recovered.spec?.version, 2);
    assert.equal(recovered.spec?.publishedSpecVersion, 2);
    assert.equal(recovered.spec?.artifactVersion, 2);
    assert.equal(recovered.spec?.artifactId, artifactId);
    const edit = { task: "Add invoice totals" };
    const reconciled = yield* execute({
      type: "ticket_reconcile",
      specVersion: 2,
      tickets: [{ ticketId: "T-1", affected: true, reason: "Totals are new", edit }],
    });
    assert.isTrue(reconciled.paused);
    assert.isUndefined(reconciled.tickets[0]?.childThreadId);
    yield* store.apply(threadId, { type: "resume" });
    const childId = (yield* execute({ type: "ticket_dispatch" })).tickets[0]?.childThreadId;
    assert.isDefined(childId);
    assert.include((yield* texts(childId))[0] ?? "", edit.task);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("publishes a spec when its Knowledge copy fails and retries on the next Lead call", () =>
  Effect.gen(function* () {
    const { execute } = yield* setup(false);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig;
    const vaults = path.join(stateDir, "knowledge-vaults");
    yield* fs.writeFileString(vaults, "Blocks the vault folder");
    const written = yield* execute({ type: "spec_write", content: "Invoices", tickets: [api] });
    assert.equal(written.spec?.publishedSpecVersion, 1);
    assert.equal(written.spec?.artifactVersion, 1);
    yield* fs.remove(vaults);
    yield* execute({ type: "ticket_create", ticket: { ...api, title: "Client" } });
    const specs = (yield* fs.readDirectory(vaults, { recursive: true })).filter((name) =>
      name.endsWith(".md"),
    );
    assert.lengthOf(specs, 1);
    assert.match(specs[0]!, /swarm[/\\][a-f0-9]{12}[/\\]spec-v1\.md$/);
    assert.include(yield* fs.readFileString(path.join(vaults, specs[0]!)), "cq-spec-version: 1");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("isolated verification requires a clean child HEAD integrated in the lead", () =>
  Effect.gen(function* () {
    const { execute, finish, lead, leadHead, leadPath, store, threads } = yield* setup(false);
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
          threads
            .getThreadShell(id)
            .pipe(
              Effect.map(
                (shell) =>
                  shell && { ...shell, worktreePath: id === threadId ? leadPath : worktree },
              ),
            ),
      },
    };
    let dirty = true;
    let integrated = false;
    let mergeChecks = 0;
    let leadMovesAfter = Infinity;
    const git = yield* GitVcsDriver;
    const service = yield* Tickets.TicketOrchestrationService.pipe(
      Effect.provide(Layer.fresh(Tickets.layer)),
      Effect.provideService(GitVcsDriver, {
        ...git,
        statusDetailsLocal: (cwd, options) => {
          assert.include([worktree, leadPath], cwd);
          assert.isTrue(options?.fullStatCheck);
          return Effect.succeed(
            cwd === worktree
              ? gitStatus("def456", dirty)
              : gitStatus(mergeChecks > leadMovesAfter ? "moved" : leadHead),
          );
        },
        execute: ({ cwd, args }) => {
          assert.isFalse(dirty);
          assert.equal(cwd, leadPath);
          assert.deepEqual(args, ["merge-base", "--is-ancestor", "def456", "HEAD"]);
          mergeChecks++;
          return Effect.succeed(gitOutput(integrated ? 0 : 1, ""));
        },
      }),
    );
    const check = service.execute(caller, verify);
    assert.include((yield* Effect.flip(check)).message, "integration");
    dirty = false;
    assert.include((yield* Effect.flip(check)).message, "integration");
    integrated = true;
    // The evidence still sees the checked commit. The Lead moves before the result is recorded.
    leadMovesAfter = mergeChecks + 1;
    assert.include((yield* Effect.flip(check)).message, "changed during verification");
    assert.equal((yield* store.read(threadId))?.tickets[0]?.status, "reviewing");
    leadMovesAfter = Infinity;
    const verified = (yield* check).tickets[0];
    assert.equal(verified?.status, "verified");
    assert.equal(verified?.verification?.headSha, leadHead);
  }).pipe(Effect.scoped, Effect.provide(layer)),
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
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a chat a person allows can revise the shared spec and nothing else", () =>
  Effect.gen(function* () {
    const { context, execute, service, store, texts, threads } = yield* setup(false);
    const projections = yield* ProjectionStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const product = ThreadId.make("product");
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("create-product"),
      threadId: product,
      projectId,
      title: "Product & QA",
      modelSelection: selection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("start-product"),
      threadId: product,
      messageId: MessageId.make("product-request"),
      text: "Tighten the spec",
      attachments: [],
      modelSelection: selection,
      dispatchMode: { type: "start_immediately" },
    });
    const access = () => ticketAccess(projections, store, product, instanceId, false);
    const base = yield* context(product);
    const editor = {
      ...base,
      scope: {
        ...base.scope,
        capabilities: new Set(["orchestration", "ticket-spec"]),
        thread: { ...base.scope.thread, subagent: false },
      },
    } satisfies Caller;
    const revise = (content: string, expectedVersion: number) =>
      service.execute(editor, { type: "spec_update", content, expectedVersion });

    yield* execute({ type: "spec_write", content: "Add alerts", tickets: [api] });
    assert.isUndefined(yield* access());
    yield* Effect.flip(revise("Mine now", 1));
    yield* store.specAccess(threadId, product, true);
    assert.equal(yield* access(), "ticket-spec");

    // The Lead refuses the first notice. The same call must still be able to tell it later.
    const refused = {
      ...editor,
      threads: {
        ...editor.threads,
        sendToThread: (input) =>
          orchestrator
            .dispatch({
              type: "message.dispatch",
              commandId: input.commandId,
              threadId: input.threadId,
              messageId: input.messageId,
              text: input.text,
              attachments: [],
              dispatchMode: { type: "steer_active", targetRunId: RunId.make("missing") },
              createdBy: "agent",
              creationSource: "mcp",
            })
            .pipe(Effect.ignore, Effect.andThen(threads.sendToThread(input))),
      },
    } satisfies Caller;
    yield* Effect.flip(
      service.execute(refused, {
        type: "spec_update",
        content: "Add alerts and a digest",
        expectedVersion: 1,
      }),
    );
    const revised = yield* revise("Add alerts and a digest", 1);
    assert.equal(revised.threadId, threadId);
    assert.equal(revised.spec?.version, 2);
    assert.isTrue(revised.paused);
    assert.deepEqual(yield* revise("Add alerts and a digest", 1), revised);
    const told = (yield* texts(threadId)).filter((text) => text.includes("lets edit this spec"));
    assert.lengthOf(told, 1);
    assert.include(told[0]!, "ticket_reconcile");
    yield* Effect.flip(revise("Written from an old copy", 1));
    assert.equal((yield* service.read(editor, { view: "spec" })).specVersion, 2);

    for (const action of [
      { type: "ticket_dispatch" },
      { type: "ticket_create", ticket: api },
      { type: "ticket_cancel", ticketId: "T-1" },
      { type: "ticket_message_lead", message: "Forged" },
      { ...verify, specVersion: 2 },
    ] satisfies TicketAction[]) {
      yield* Effect.flip(service.execute(editor, action));
    }
    assert.lengthOf((yield* threads.getThreadRecords(threadId, ["subagents"])).subagents, 0);

    yield* store.specAccess(threadId, product, false);
    assert.isUndefined(yield* access());
    yield* Effect.flip(revise("After access ended", 2));
    yield* Effect.flip(service.read(editor, { view: "spec" }));
    assert.equal((yield* store.read(threadId))?.spec?.version, 2);

    // Repeating the first spec of a later Swarm is still the same edit, not a conflict.
    yield* execute({ type: "ticket_cancel", ticketId: "T-1" });
    yield* store.start({ threadId, projectId, runId: RunId.make("later"), autoDispatch: false });
    yield* store.specAccess(threadId, product, true);
    const write = { type: "spec_write", content: "Export invoices", tickets: [api] } as const;
    const written = yield* service.execute(editor, write);
    assert.equal(written.spec?.version, 3);
    assert.deepEqual(yield* service.execute(editor, write), written);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("a finished Swarm's worker and reviewer cannot touch the chat's next Swarm", () =>
  Effect.gen(function* () {
    const { context, execute, service, store, submit, texts, threads } = yield* setup(true);
    const projections = yield* ProjectionStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const git = yield* GitVcsDriver;
    const projects = yield* ProjectStoreV2;
    const first = yield* execute({ type: "spec_write", content: "Add alerts", tickets: [api] });
    const former = first.tickets[0]!.childThreadId!;
    yield* submit("T-1");
    yield* execute(verify);

    const runId = RunId.make("later");
    yield* store.start({ threadId, projectId, runId, autoDispatch: true });
    const next = yield* execute({
      type: "spec_write",
      content: "Export invoices",
      tickets: [
        { ...api, title: "Export" },
        { ...api, title: "Download", dependsOn: ["T-2"] },
      ],
    });
    assert.deepEqual(
      next.tickets.map(({ id, status }) => [id, status]),
      [
        ["T-2", "working"],
        ["T-3", "queued"],
      ],
    );
    assert.notEqual(next.tickets[0]?.childThreadId, former);
    assert.notEqual(next.spec?.artifactId, first.spec?.artifactId);
    assert.equal(next.spec?.publishedSpecVersion, 2);

    // A late message wakes the old worker, which then reports with either version.
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("late"),
      threadId: former,
      messageId: MessageId.make("late"),
      text: "One more thing",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
    });
    assert.isUndefined(yield* ticketAccess(projections, store, former, instanceId, false));
    const stale = yield* context(former);
    assert.isNotNull(stale.caller.activeRunId);
    const told = yield* texts(threadId);
    for (const specVersion of [1, 2]) {
      yield* Effect.flip(
        service.execute(stale, { type: "ticket_progress", specVersion, completed: [0] }),
      );
      yield* Effect.flip(
        service.execute(stale, { type: "ticket_submit_for_review", specVersion, summary: "Late" }),
      );
    }
    yield* Effect.flip(service.execute(stale, { type: "ticket_message_lead", message: "Late" }));
    yield* Effect.flip(service.read(stale, { view: "tasks" }));
    const routed = yield* routeRejections({ threads, store, git, projects }, threadId, [
      first.tickets[0]!.taskId!,
    ]);
    assert.lengthOf(routed, 0);
    yield* Effect.flip(execute(verify));
    assert.deepEqual(yield* store.read(threadId), next);
    assert.deepEqual(yield* texts(threadId), told);

    // The earlier worker does not count as a launch of the new, unstarted task.
    yield* execute({ type: "ticket_cancel", ticketId: "T-3" });
    yield* submit("T-2", 2);
    const done = yield* execute({ ...verify, ticketId: "T-2", specVersion: 2 });
    assert.deepEqual(
      done.tickets.map(({ status }) => status),
      ["verified", "cancelled"],
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
