import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, McpServerName } from "@t3tools/contracts";

import { gatewayCandidate, gatewayStillAllows } from "./mcpGatewayPolicy.ts";

const settingsWith = (url: string, authorization: string) => ({
  ...DEFAULT_SERVER_SETTINGS,
  mcpGatewayEnabled: true,
  mcpServers: {
    [McpServerName.make("notes")]: {
      enabled: true,
      transport: {
        type: "http" as const,
        url,
        headers: [{ name: "Authorization", value: authorization, sensitive: true }],
      },
    },
  },
});

const routed = {
  name: McpServerName.make("notes"),
  transport: {
    type: "http" as const,
    url: "https://notes.example/mcp",
    headers: [{ name: "Authorization", value: "Bearer abc123", sensitive: true }],
  },
};

it("allows a route whose config is the configured one with its references expanded", () => {
  const thread = { projectId: null };
  // Sessions route the expanded config; settings keep the references.
  assert.isTrue(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Bearer ${TOKEN}"), thread, routed, null),
  );
  assert.isTrue(
    gatewayStillAllows(
      settingsWith("https://notes.example/mcp", "Bearer abc123"),
      thread,
      routed,
      null,
    ),
  );
  // A changed literal ends the route, as before.
  assert.isFalse(
    gatewayStillAllows(
      settingsWith("https://notes.example/mcp", "Bearer other"),
      thread,
      routed,
      null,
    ),
  );
  assert.isFalse(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Token ${TOKEN}"), thread, routed, null),
  );
});

it("lets a role narrow the thread's servers, even ones Claude brought itself", () => {
  const settings = settingsWith("https://notes.example/mcp", "Bearer abc123");
  // The thread's own switch can't give back a server its role leaves out.
  const thread = { projectId: null, toolOverrides: { mcpServers: { notes: true } } };
  const fromClaude = {
    name: "notes",
    transport: { type: "stdio" as const, command: "notes-mcp", args: [], env: [] },
    fromClaude: true,
  };
  const mode = "full-access" as const;
  for (const [role, allowed] of [
    [null, true],
    [{ permissionMode: mode }, true],
    [{ permissionMode: mode, allowedMcpServers: ["notes"] }, true],
    [{ permissionMode: mode, allowedMcpServers: ["other"] }, false],
    [{ permissionMode: mode, allowedMcpServers: [] }, false],
    [{ permissionMode: "read-only" as const, allowedMcpServers: ["notes"] }, false],
  ] as const) {
    assert.equal(gatewayStillAllows(settings, thread, routed, role), allowed);
    assert.equal(gatewayStillAllows(settings, thread, fromClaude, role), allowed);
    assert.equal(gatewayCandidate(settings, thread, "notes", role) !== undefined, allowed);
  }
});
