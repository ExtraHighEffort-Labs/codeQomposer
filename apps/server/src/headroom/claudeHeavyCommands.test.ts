import { describe, expect, it } from "vite-plus/test";
import { claudeHeavyCommandAccess } from "./claudeHeavyCommands.ts";

describe("claudeHeavyCommandAccess", () => {
  it.each([
    [
      "no rules",
      [{}, '{"permissions":{"deny":["Read(./.env)"],"allow":["Bash(npm test)"]}}'],
      "all",
    ],
    ["a deny rule on commands", [{ permissions: { deny: ["Bash(npm run build:*)"] } }], "approved"],
    ["an ask rule on commands", ['{"permissions":{"ask":["PowerShell"]}}'], "approved"],
    [
      "another hook that can rewrite commands",
      [{ hooks: { PreToolUse: [{ matcher: "Edit|Bash", hooks: [] }] } }],
      "approved",
    ],
    ["a hook on other tools", [{ hooks: { PreToolUse: [{ matcher: "Edit", hooks: [] }] } }], "all"],
    ["Claude's sandbox", [{}, { sandbox: { enabled: true } }], "none"],
    ["policy this cannot read", [{ policyHelper: { path: "/policy" } }], "none"],
    ["unreadable settings", ["{ not json"], "none"],
  ] as const)("with %s", (_name, settings, expected) => {
    expect(claudeHeavyCommandAccess(settings)).toBe(expected);
  });
});
