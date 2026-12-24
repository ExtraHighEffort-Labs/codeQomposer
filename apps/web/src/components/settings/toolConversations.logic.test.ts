import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  retainToolConversation,
  selectedToolSource,
  toolSources,
  validateToolsSearch,
} from "./toolConversations.logic";
import { retainSettingsScope, validateSettingsRouteSearch } from "./settingsScopeNavigation";

const laptop = EnvironmentId.make("laptop");
const remote = EnvironmentId.make("remote");
const project = ProjectId.make("same-id");
const checkout = ProjectId.make("other-checkout");
const projects = [
  { id: project, environmentId: laptop, title: "Local" },
  { id: project, environmentId: remote, title: "Remote" },
  { id: checkout, environmentId: remote, title: "Checkout" },
];

function shell(environmentId: EnvironmentId, id: string, projectId = project) {
  return {
    id: ThreadId.make(id),
    environmentId,
    projectId,
    title: id,
    branch: null,
    latestRun: null,
    deletedAt: null,
    archivedAt: null,
    updatedAt: "2026-12-20T05:00:00Z",
  };
}

describe("Tools & MCP conversation scope", () => {
  it("preserves a linked conversation when search clears the section hash and drops it on a scope switch", async () => {
    const root = createRootRoute();
    const settings = createRoute({
      getParentRoute: () => root,
      path: "settings",
      validateSearch: validateSettingsRouteSearch,
      search: { middlewares: [retainSettingsScope] },
    });
    const tools = createRoute({
      getParentRoute: () => settings,
      path: "tools",
      validateSearch: validateToolsSearch,
      search: { middlewares: [retainToolConversation] },
    });
    const router = createRouter({
      routeTree: root.addChildren([settings.addChildren([tools])]),
      history: createMemoryHistory({
        initialEntries: [
          "/settings/tools?machine=remote&project=api&checkout=api-2&env=remote&thread=chat#tools-mcp",
        ],
      }),
    });
    await router.load();
    await router.navigate({ hash: "", replace: true });
    expect(router.state.location.search).toEqual({
      machine: "remote",
      project: "api",
      checkout: "api-2",
      env: "remote",
      thread: "chat",
    });
    await router.navigate({ to: "/settings/tools", search: { machine: "laptop" } });
    expect(router.state.location.search).toEqual({ machine: "laptop" });
  });

  it("isolates checkouts and ignores hidden, deleted, archived and disconnected sources", () => {
    const visible = shell(remote, "chat");
    const hidden = shell(remote, "hidden");
    const sources = toolSources(
      [
        shell(laptop, "chat"),
        shell(remote, "second", checkout),
        hidden,
        visible,
        { ...shell(remote, "archived"), archivedAt: visible.updatedAt },
        { ...shell(remote, "deleted"), deletedAt: visible.updatedAt },
      ],
      projects,
      [{ environmentId: remote, projectId: project, label: "Server" }],
      new Set([threadKey(scopeThreadRef(remote, hidden.id))]),
    );
    expect(sources).toEqual([
      expect.objectContaining({ shell: visible, machine: "Server", project: "Remote" }),
    ]);
    expect(selectedToolSource(sources, { env: laptop, thread: visible.id })).toBeUndefined();
    expect(selectedToolSource(sources, { env: remote, thread: hidden.id })).toBeUndefined();
  });

  it("keeps a named or pinned conversation across reordering and refuses stale and ambiguous links", () => {
    const sources = toolSources(
      [shell(laptop, "chat"), shell(remote, "chat")],
      projects,
      [
        { environmentId: laptop, projectId: null, label: "Laptop" },
        { environmentId: remote, projectId: null, label: "Server" },
      ],
      new Set(),
    );
    const pinned = selectedToolSource(sources, {});
    expect(pinned?.shell.environmentId).toBe(laptop);
    expect(selectedToolSource(sources.toReversed(), {}, pinned?.key)).toBe(pinned);
    expect(selectedToolSource(sources.slice(1), {}, pinned?.key)).toBeUndefined();
    const link = validateToolsSearch({ env: " remote ", thread: " chat " });
    expect(selectedToolSource(sources, link, pinned?.key)?.shell.environmentId).toBe(remote);
    expect(selectedToolSource(sources, { thread: "chat" })).toBeUndefined();
    expect(selectedToolSource(sources, { env: "missing", thread: "chat" })).toBeUndefined();
    expect(selectedToolSource(sources, { env: remote, thread: "missing" })).toBeUndefined();
  });
});
