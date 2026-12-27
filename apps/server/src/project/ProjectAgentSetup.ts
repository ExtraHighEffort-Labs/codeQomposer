import {
  type AgentMcpServer,
  hasKnowledgeMapping,
  ProjectAgentSetupError,
  type ProjectAgentSetupInput,
  type ProjectAgentSetupItem,
  type ProjectAgentSetupSnapshot,
  resolveReportedProviderEnabled,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { estimateTextTokens } from "@t3tools/provider-core/server/handoffBudget";
import { t3OrchestrationSystemPrompt } from "@t3tools/provider-core/server/orchestrationInstructions";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import { isAgentMcpServerOff, isSkillDisabled } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Tool } from "effect/ai";

import * as KnowledgeIndex from "../knowledge/KnowledgeIndex.ts";
import { knowledgeTurnContext } from "../knowledge/KnowledgePrompt.ts";
import { advertisedJsonSchema } from "../mcp/advertisedJsonSchema.ts";
import { DesignToolkit } from "../mcp/toolkits/design/tools.ts";
import { DeviceToolkit } from "../mcp/toolkits/device/tools.ts";
import { FeedbackToolkit } from "../mcp/toolkits/feedback/tools.ts";
import { KnowledgeToolkit } from "../mcp/toolkits/knowledge/tools.ts";
import { PreviewToolkit } from "../mcp/toolkits/preview/tools.ts";
import { TicketsToolkit } from "../mcp/toolkits/tickets/tools.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import budget from "../provider/agentContextBudget.json" with { type: "json" };
import * as Settings from "../serverSettings.ts";
import { invalidEndpoint, projectFiles, safeName } from "./ProjectAgentSetupFiles.ts";

type AgentServers = Effect.Effect<{
  readonly servers: ReadonlyArray<Pick<AgentMcpServer, "name" | "sources">>;
}>;
export class ProjectAgentSetup extends Context.Service<
  ProjectAgentSetup,
  {
    readonly get: (
      input: ProjectAgentSetupInput,
      agentServers?: AgentServers,
    ) => Effect.Effect<ProjectAgentSetupSnapshot, ProjectAgentSetupError>;
  }
>()("t3/project/ProjectAgentSetup") {}

const unavailable = () =>
  new ProjectAgentSetupError({ message: "Agent setup is unavailable for this project." });

const sum = (items: readonly ProjectAgentSetupItem[]) =>
  items.reduce((total, item) => total + (item.tokens ?? 0), 0);

// AgentContextBudget measures the full advertised list. Remove optional groups absent on a normal first turn.
function catalogBytes({ tools }: { readonly tools: Readonly<Record<string, Tool.Any>> }) {
  return Object.values(tools).reduce(
    (bytes, tool) =>
      bytes +
      1 +
      Buffer.byteLength(
        JSON.stringify({
          name: tool.name,
          description: Tool.getDescription(tool),
          inputSchema: advertisedJsonSchema(tool),
        }),
      ),
    0,
  );
}

function makeCatalogEstimate() {
  const base =
    budget.mcpToolListJsonBytes - catalogBytes(DesignToolkit) - catalogBytes(TicketsToolkit);
  const browser = catalogBytes(PreviewToolkit);
  const device = catalogBytes(DeviceToolkit);
  const knowledge = catalogBytes(KnowledgeToolkit);
  const feedback = catalogBytes(FeedbackToolkit);
  return (settings: ServerSettings, linked: boolean) =>
    Math.ceil(
      Math.max(
        0,
        base -
          (settings.enableAgentBrowserAccess ? 0 : browser) -
          (settings.enableAgentDeviceAccess ? 0 : device) -
          (linked ? 0 : knowledge) -
          (settings.agentFeedback.mode === "off" ? feedback : 0),
      ) / 4,
    );
}

function projectSkills(
  root: string,
  providers: readonly ServerProvider[],
  detected: readonly ProjectAgentSetupItem[],
  disabled: readonly string[],
) {
  const items = new Map<string, ProjectAgentSetupItem>();
  const add = (item: ProjectAgentSetupItem) => {
    const key = item.name.toLowerCase();
    const current = items.get(key);
    if (current && (current.scope === "project" || item.scope === "global")) return;
    items.set(
      key,
      isSkillDisabled(disabled, item.name) ? { ...item, status: "disabled", tokens: 0 } : item,
    );
  };
  for (const provider of providers) {
    const snapshot = provider.workspaceSnapshots?.find(
      (entry) => entry.cwd === root && !entry.fallbackCwd,
    );
    for (const skill of snapshot?.skills ?? provider.skills) {
      if (!safeName(skill.name)) continue;
      const project = /^(?:project|repo|repository|workspace|local)$/i.test(skill.scope ?? "");
      if (project && !snapshot) continue;
      add({
        name: skill.name,
        scope: project ? "project" : "global",
        source: "detected",
        status: skill.enabled ? "enabled" : "disabled",
        tokens:
          skill.enabled && !skill.userInvocationOnly
            ? estimateTextTokens([skill.name, skill.description].join("\n"))
            : 0,
      });
    }
  }
  for (const skill of detected) add(skill);
  return [...items.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

const make = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const index = yield* KnowledgeIndex.KnowledgeIndex;
  const settingsService = yield* Settings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const sessions = yield* McpProviderSessions.McpProviderSessions;
  const catalogTokens = makeCatalogEstimate();

  const get = Effect.fn("ProjectAgentSetup.get")(function* (
    { projectId }: ProjectAgentSetupInput,
    agentServers?: AgentServers,
  ) {
    const row = yield* projects.get(projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(row) || row.value.deletedAt !== null) return yield* unavailable();
    const { workspaceRoot } = row.value;
    const { global, mappingCount } = yield* settingsService.getSettings.pipe(
      Effect.mapError(unavailable),
      Effect.map((current) => ({
        global: Settings.redactServerSettingsForClient(current, {
          knowledgeRead: true,
          secretReferences: false,
        }),
        mappingCount: current.projectSettingsOverrides[projectId]?.knowledge?.mappings.length ?? 0,
      })),
    );
    const { settings, sources, overrides } = resolveProjectSettings(global, projectId, row.value);
    const providers = (yield* registry.getProviders).filter(
      (provider) => provider.enabled && resolveReportedProviderEnabled(global, projectId, provider),
    );
    const files = yield* Effect.tryPromise({
      try: (signal) => projectFiles(workspaceRoot, signal),
      catch: unavailable,
    });
    const { instructions, problems } = files;
    const skills = projectSkills(workspaceRoot, providers, files.skills, settings.disabledSkills);
    const linked = hasKnowledgeMapping(global, projectId);
    if (mappingCount > (overrides.knowledge?.mappings.length ?? 0)) {
      problems.add("The project references a missing Knowledge root.");
    }
    let knowledgeMap = 0;
    let knowledgeBudget = 0;
    let knowledgeOverhead = 0;
    if (linked) {
      const state = yield* index.state({ projectId }).pipe(Effect.option);
      if (Option.isNone(state) || !state.value.connected) {
        problems.add("The Knowledge Index is unavailable.");
      } else {
        knowledgeMap = state.value.mapTokens;
        knowledgeBudget = state.value.budget;
        if (state.value.warnings.length) problems.add("Some Knowledge notes could not be indexed.");
        const lookup = yield* index.lookup({ projectId, query: "" }).pipe(Effect.option);
        if (Option.isSome(lookup)) {
          const context = knowledgeTurnContext({ ...lookup.value, matches: [] }, undefined);
          knowledgeOverhead = Math.max(0, estimateTextTokens(context) - lookup.value.mapTokens);
        } else {
          problems.add("Pinned Knowledge instructions could not be estimated.");
        }
      }
    }

    const mcpServers: ProjectAgentSetupItem[] = [
      {
        name: "codeQomposer",
        scope: "global",
        source: "managed",
        status: "enabled",
        tokens: catalogTokens(settings, linked),
      },
    ];
    for (const [name, server] of Object.entries(settings.mcpServers)) {
      if (!safeName(name)) continue;
      const invalid = server.enabled && invalidEndpoint(server.transport);
      if (invalid) problems.add("An MCP server has an invalid HTTP address.");
      mcpServers.push({
        name,
        source: "managed",
        scope: Object.hasOwn(overrides.mcpServers ?? {}, name) ? "project" : "global",
        status: invalid ? "error" : server.enabled ? "enabled" : "disabled",
        tokens: server.enabled ? null : 0,
      });
    }
    for (const item of files.mcpServers) {
      if (mcpServers.some((server) => server.name === item.name)) continue;
      mcpServers.push(
        isAgentMcpServerOff(global, item.name) ? { ...item, status: "disabled", tokens: 0 } : item,
      );
    }
    if (agentServers) {
      const cwd = normalizeProjectPathForComparison(workspaceRoot);
      const activeDrivers = new Set(providers.map((provider) => provider.driver));
      for (const { name, sources } of (yield* agentServers).servers) {
        if (!safeName(name) || mcpServers.some((item) => item.name === name)) continue;
        const visible = sources.filter(
          (source) =>
            activeDrivers.has(source.driver) &&
            (source.project === undefined ||
              normalizeProjectPathForComparison(source.project) === cwd),
        );
        if (!visible.length) continue;
        const disabled =
          isAgentMcpServerOff(global, name) || visible.every((source) => source.disabled);
        mcpServers.push({
          name,
          source: "detected",
          scope: visible.some((source) => source.project !== undefined) ? "project" : "global",
          status: disabled ? "disabled" : "detected",
          tokens: disabled ? 0 : null,
        });
      }
    }
    for (const failure of yield* sessions.startupFailures) {
      if (failure.definedBy === "agent" && !agentServers) continue;
      if (failure.projectId !== null && failure.projectId !== projectId) continue;
      if (!providers.some((provider) => provider.instanceId === failure.instanceId)) continue;
      if (!safeName(failure.name)) continue;
      const position = mcpServers.findIndex((item) => item.name === failure.name);
      const server = mcpServers[position];
      if (server) {
        if (
          server.status === "disabled" ||
          (server.source === "managed") !== (failure.definedBy !== "agent") ||
          (failure.definedBy === "settings" && overrides.mcpServers?.[failure.name]?.transport)
        )
          continue;
        mcpServers[position] = { ...server, status: "error" };
      } else if (failure.definedBy === "agent" && !isAgentMcpServerOff(global, failure.name)) {
        mcpServers.push({
          name: failure.name,
          status: "error",
          source: "detected",
          scope: failure.projectId === null ? "global" : "project",
          tokens: null,
        });
      } else continue;
      problems.add("An MCP server reported a startup failure.");
    }

    const browser = settings.enableAgentBrowserAccess;
    const device = settings.enableAgentDeviceAccess;
    const selection = settings.defaultModelSelection;
    const harness = providers.find(
      (provider) => provider.instanceId === selection?.instanceId,
    )?.driver;
    const system =
      estimateTextTokens(
        [
          t3OrchestrationSystemPrompt(true, device, browser),
          buildRuntimeInstructions({
            harness: harness ?? "provider",
            model: selection?.model,
            agentFeedback: settings.agentFeedback.mode,
          }),
        ].join("\n\n"),
      ) + knowledgeOverhead;
    const costs = {
      instructions: sum(instructions),
      skills: sum(skills),
      tools: sum(mcpServers),
      system,
      knowledgeMap,
    };
    if (skills.length > 512 || mcpServers.length > 256) {
      problems.add(
        "Some skills or servers are omitted from the lists. Their estimates are included.",
      );
    }
    const scope = (source: string): ProjectAgentSetupItem["scope"] =>
      source === "project" ? "project" : "global";
    return {
      projectId,
      instructions,
      skills: skills.slice(0, 512),
      mcpServers: mcpServers.slice(0, 256),
      permissions: {
        runtimeMode: settings.defaultRuntimeMode,
        runtimeScope: scope(sources.defaultRuntimeMode),
        browser,
        browserScope: scope(sources.enableAgentBrowserAccess),
        device,
        deviceScope: scope(sources.enableAgentDeviceAccess),
      },
      context: {
        ...costs,
        knowledgeBudget,
        total: Object.values(costs).reduce((a, b) => a + b, 0),
      },
      problems: [...problems],
    } satisfies ProjectAgentSetupSnapshot;
  });
  return ProjectAgentSetup.of({ get });
});

export const layer = Layer.effect(ProjectAgentSetup, make);
