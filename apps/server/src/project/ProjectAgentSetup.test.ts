// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exercise a real directory junction on Windows.
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EventId,
  ProjectAgentSetupSnapshot,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { estimateTextTokens } from "@t3tools/provider-core/server/handoffBudget";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as Config from "../config.ts";
import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import * as ProjectAgentSetup from "./ProjectAgentSetup.ts";

const projectId = ProjectId.make("setup");
const isSnapshot = Schema.is(ProjectAgentSetupSnapshot);
const other = ProjectId.make("other");
const instanceId = ProviderInstanceId.make("codex");
const at = "2026-12-01T00:00:00.000Z";
const testLayer = Layer.mergeAll(
  ProjectStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  KnowledgeIndex.layer,
  ProviderRegistry.layerEmpty,
  McpProviderSessions.layer,
).pipe(
  Layer.provideMerge(Settings.layerTest()),
  Layer.provideMerge(Config.layerTest(".", { prefix: "cq-setup-home-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.effect("reports only the project's metadata, applied switches and indexed map cost", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cq-setup-" }));
    const workspaceRoot = path.join(root, "workspace");
    const outside = path.join(root, "outside");
    yield* fs.makeDirectory(workspaceRoot);
    yield* fs.makeDirectory(outside);
    yield* fs.writeFileString(path.join(outside, "CLAUDE.md"), "outside-private");
    yield* Effect.promise(() =>
      NodeFSP.symlink(outside, path.join(workspaceRoot, ".claude"), "junction"),
    );
    const rules = "private rules 🧩";
    yield* fs.writeFileString(path.join(workspaceRoot, "AGENTS.md"), rules);
    yield* fs.writeFileString(
      path.join(workspaceRoot, ".mcp.json"),
      JSON.stringify({ mcpServers: { local: { command: "private-command" } } }),
    );
    const projects = yield* ProjectStore.ProjectStoreV2;
    yield* projects.apply({
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: at,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      sequence: 1,
      eventId: EventId.make("created"),
      type: "project.created",
      payload: {
        projectId,
        title: "Setup",
        workspaceRoot,
        defaultModelSelection: null,
        scripts: [],
        createdAt: at,
        updatedAt: at,
      },
    });
    const settings = yield* Settings.ServerSettingsService;
    yield* settings.updateSettings({
      disabledSkills: ["review"],
      mcpServers: {
        inherited: {
          enabled: true,
          transport: { type: "http", url: "https://private.invalid", headers: [] },
        },
        invalid: {
          enabled: true,
          transport: { type: "http", url: "private-invalid-endpoint", headers: [] },
        },
      },
      knowledgeRootsBase: [],
      knowledgeRoots: [{ id: "notes", name: "Notes", path: outside }],
      projectSettingsBase: {},
      projectSettingsOverrides: {
        [projectId]: {
          defaultRuntimeMode: "approval-required",
          enableAgentBrowserAccess: false,
          disabledSkills: { REVIEW: false },
          mcpServers: { inherited: { enabled: false } },
          knowledge: {
            mappings: [{ rootId: "notes", folder: ".", writable: false }],
            budget: 350,
            pins: [],
            policy: "balanced",
          },
        },
        [other]: {
          mcpServers: {
            unrelated: {
              enabled: true,
              transport: { type: "stdio", command: "private", args: [], env: [] },
            },
          },
        },
      },
    });
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    yield* sessions.reportStartup(ThreadId.make("test"), instanceId, "broken", {
      canDisable: true,
    });
    const skill = {
      name: "review",
      description: "private description",
      path: "/private",
      enabled: true,
    };
    const provider: ServerProvider = {
      driver: ProviderDriverKind.make("codex"),
      instanceId,
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "unknown" },
      checkedAt: at,
      version: null,
      models: [],
      slashCommands: [],
      skills: [],
      workspaceSnapshots: [
        {
          cwd: outside,
          checkedAt: at,
          slashCommands: [],
          skills: [{ ...skill, name: "unrelated" }],
        },
        {
          cwd: workspaceRoot,
          checkedAt: at,
          slashCommands: [],
          skills: [{ ...skill, scope: "project" }],
        },
      ],
    };
    const service = yield* ProjectAgentSetup.ProjectAgentSetup.pipe(
      Effect.provide(ProjectAgentSetup.layer),
      Effect.provideService(ProviderRegistry.ProviderRegistry, {
        ...registry,
        getProviders: Effect.succeed([provider]),
      }),
    );
    expect((yield* Effect.flip(service.get({ projectId: other })))._tag).toBe(
      "ProjectAgentSetupError",
    );
    const source = { agent: "Codex", driver: provider.driver, file: "~/private/config.toml" };
    const detected = Effect.succeed({
      servers: [
        { name: "from-cli", sources: [source] },
        { name: "project-cli", sources: [{ ...source, project: workspaceRoot }] },
        { name: "other-cli", sources: [{ ...source, project: outside }] },
      ],
    });
    const result = yield* service.get({ projectId }, detected);
    expect(result.mcpServers).toContainEqual(
      expect.objectContaining({ name: "from-cli", scope: "global", source: "detected" }),
    );
    expect(result.mcpServers).toContainEqual(
      expect.objectContaining({ name: "project-cli", scope: "project" }),
    );
    expect(JSON.stringify(result)).not.toContain("other-cli");
    const restricted = yield* service.get({ projectId });
    expect(restricted.mcpServers.map((server) => server.name)).not.toContain("from-cli");
    expect(restricted.mcpServers.map((server) => server.name)).not.toContain("broken");
    expect(restricted.problems).not.toContain("An MCP server reported a startup failure.");
    expect(isSnapshot(result)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/private|unrelated|outside|CLAUDE\.md/);
    expect(result.permissions).toMatchObject({
      runtimeMode: "approval-required",
      browser: false,
      browserScope: "project",
      deviceScope: "global",
    });
    expect(result.skills).toMatchObject([{ name: "review", status: "enabled", scope: "project" }]);
    expect(result.mcpServers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "inherited",
          status: "disabled",
          scope: "project",
          tokens: 0,
        }),
        expect.objectContaining({ name: "local", source: "detected", tokens: null }),
        expect.objectContaining({ name: "broken", status: "error" }),
        expect.objectContaining({ name: "invalid", status: "error", scope: "global" }),
      ]),
    );
    const index = yield* KnowledgeIndex.KnowledgeIndex;
    const state = yield* index.state({ projectId });
    const cost = result.context;
    expect(cost.knowledgeBudget).toBe(350);
    expect(cost.knowledgeMap).toBeGreaterThan(0);
    expect(cost.knowledgeMap).toBe(state.mapTokens);
    expect(cost.instructions).toBe(estimateTextTokens(rules));
    expect(cost.tools).toBeGreaterThan(0);
    expect(cost.skills).toBeGreaterThan(0);
    expect(cost.system).toBeGreaterThan(0);
    expect(cost.total).toBe(
      cost.instructions + cost.skills + cost.tools + cost.system + cost.knowledgeMap,
    );

    const skillFolder = path.join(workspaceRoot, ".agents", "skills", "manual");
    yield* fs.makeDirectory(skillFolder, { recursive: true });
    yield* fs.writeFileString(
      path.join(skillFolder, "SKILL.md"),
      "---\ndisable-model-invocation: true\n---\nprivate body",
    );
    yield* fs.writeFileString(path.join(workspaceRoot, "AGENTS.override.md"), "override");
    yield* fs.writeFileString(path.join(workspaceRoot, ".mcp.json"), "{bad");
    yield* fs.makeDirectory(path.join(workspaceRoot, ".codex"));
    yield* fs.writeFileString(
      path.join(workspaceRoot, ".codex", "config.toml"),
      '[mcp_servers.build]\ncommand = "private"\nenabled = false\n',
    );
    yield* settings.updateProjectSettingsOverrides(projectId, () => ({
      disabledSkills: { review: true },
    }));
    const changed = yield* service.get({ projectId });
    expect(changed.instructions).toMatchObject([{ name: "AGENTS.override.md" }]);
    expect(changed.skills).toMatchObject([
      { name: "manual", status: "detected", tokens: 0 },
      { name: "review", status: "disabled", tokens: 0 },
    ]);
    expect(changed.mcpServers).toContainEqual(
      expect.objectContaining({ name: "build", source: "detected", status: "disabled" }),
    );
    expect(changed.problems).toContain("A project MCP configuration could not be parsed.");
    expect(changed.context).toMatchObject({ knowledgeMap: 0, knowledgeBudget: 600, skills: 0 });
    expect(changed.permissions.browserScope).toBe("global");
    expect(JSON.stringify(changed)).not.toMatch(/private|unrelated|outside|CLAUDE\.md/);
  }).pipe(Effect.provide(testLayer)),
);
