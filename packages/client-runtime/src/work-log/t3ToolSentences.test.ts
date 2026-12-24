import {
  resolveT3McpToolDefinition,
  T3_MCP_TOOL_NAMES,
} from "@t3tools/shared/t3McpToolPresentation";
import { expect, it } from "vite-plus/test";

import { T3_TOOL_SENTENCES } from "./t3ToolSentences.ts";

// A key that matches no tool is dead: its row silently falls back to untranslated English.
it("keys every sentence by the labels of an existing tool", () => {
  const labels = new Set(
    [
      ...[...T3_MCP_TOOL_NAMES].map((name) => resolveT3McpToolDefinition(name)!),
      // A list call with a query reads as a search.
      resolveT3McpToolDefinition("pull_request_list", { query: "is:open" })!,
      // Saving a null server removes it.
      resolveT3McpToolDefinition("t3_mcp_server_update", { server: null })!,
    ].map((definition) => definition.labels.join("\n")),
  );
  expect([...T3_TOOL_SENTENCES.keys()].filter((key) => !labels.has(key))).toEqual([]);
});
