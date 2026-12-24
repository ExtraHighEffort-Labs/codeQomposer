import type { ToolGuideRule, ToolGuideServer, ToolGuideTool } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  accountInitials,
  buildTaskEntries,
  computePendingChanges,
  countServersByStatus,
  countToolAccess,
  filterServers,
  filterTools,
  formatClockTime,
  formatDurationMs,
  humanizeToolName,
  romanNumeral,
} from "./GuideDirectory.logic";

function makeTool(overrides: Partial<ToolGuideTool> & Pick<ToolGuideTool, "name">): ToolGuideTool {
  return {
    title: "",
    description: "",
    access: "read",
    rule: "ask",
    ...overrides,
  };
}

function makeServer(
  overrides: Partial<ToolGuideServer> & Pick<ToolGuideServer, "id" | "name">,
): ToolGuideServer {
  return {
    account: null,
    status: "connected",
    managed: true,
    tools: [],
    ...overrides,
  };
}

describe("GuideDirectory.logic", () => {
  const github = makeServer({
    id: "github",
    name: "GitHub",
    account: "maya-chen",
    status: "connected",
    managed: true,
    tools: [
      makeTool({
        name: "issue_read",
        title: "Read issue",
        description: "Fetch one issue body and labels",
        access: "read",
        rule: "ask",
      }),
      makeTool({
        name: "add_issue_comment",
        title: "Post comment",
        description: "Adds a comment",
        access: "write",
        rule: "ask",
      }),
      makeTool({
        name: "inspect_meta",
        title: "",
        description: "Server metadata",
        access: "unknown",
        rule: "off",
      }),
    ],
  });

  const provider = makeServer({
    id: "provider:claude:slack",
    name: "Slack",
    account: null,
    status: "connected",
    managed: false,
    tools: [
      makeTool({
        name: "list_channels",
        title: "List channels",
        description: "Read channel list",
        access: "read",
        rule: "allow",
      }),
    ],
  });

  const linear = makeServer({
    id: "linear",
    name: "Linear",
    account: null,
    status: "auth",
    managed: true,
    tools: [],
  });

  const offline = makeServer({
    id: "local-notes",
    name: "Notes",
    account: null,
    status: "unavailable",
    managed: false,
    tools: [],
  });

  const servers = [github, provider, linear, offline];

  it("counts servers by status and tools by access including unknown", () => {
    expect(countServersByStatus(servers)).toEqual({
      all: 4,
      connected: 2,
      auth: 1,
      unavailable: 1,
    });
    expect(countToolAccess(github.tools)).toEqual({
      read: 1,
      write: 1,
      unknown: 1,
    });
  });

  it("filters servers by status and query across accounts, tools, and provider control", () => {
    expect(filterServers(servers, "connected", "").map((server) => server.id)).toEqual([
      "github",
      "provider:claude:slack",
    ]);
    expect(filterServers(servers, "auth", "").map((server) => server.id)).toEqual(["linear"]);
    expect(filterServers(servers, "unavailable", "").map((server) => server.id)).toEqual([
      "local-notes",
    ]);
    expect(filterServers(servers, "all", "comment").map((server) => server.id)).toEqual(["github"]);
    expect(filterServers(servers, "all", "provider").map((server) => server.id)).toEqual([
      "provider:claude:slack",
      "local-notes",
    ]);
  });

  it("filters tools by name, title, description, and access", () => {
    expect(filterTools(github.tools, "issue").map((tool) => tool.name)).toEqual([
      "issue_read",
      "add_issue_comment",
    ]);
    expect(filterTools(github.tools, "write").map((tool) => tool.name)).toEqual([
      "add_issue_comment",
    ]);
    expect(filterTools(github.tools, "unknown").map((tool) => tool.name)).toEqual(["inspect_meta"]);
    expect(filterTools(github.tools, "metadata").map((tool) => tool.name)).toEqual([
      "inspect_meta",
    ]);
  });

  it("builds task entries round-robin by default and ranks exact matches first", () => {
    const defaultResult = buildTaskEntries(servers, "", 4);
    expect(defaultResult.total).toBe(4);
    expect(defaultResult.items.map((entry) => `${entry.server.id}:${entry.tool.name}`)).toEqual([
      "github:issue_read",
      "provider:claude:slack:list_channels",
      "github:add_issue_comment",
      "github:inspect_meta",
    ]);

    const searched = buildTaskEntries(servers, "issue_read");
    expect(searched.total).toBe(1);
    expect(searched.items[0]?.label).toBe("Read issue");

    const capped = buildTaskEntries([github], "", 2);
    expect(capped.total).toBe(3);
    expect(capped.items).toHaveLength(2);
  });

  it("computes pending changes only for managed servers and ignores no-ops and unknown tools", () => {
    const changes = new Map<string, ToolGuideRule>([
      ["issue_read", "allow"],
      ["add_issue_comment", "ask"],
      ["missing_tool", "off"],
    ]);
    expect(computePendingChanges(github, changes)).toEqual([
      {
        tool: "issue_read",
        title: "Read issue",
        from: "ask",
        to: "allow",
      },
    ]);
    expect(computePendingChanges(provider, new Map([["list_channels", "off"]]))).toEqual([]);
    expect(computePendingChanges(null, changes)).toEqual([]);
  });

  it("formats display helpers cleanly for edge values and large lists", () => {
    expect(humanizeToolName("add_issue_comment")).toBe("Add issue comment");
    expect(romanNumeral(0)).toBe("i");
    expect(romanNumeral(3)).toBe("iv");
    expect(romanNumeral(13)).toBe("xiv");
    expect(romanNumeral(99)).toBe("100");
    expect(accountInitials("maya-chen")).toBe("MC");
    expect(accountInitials("alex")).toBe("AL");
    expect(formatDurationMs(412.6)).toBe("413 ms");
    expect(formatDurationMs(-5)).toBe("0 ms");
    expect(formatClockTime("not-a-timestamp")).toBe("not-a-timestamp");
    expect(formatClockTime("2026-12-18T17:09:00.000Z")).not.toBe("");
  });
});
