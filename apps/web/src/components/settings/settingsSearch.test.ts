import { ALL_FEATURES, FOCUSED_FEATURES } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { mSource, type Msg } from "gt-react";

import {
  activeSettingsNavEntry,
  countSettingsNavResults,
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  isSettingsPageListed,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
  searchSettings,
  SETTINGS_NAV_GROUPS,
  SETTINGS_SEARCH_ITEMS,
  SETTINGS_SECTION_LABELS,
  settingsPlace,
  settingsTargetFeature,
  type SettingsSearchAvailability,
  type SettingsSearchItem,
} from "./settingsSearch";

const NAV_ENTRIES = SETTINGS_NAV_GROUPS.flatMap((group) => group.entries);

const REMOTE_ENVIRONMENT = {
  hasCloudPublicConfig: false,
  hasEnvironment: true,
  hasProviderSettingsEnvironment: true,
  canManageLocalBackend: false,
  isWslSettingsRowVisible: false,
  hasThreadAutoSettlement: false,
} satisfies SettingsSearchAvailability;

const ITEMS = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/general",
    searchTerms: ["long lines in code previews"],
  },
  {
    id: "network-access",
    title: "Network access",
    to: "/settings/access",
    searchTerms: ["remote pairing backend"],
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
    searchTerms: ["claude codex agents"],
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/general",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/general",
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;

describe("searchSettings", () => {
  it("matches titles, sections, and remembered setting details", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("network", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("sharing", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("claude", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    expect(searchSettings("long lines", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    const spanish = (message: string | Msg) =>
      message === "Word wrap" ? "Ajuste de línea" : mSource(message);
    expect(searchSettings("ajuste", ITEMS, spanish).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("ajuste", ITEMS)).toEqual([]);
    const renamed = { ...ITEMS[0], title: "Wrap text" };
    expect(searchSettings("ajuste", [renamed], spanish)).toEqual([]);
    expect(searchSettings("wrap text", [renamed], spanish)).toEqual([renamed]);
    const worktreeItems: ReadonlyArray<SettingsSearchItem> = [
      { id: "branch-prefix", title: "Branch prefix", to: "/settings/worktrees" },
    ];
    for (const [section, nav] of [
      ["Arbetsträd", "Projekt och ytor"],
      ["Page title", "Navigation: localized suffix"],
    ] as const) {
      const translate = (message: string | Msg) =>
        message === activeSettingsNavEntry("/settings/worktrees")?.label
          ? nav
          : message === SETTINGS_SECTION_LABELS["/settings/worktrees"]
            ? section
            : mSource(message);
      for (const query of [section, nav]) {
        expect(
          searchSettings(query, worktreeItems, translate).map((item) => item.id),
          query,
        ).toEqual(["branch-prefix"]);
      }
    }
    for (const query of ["fallback", "fallback agent", "fallback model"]) {
      expect(searchSettings(query)[0]).toMatchObject({
        id: "fallback-model",
        to: "/settings/threads",
        scope: "environment-defaults",
      });
    }
  });

  it("finds settings by the section heading they sit under", () => {
    const ids = (query: string) => searchSettings(query).map((item) => item.id);
    expect(ids("creation")).toEqual(
      expect.arrayContaining([
        "storage-worktrees-location",
        "worktree-submodules",
        "start-from-origin",
      ]),
    );
    expect(ids("confirmations")).toEqual(
      expect.arrayContaining(["unpin-confirmation", "terminal-close-confirmation"]),
    );
    expect(ids("opening threads")).toEqual(["open-threads-at-last-user-message"]);
  });

  it("matches query words across fields and ranks the strongest result first", () => {
    expect(searchSettings("pairing remote", ITEMS).map((item) => item.id)).toEqual([
      "network-access",
    ]);
    expect(
      searchSettings("remote pairing")
        .slice(0, 2)
        .map((item) => item.id),
    ).toEqual(["network-access", "connections-environment"]);
    const network = ITEMS[1];
    const reversed = { ...network, id: "reversed", searchTerms: ["pairing remote"] };
    const split = { ...network, id: "split", searchTerms: ["remote", "pairing"] };
    expect(searchSettings("remote pairing", [reversed, split, network])).toEqual([
      network,
      reversed,
      split,
    ]);
  });

  it("finds settings from the task a person describes", () => {
    expect(searchSettings("tools mcp")[0]?.id).toBe("tools-mcp");
    expect(searchSettings("import mcp servers")[0]).toMatchObject({
      id: "mcp-servers",
      to: "/settings/tools",
    });
    expect(searchSettings("workspace terminal")[0]?.id).toBe("workspace-terminal");
    expect(searchSettings("workspace layout")[0]?.id).toBe("workspace-layout");
    expect(searchSettings("pocket almanac")).toEqual([]);
    expect(
      searchSettings("diagnostics logs").some((item) => item.to === "/settings/diagnostics"),
    ).toBe(true);
    for (const query of ["preview", "preview shortcut", "preview hotkeys", "toggle preview"]) {
      expect(searchSettings(query)[0]?.id, query).toBe("keybinding-preview.toggle");
    }
    expect(searchSettings("find in preview")[0]?.id).toBe("keybinding-preview.find");
    expect(searchSettings("preview position")[0]?.id).toBe("browser-preview-position");
    expect(searchSettings("turn off confirmations").map((item) => item.id)).toEqual(
      expect.arrayContaining(["archive-confirmation", "delete-confirmation"]),
    );
    expect(searchSettings("change model")[0]?.id).toBe("default-model");
    expect(searchSettings("make text bigger")[0]?.id).toBe("interface-font");
    expect(searchSettings("reopen last workspace")[0]).toMatchObject({
      id: "reopen-last-workspace",
      to: "/settings/general",
    });
    expect(searchSettings("open fresh").map((item) => item.id)).toContain("reopen-last-workspace");
    for (const query of [
      "settle",
      "merge",
      "merged",
      "auto settle",
      "pull request merged",
      "done",
      "finish",
    ]) {
      expect(
        searchSettings(query).map((item) => item.id),
        query,
      ).toContain("auto-settle-merged-threads");
    }
  });

  it("hides settings whose controls are unavailable", () => {
    const olderHost = filterAvailableSettingsSearchItems({
      ...REMOTE_ENVIRONMENT,
      supportedFeatures: ["knowledge"],
    }).map((item) => item.id);
    expect(olderHost).toContain("feature-knowledge");
    expect(olderHost).not.toContain("feature-roles");
    const available = filterAvailableSettingsSearchItems({
      ...REMOTE_ENVIRONMENT,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
    });

    const gatedIds = new Set<string>([
      "follow-change-request-templates",
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "provider-health-check-interval",
      "source-control-writer-model",
      "review-guide-model",
      "review-guide-instructions",
      "source-control-writing-style",
      "t3-connect",
      "hold-webhooks-while-offline",
      "tailscale-https",
      "wsl-backend",
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "linked-environments",
      "agent-feedback",
    ]);
    expect(available.map((item) => item.id).filter((id) => gatedIds.has(id))).toEqual([]);
  });

  it("finds keybinding commands by label, command id, and default key", () => {
    expect(searchSettings("toggle sidebar")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("sidebar.toggle")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("mod+b")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("copy link")[0]).toMatchObject({
      id: "keybinding-thread.copyReference",
      to: "/settings/keybindings",
    });
  });

  it("lands commands without a default binding on their own editable row", () => {
    const [stop] = searchSettings("thread.stop");
    expect(stop?.id).toBe("keybinding-thread.stop");
    expect(stop?.targetId).toBeUndefined();
    expect(searchSettings("sidebar.toggle")[0]?.targetId).toBeUndefined();
  });

  it("finds rows by the titles shown on their pages", () => {
    for (const [title, id] of [
      ["Balanced", "interface-density"],
      ["Spacious", "interface-density"],
      ["Automatic worktree cleanup", "storage-worktrees"],
      ["Delete settled worktrees", "storage-worktrees"],
      ["Limit worktrees per project", "storage-worktrees"],
      ["Preview captures", "storage-artifacts"],
      ["Your dictionary", "speech-dictionary"],
    ] as const) {
      expect(searchSettings(title)[0]?.id, title).toBe(id);
    }
  });
});

describe("settings navigation", () => {
  it("maps old links and every search result to a settings destination", () => {
    expect(NAV_ENTRIES.map((entry) => entry.to)).toEqual([
      "/settings/general",
      "/settings/features",
      "/settings/threads",
      "/settings/appearance",
      "/settings/keybindings",
      "/settings/providers",
      "/settings/instructions",
      "/settings/knowledge",
      "/settings/tools",
      "/settings/projects",
      "/settings/source-control",
      "/settings/connections",
      "/settings/maintenance",
      "/settings/about",
    ]);
    for (const to of Object.keys(SETTINGS_SECTION_LABELS)) {
      expect(settingsPlace(to), to).toBeGreaterThanOrEqual(0);
    }
    const ids = SETTINGS_SEARCH_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    const counts = countSettingsNavResults(SETTINGS_SEARCH_ITEMS);
    expect(NAV_ENTRIES.reduce((sum, entry) => sum + (counts.get(entry.to) ?? 0), 0)).toBe(
      SETTINGS_SEARCH_ITEMS.length,
    );
    expect(counts.get("/settings/threads")).toBeGreaterThan(counts.get("/settings/voice")!);
  });

  it("lists every page once, as an entry or under one entry", () => {
    // Scheduled tasks redirects out of Settings, so it has a parent but no row.
    const pages = Object.keys(SETTINGS_SECTION_LABELS).filter(
      (to) => to !== "/settings/scheduled-tasks",
    );
    expect(NAV_ENTRIES.flatMap((entry) => [entry.to, ...entry.subPages]).toSorted()).toEqual(
      pages.toSorted(),
    );
  });

  it("uses the owning section for bookmarks and nested pages", () => {
    for (const [path, anchor, owner] of [
      ["threads", "default-model", "threads"],
      ["threads", "fallback-model", "threads"],
      ["threads", "default-permissions", "instructions"],
      ["threads", "snooze-presets", "threads"],
      ["voice", "", "threads"],
      ["devices", "", "projects"],
      ["integrations", "", "projects"],
      ["limits", "", "providers"],
      ["diffs", "", "source-control"],
      ["diagnostics", "", "maintenance"],
      ["access", "", "connections"],
      ["open-source-licenses", "", "about"],
    ] as const) {
      expect(activeSettingsNavEntry(`/settings/${path}`, anchor)?.to, path).toBe(
        `/settings/${owner}`,
      );
    }
    expect(activeSettingsNavEntry("/settings/nowhere")).toBeNull();
  });
});

describe("optional features", () => {
  it("finds each feature by name, whether or not it is on", () => {
    for (const [query, id] of [
      ["design", "feature-design"],
      ["swarm", "feature-swarm"],
      ["knowledge vault", "feature-knowledge"],
      ["agent team", "feature-roles"],
      ["group chat", "feature-studioRoom"],
      ["production", "feature-workflows"],
      ["devices", "feature-automations"],
    ] as const) {
      expect(searchSettings(query)[0]?.id, query).toBe(id);
    }
  });

  it("asks for a feature only on the pages and settings that need it", () => {
    for (const [path, anchor, feature] of [
      ["/settings/knowledge", "", "knowledge"],
      ["/settings/instructions", "resource-management", "swarm"],
      ["/settings/instructions", "", null],
      ["/settings/labs", "workflows-beta", "workflows"],
      ["/settings/labs", "thread-groups", null],
      ["/settings/features", "feature-swarm", null],
    ] as const) {
      expect(settingsTargetFeature(path, anchor), `${path}#${anchor}`).toBe(feature);
    }
  });

  it("leaves a page out of navigation while its feature is off, unless it is open", () => {
    const page = "/settings/knowledge";
    expect(isSettingsPageListed(page, ALL_FEATURES, "/settings/general")).toBe(true);
    expect(isSettingsPageListed(page, FOCUSED_FEATURES, "/settings/general")).toBe(false);
    expect(isSettingsPageListed(page, FOCUSED_FEATURES, page)).toBe(true);
    expect(isSettingsPageListed("/settings/features", FOCUSED_FEATURES, page)).toBe(true);
  });
});

describe("settings search targets", () => {
  it("opens diagnostics and each of its sections without choosing a machine first", () => {
    const items = SETTINGS_SEARCH_ITEMS.filter((item) => item.id.startsWith("diagnostics"));
    expect(items.length).toBeGreaterThan(1);
    for (const item of items) {
      const anchor = "targetId" in item ? item.targetId : item.id;
      for (const id of [item.id, anchor]) {
        const { scope } = getSettingsSearchTargetScope(id)!;
        expect(isSettingsSearchScopeAvailable(scope, "all"), id).toBe(true);
      }
    }
  });

  it("opens Labs search results under All environments", () => {
    const blocked = SETTINGS_SEARCH_ITEMS.filter(
      (item) =>
        item.to === "/settings/labs" &&
        !isSettingsSearchScopeAvailable(getSettingsSearchTargetScope(item.id)!.scope, "all"),
    ).map((item) => item.id);
    expect(blocked).toEqual(["worktree-fast-checkout"]);
  });

  it("opens commit and pull request writing targets from project and checkout scopes", () => {
    for (const id of ["source-control-writing-style", "follow-change-request-templates"]) {
      const { scope } = getSettingsSearchTargetScope(id)!;
      expect(isSettingsSearchScopeAvailable(scope, "project")).toBe(true);
      expect(isSettingsSearchScopeAvailable(scope, "checkout")).toBe(true);
    }
  });

  it.each([
    ["network access", "network-access"],
    ["preview tunnel", "preview-tunnel"],
    ["administrative permissions", "connection-permissions"],
  ])("lands %s on its own row of Connections", (query, id) => {
    const [item] = searchSettings(query);
    expect(item).toMatchObject({ id, to: "/settings/connections" });
    expect(item?.targetId).toBeUndefined();
  });
});

describe("movedSettingsPath", () => {
  it("sends old links to the page their row moved to", () => {
    expect(movedSettingsPath("/settings/general", "text-generation-model")).toBe(
      "/settings/instructions",
    );
    expect(movedSettingsPath("/settings/threads", "text-generation")).toBe(
      "/settings/instructions",
    );
    expect(movedSettingsPath("/settings/threads", "usage-limits")).toBe("/settings/limits");
    expect(movedSettingsPath("/settings/providers", "usage-providers")).toBe("/settings/limits");
    expect(movedSettingsPath("/settings/providers", "compact-idle-threads")).toBe(
      "/settings/instructions",
    );
    expect(movedSettingsPath("/settings/projects", "project-workflow")).toBeNull();
    expect(movedSettingsPath("/settings/connections", "authorized-clients")).toBeNull();
    expect(movedSettingsPath("/settings/source-control", "worktree-branch-naming")).toBe(
      "/settings/worktrees",
    );
    expect(movedSettingsPath("/settings/appearance", "diff-color-scheme")).toBe(
      "/settings/source-control",
    );
    for (const anchor of ["diff-color-scheme", "diff-layout", "pull-request-links-open-in-app"]) {
      expect(movedSettingsPath("/settings/source-control", anchor)).toBeNull();
      expect(getSettingsSearchTargetScope(anchor)?.scope).toBeNull();
    }
    expect(movedSettingsPath("/settings/connections", "network-access")).toBeNull();
    expect(movedSettingsPath("/settings/about", "app-updates")).toBe("/settings/general");
    expect(movedSettingsPath("/settings/about", "cli-command")).toBe("/settings/general");
    expect(movedSettingsPath("/settings/storage", "storage-worktrees")).toBe("/settings/worktrees");
    expect(movedSettingsPath("/settings/storage", "")).toBe("/settings/maintenance");
    expect(movedSettingsPath("/settings/integrations", "devices")).toBe("/settings/devices");
    expect(movedSettingsPath("/settings/beta", "")).toBe("/settings/labs");
    expect(movedSettingsPath("/settings/general", "conversation-behavior")).toBe(
      "/settings/threads",
    );
  });

  it("leaves current pages alone", () => {
    expect(movedSettingsPath("/settings/general", "time-format")).toBeNull();
    expect(movedSettingsPath("/settings/projects", "project-defaults")).toBeNull();
    expect(movedSettingsPath("/settings/threads", "constructor")).toBeNull();
    expect(movedSettingsPath("/settings/connections", "remote-environments")).toBeNull();
    expect(movedSettingsPath("/settings/appearance", "theme")).toBeNull();
  });
});
