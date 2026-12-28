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
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import * as DesignFixtures from "../../testkit/DesignFixtures.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makeTurnItem, turnItemUpdatedEvent } from "../../testkit/PersistenceFixtures.ts";
import { ServerConfig } from "../config.ts";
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
    yield* execute({ type: "spec_write", content: "Return 202", tickets: [api] });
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
