import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, McpServer, Tool } from "effect/ai";

import * as DesignFixtures from "../../../../testkit/DesignFixtures.ts";
import * as DesignMemory from "../../../../testkit/DesignMemory.ts";
import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { makeRun, runEvent, threadCreatedEvent } from "../../../../testkit/PersistenceFixtures.ts";
import * as RoleFixtures from "../../../../testkit/RoleFixtures.ts";
import * as DesignSandbox from "../../../design/DesignSandbox.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../../../orchestration-v2/ThreadViewers.ts";
import * as PreviewVersionsTestkit from "../../../preview/PreviewVersions.testkit.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import { RoleStore } from "../../../roles/RoleStore.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as ToolGuide from "../../ToolGuide.ts";
import { DesignToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:design");
const runId = RunId.make("run:design");
const shell = McpToolAccessTestkit.liveThreadShell(threadId, { activeRunId: runId });
const { projectId } = shell;
const { thread } = McpToolAccessTestkit.idleThreadProjection(shell);

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:design"),
  requestNamespace: "session:design",
  thread: {
    threadId,
    providerSessionId: "session:design",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration", "design"]),
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "design", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "design", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const run = (
  design: OrchestrationV2Run["design"],
  status: OrchestrationV2Run["status"] = "running",
): OrchestrationV2Run => ({
  ...makeRun(threadId, runId, shell.createdAt, {
    providerInstanceId: shell.providerInstanceId,
    modelSelection: shell.modelSelection,
    userMessageId: MessageId.make("message:design"),
    status,
    startedAt: shell.createdAt,
  }),
  design,
});

const layerServer = (input: {
  /** Absent for the real store. */
  readonly memory?: DesignMemory.DesignMemory;
  readonly commands?: Array<OrchestrationV2Command>;
  readonly wrapThreads?: Partial<ThreadManagement.ThreadManagementService["Service"]>;
  readonly teamOff?: boolean;
  /** The chat that delegated this one. */
  readonly parentId?: ThreadId;
}) => {
  const { parentId } = input;
  const delegated = Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_object('lineage', json_object(
        'parentThreadId', ${parentId ?? null}, 'relationshipToParent', 'subagent'
      ))
      WHERE thread_id = ${threadId}
    `,
  );
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    name: "mcp-design",
    ...(input.teamOff ? { settings: { features: { roles: false } } } : {}),
  });
  const layerThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        dispatch: (command) => {
          input.commands?.push(command as OrchestrationV2Command);
          return Effect.succeed({ sequence: 1 } as never);
        },
        ...input.wrapThreads,
      }),
    ),
  ).pipe(Layer.provide(layerBase));
  const layerSupport = Layer.mergeAll(
    layerBase,
    layerThreads,
    input.memory === undefined
      ? DesignFixtures.layerPictures.pipe(
          Layer.provideMerge(DesignSandbox.layer),
          Layer.provide(layerBase),
        )
      : DesignMemory.layer(input.memory, {
          inspect: (id, operation) => {
            expect(id).toBe(threadId);
            return Effect.succeed({ operation, lines: ["src"], truncated: false });
          },
        }),
    PreviewVersionsTestkit.layerEmpty(),
    DocumentText.layer.pipe(Layer.provide(layerBase)),
    // Keeps the team in its own database, which only the store sees.
    Layer.effect(RoleStore, RoleStore).pipe(
      Layer.provide(
        RoleFixtures.setup(
          new Map(),
          { projectId, threadIds: [threadId, ...(parentId ? [parentId] : [])] },
          parentId ? { beforeStore: delegated } : {},
        ),
      ),
    ),
    ThreadViewers.layer,
    FetchHttpClient.layer,
  );
  return Layer.mergeAll(
    McpHttpServer.layerDesignToolkit,
    McpHttpServer.layerOrchestratorToolkit,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(ToolGuide.ToolGuideLive),
    Layer.provideMerge(layerSupport),
  );
};

const call = Effect.fn("call")(function* (name: string, args: object = {}, invocation = scope) {
  const server = yield* McpServer.McpServer;
  return yield* server
    .callTool({ name, arguments: { ...args } })
    .pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.provideService(McpSchema.McpServerClient, client),
    );
});

const textOf = (result: McpSchema.CallToolResult) =>
  result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");

const seed = (design: OrchestrationV2Run["design"], pill: "design" | "code") =>
  Effect.gen(function* () {
    const { write } = yield* EventSink.EventSinkV2;
    yield* write({
      events: [
        threadCreatedEvent("seed:thread", { ...thread, design: { mode: pill } }),
        runEvent("seed:run", "run.created", run(design)),
      ],
    });
  });

const movePill = (mode: "design" | "code") =>
  Effect.flatMap(EventSink.EventSinkV2, ({ write }) =>
    write({
      events: [
        {
          id: EventId.make(`pill:${mode}`),
          type: "thread.tags-updated",
          threadId,
          occurredAt: shell.createdAt,
          payload: { ...thread, design: { mode } },
        },
      ],
    }),
  );

const delegate = call("delegate_task", { task: "Edit src/app.ts", mode: "async" });

it.effect("only the live Design caller can inspect its own workspace", () =>
  Effect.gen(function* () {
    yield* seed({ mode: "design" }, "design");
    yield* movePill("code");
    const input = { operation: "list_root" };
    expect((yield* call("design_inspect", input)).structuredContent).toEqual({
      operation: "list_root",
      lines: ["src"],
      truncated: false,
    });
    const rejected = (args: object, invocation = scope) =>
      call("design_inspect", args, invocation).pipe(
        Effect.match({
          onFailure: Schema.is(McpSchema.InvalidParams),
          onSuccess: (result) => result.isError === true,
        }),
      );
    for (const invocation of [
      { ...scope, capabilities: new Set(["design"] as const) },
      { ...scope, capabilities: new Set(["orchestration"] as const) },
      { ...scope, thread: undefined },
      {
        ...scope,
        thread: { ...scope.thread!, providerInstanceId: ProviderInstanceId.make("other") },
      },
      { ...scope, thread: { ...scope.thread!, subagent: true } },
    ]) {
      expect(yield* rejected(input, invocation)).toBe(true);
    }
    expect(yield* rejected({ operation: "git push" })).toBe(true);
    yield* movePill("design");
    const { write } = yield* EventSink.EventSinkV2;
    yield* write({
      events: [runEvent("run:done", "run.updated", run({ mode: "design" }, "completed"))],
    });
    expect((yield* call("design_inspect", input)).isError).toBe(true);
  }).pipe(Effect.provide(layerServer({ memory: DesignMemory.makeDesignMemory() }))),
);

it.effect("refuses every writing tool until the Design turn ends, wherever the pill is", () => {
  const memory = DesignMemory.makeDesignMemory();
  return Effect.gen(function* () {
    yield* seed({ mode: "design" }, "design");
    const refused = yield* delegate;
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({
      error: { _tag: "DesignReadOnly", reason: "designing" },
    });
    expect((yield* call("schedule_task", {})).structuredContent).toMatchObject({
      error: { reason: "designing" },
    });

    const written = yield* call("design_write_artifact", {
      file: "index.html",
      content: "<!doctype html><title>Plan</title>",
    });
    expect(textOf(written)).toContain('"revision":1');

    yield* movePill("code");
    expect((yield* delegate).structuredContent).toMatchObject({ error: { reason: "designing" } });
    // The turn still owns its design while the user has moved on.
    expect((yield* call("design_read", { file: "index.html" })).isError).not.toBe(true);

    const { write } = yield* EventSink.EventSinkV2;
    yield* write({
      events: [runEvent("run:done", "run.updated", run({ mode: "design" }, "completed"))],
    });
    // Past the gate now, so its own checks answer.
    expect(textOf(yield* delegate)).not.toContain("Design turn");
  }).pipe(Effect.provide(layerServer({ memory })));
});

it.effect("refuses writing tools when the turn can't be read", () =>
  Effect.gen(function* () {
    yield* seed(undefined, "code");
    expect((yield* delegate).structuredContent).toMatchObject({ error: { reason: "designing" } });
  }).pipe(
    Effect.provide(
      layerServer({
        memory: DesignMemory.makeDesignMemory(),
        wrapThreads: { getThreadRecords: () => Effect.succeed({ thread, runs: [] } as never) },
      }),
    ),
  ),
);

it.effect("a Code turn opens Design for the next message and only then writes the design", () => {
  const commands: Array<OrchestrationV2Command> = [];
  return Effect.gen(function* () {
    yield* seed(undefined, "code");
    const early = yield* call("design_write_artifact", { file: "index.html", content: "<p>" });
    expect(textOf(early)).toContain("design_open");
    expect(textOf(yield* call("design_read", { file: "index.html" }))).toContain("design_open");

    const opened = yield* call("design_open", { starter: "default" });
    expect(commands).toMatchObject([
      { type: "thread.design.set", threadId, design: { mode: "design" } },
    ]);
    expect(textOf(opened)).toContain("from the next message");
    yield* movePill("design");
    expect((yield* call("design_inspect", { operation: "git_log" })).isError).toBe(true);
    // A sample page is not a design of the user's, so an agent can't save it as D1.
    expect((yield* call("design_snapshot", { name: "First" })).isError).toBe(true);
    const scaffold = textOf(yield* call("design_read", { file: "scaffold.html" }));
    expect(scaffold).toContain("</main>");
    expect(scaffold).not.toMatch(/Week Planner|<h1/);
    yield* call("design_write_artifact", {
      file: "index.html",
      content: "<main><h1>Plans</h1></main>",
      expectedRevision: 1,
    });
    const saved = yield* call("design_snapshot", { name: "First" });
    expect(saved.structuredContent).toMatchObject({ number: 1, name: "First" });
  }).pipe(Effect.provide(layerServer({ memory: DesignMemory.makeDesignMemory(), commands })));
});

it.effect("saving again in a turn updates its version, unless it is another direction", () =>
  Effect.gen(function* () {
    yield* seed({ mode: "design" }, "design");
    let revision = 0;
    const save = Effect.fn("save")(function* (args: object) {
      yield* call("design_write_artifact", {
        file: "index.html",
        content: `<main><h1>Draft ${revision}</h1></main>`,
        expectedRevision: revision++,
      });
      const { snapshotId, ...saved } = (yield* call("design_snapshot", args))
        .structuredContent as Record<string, unknown>;
      const read = yield* call("design_read", { file: "index.html", snapshotId });
      return { ...saved, page: /Draft \d/.exec(textOf(read))?.[0] };
    });
    expect(yield* save({ name: "Spend" })).toMatchObject({ number: 1, page: "Draft 0" });
    expect(yield* save({ name: "Spend, fixed" })).toMatchObject({
      number: 1,
      name: "Spend, fixed",
      page: "Draft 1",
    });
    expect(yield* save({ newVersion: true })).toMatchObject({ number: 2, page: "Draft 2" });
    const opened = (yield* call("design_open")).structuredContent as { snapshots: unknown };
    expect(opened.snapshots).toMatchObject([
      { number: 1, name: "Spend, fixed" },
      { number: 2, name: "Draft 2" },
    ]);
  }).pipe(Effect.provide(layerServer({}))),
);

const joinTeam = Effect.fn("joinTeam")(function* (
  own: "lead-dev" | "ui-designer" | null,
  chat = threadId,
) {
  const store = yield* RoleStore;
  const save = (slug: string, workspaceMode: "swarm" | "design") =>
    store.save({
      projectId,
      expectedRevision: null,
      role: {
        ...RoleFixtures.draft(slug, "Standing prompt."),
        permissionMode: "auto",
        workspaceMode,
      },
    });
  yield* save("lead-dev", "swarm");
  const designer = yield* save("ui-designer", "design");
  if (own) yield* store.bind({ projectId, threadId: chat, roleId: own });
  return { store, designer };
});

const designWrites = [
  ["design_open", {}],
  ["design_write_artifact", { file: "index.html", content: "<p>b</p>", expectedRevision: 1 }],
  [
    "design_update",
    { file: "index.html", expectedRevision: 1, edits: [{ oldText: "a", newText: "b" }] },
  ],
  ["design_snapshot", { name: "Mine" }],
] as const;

it.effect("sends another role's design work to the project's designer as a handoff", () => {
  const commands: Array<OrchestrationV2Command> = [];
  const memory = DesignMemory.makeDesignMemory({ "index.html": "<p>a</p>" });
  return Effect.gen(function* () {
    yield* seed(undefined, "design");
    const { store, designer } = yield* joinTeam("lead-dev");
    for (const [name, args] of designWrites) {
      const refused = yield* call(name, args);
      expect(refused.isError, name).toBe(true);
      expect(textOf(refused), name).toMatch(/role_propose_handoff.*ui-designer/s);
      expect(textOf(refused), name).not.toContain("Standing prompt.");
    }
    expect(memory).toMatchObject({ revision: 1, snapshots: [] });
    expect((yield* call("design_read", { file: "index.html" })).isError).not.toBe(true);

    yield* movePill("code");
    expect(textOf(yield* call("design_open"))).toContain("role_propose_handoff");
    expect(commands).toEqual([]);

    const { id: roleId, revision: expectedRevision } = designer;
    yield* store.archive({ projectId, roleId, expectedRevision, archived: true });
    expect((yield* call("design_open")).isError, "nobody else designs").not.toBe(true);
    expect(commands).toHaveLength(1);
  }).pipe(Effect.provide(layerServer({ memory, commands })));
});

it.effect("keeps a Design turn in another role's chat from taking over the designer's work", () => {
  const memory = DesignMemory.makeDesignMemory({ "index.html": "<p>a</p>" });
  return Effect.gen(function* () {
    yield* seed({ mode: "design" }, "design");
    yield* joinTeam("lead-dev");
    for (const [name, args] of designWrites) {
      const refused = yield* call(name, args);
      expect(refused.isError, name).toBe(true);
      expect(textOf(refused), name).toMatch(/role_propose_handoff.*ui-designer/s);
    }
    expect(memory).toMatchObject({ revision: 1, snapshots: [] });
  }).pipe(Effect.provide(layerServer({ memory })));
});

const leadId = ThreadId.make("thread:lead");
const designChild: McpInvocationContext.McpInvocationScope = {
  ...scope,
  thread: { ...scope.thread!, subagent: true },
  ticketDesignChild: true,
  capabilities: new Set(["orchestration", "design", "ticket-child"]),
};

it.effect.each([
  { parent: "lead-dev", refused: true },
  { parent: "ui-designer", refused: false },
  { parent: null, refused: false },
] as const)("a Swarm design task of $parent is refused: $refused", ({ parent, refused }) => {
  const memory = DesignMemory.makeDesignMemory({ "index.html": "<p>a</p>" });
  return Effect.gen(function* () {
    yield* seed({ mode: "design" }, "design");
    yield* joinTeam(parent, leadId);
    for (const [name, args] of designWrites) {
      const text = textOf(yield* call(name, args, designChild));
      if (refused) {
        expect(text, name).toMatch(/ui-designer.*report to the agent that gave it to you/s);
        expect(text, name).not.toContain("role_propose_handoff");
      } else expect(text, name).not.toContain("ui-designer");
    }
    expect(memory.revision > 1).toBe(!refused);
  }).pipe(Effect.provide(layerServer({ memory, parentId: leadId })));
});

it.effect("names the designer without a handoff in a turn that can't propose one", () =>
  Effect.gen(function* () {
    yield* seed(undefined, "code");
    yield* joinTeam("lead-dev");
    const refused = yield* call("design_open");
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("ui-designer");
    expect(textOf(refused)).not.toContain("role_propose_handoff");
  }).pipe(
    Effect.provide(
      layerServer({
        memory: DesignMemory.makeDesignMemory(),
        wrapThreads: {
          getThreadShell: () =>
            Effect.succeed({
              ...shell,
              design: { mode: "code" as const },
              interactionMode: "plan" as const,
            }),
        },
      }),
    ),
  ),
);

it.effect.each([
  { name: "a chat without a role", own: null, run: "design", teamOff: false },
  { name: "the designer's own chat", own: "ui-designer", run: "design", teamOff: false },
  { name: "a project with Agent Team off", own: "lead-dev", run: "code", teamOff: true },
] as const)("still designs in $name", ({ own, run: mode, teamOff }) => {
  const memory = DesignMemory.makeDesignMemory({ "index.html": "<p>a</p>" });
  return Effect.gen(function* () {
    yield* seed(mode === "design" ? { mode } : undefined, "design");
    yield* joinTeam(own);
    for (const [name, args] of designWrites) {
      expect(textOf(yield* call(name, args)), name).not.toContain("ui-designer");
    }
    expect(memory.revision).toBeGreaterThan(1);
  }).pipe(Effect.provide(layerServer({ memory, teamOff })));
});

it.effect("a refused starter leaves the conversation in Code", () => {
  const commands: Array<OrchestrationV2Command> = [];
  return Effect.gen(function* () {
    yield* seed(undefined, "code");
    expect((yield* call("design_open", { starter: "default" })).isError).toBe(true);
    expect(commands).toEqual([]);
  }).pipe(
    Effect.provide(
      layerServer({
        memory: DesignMemory.makeDesignMemory({ "index.html": "<p>a</p>" }),
        commands,
      }),
    ),
  );
});

it.effect("reads a long page in parts a CLI shows, without losing any of it", () => {
  const page = `<p>${'<b class="x">标😀</b>\n'.repeat(4_000)}</p>`;
  return Effect.gen(function* () {
    yield* seed({ mode: "design" }, "design");
    let read = "";
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const result: McpSchema.CallToolResult = yield* call("design_read", {
        file: "index.html",
        offset,
      });
      expect(Buffer.byteLength(textOf(result))).toBeLessThanOrEqual(30_000);
      const part = result.structuredContent as { pageContent: string; nextOffset?: number };
      expect(part.pageContent.isWellFormed()).toBe(true);
      read += part.pageContent;
      expect(part.nextOffset ?? Infinity).toBeGreaterThan(offset);
      offset = part.nextOffset;
    }
    expect(read).toBe(page);
  }).pipe(
    Effect.provide(layerServer({ memory: DesignMemory.makeDesignMemory({ "index.html": page }) })),
  );
});

it.effect("leaves the pill alone when the user chose Code during a Design turn", () => {
  const commands: Array<OrchestrationV2Command> = [];
  return Effect.gen(function* () {
    yield* seed({ mode: "design" }, "code");
    expect((yield* call("design_open")).isError).not.toBe(true);
    expect(commands).toEqual([]);
  }).pipe(Effect.provide(layerServer({ memory: DesignMemory.makeDesignMemory(), commands })));
});

it.effect("a turn that builds a design reads it but cannot change it", () =>
  Effect.gen(function* () {
    yield* seed(
      { mode: "code", referenceSnapshotId: "00000000-0000-4000-8000-000000000001" },
      "code",
    );
    expect((yield* call("design_read", { file: "index.html" })).isError).not.toBe(true);
    const update = yield* call("design_update", {
      file: "index.html",
      expectedRevision: 1,
      edits: [{ oldText: "a", newText: "b" }],
    });
    expect(update.isError).toBe(true);
  }).pipe(
    Effect.provide(
      layerServer({ memory: DesignMemory.makeDesignMemory({ "index.html": "<p>a</p>" }) }),
    ),
  ),
);

it.effect("reads the user's pins on a design with the element under each", () => {
  const note = {
    kind: "preview-annotation" as const,
    contextId: toComposerContextId("design-note"),
    annotationId: "design-note",
    label: "D2",
    sourceVersionId: null,
    regions: [
      { id: "pin-1", rect: { x: 1, y: 2, width: 3, height: 4 } },
      { id: "pin-2", rect: { x: 5, y: 6, width: 7, height: 8 } },
    ],
    regionCount: 2,
    elementIds: ["pin-2"],
    elements: [{ tagName: "h1", selector: '[data-od-id="hero-title"]' }],
    comment: "#1 More space\n#2 Shorter",
    design: { number: 2 },
  };
  const { design: _design, ...live } = { ...note, contextId: toComposerContextId("live-note") };
  const message = {
    id: "message:design",
    threadId,
    runId,
    role: "user",
    createdBy: "user",
    text: [note, live].map(formatComposerContextReference).join(" "),
    attachments: [],
    context: { records: [note, live] },
  };
  return Effect.gen(function* () {
    yield* seed({ mode: "design" }, "design");
    expect((yield* call("design_read_pins")).structuredContent).toEqual({
      notes: [
        {
          design: 2,
          comment: "#1 More space\n#2 Shorter",
          screenshotAttachmentId: null,
          pins: [
            { number: 1, designId: null, rect: note.regions[0]!.rect },
            { number: 2, designId: "hero-title", rect: note.regions[1]!.rect },
          ],
        },
      ],
    });
  }).pipe(
    Effect.provide(
      layerServer({
        memory: DesignMemory.makeDesignMemory(),
        wrapThreads: {
          getThreadRecords: () =>
            Effect.succeed({
              thread,
              runs: [run({ mode: "design" })],
              messages: [message],
            } as never),
        },
      }),
    ),
  );
});

it("exports flat object schemas, which every provider accepts", () => {
  for (const tool of Object.values(DesignToolkit.tools)) {
    const schema = Tool.getJsonSchema(tool) as Record<string, unknown>;
    expect(schema.type, tool.name).toBe("object");
    expect(schema.anyOf ?? schema.oneOf, tool.name).toBeUndefined();
  }
});
