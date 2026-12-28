import { leaseShellCommand } from "@t3tools/provider-core/server/heavyCommand";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Which commands may be rewritten. "approved" covers those a person or T3 Code just allowed, which
 * Claude does not check again. "all" adds those Claude runs in full access without asking.
 */
export type ClaudeHeavyCommandAccess = "none" | "approved" | "all";

const Rules = Schema.optionalKey(Schema.Array(Schema.String));
const HookMatchers = Schema.Array(
  Schema.StructWithRest(Schema.Struct({ matcher: Schema.optionalKey(Schema.String) }), [
    Schema.Record(Schema.String, Schema.Unknown),
  ]),
);
const Settings = Schema.StructWithRest(
  Schema.Struct({
    permissions: Schema.optionalKey(
      Schema.StructWithRest(Schema.Struct({ deny: Rules, ask: Rules }), [
        Schema.Record(Schema.String, Schema.Unknown),
      ]),
    ),
    sandbox: Schema.optionalKey(
      Schema.StructWithRest(Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) }), [
        Schema.Record(Schema.String, Schema.Unknown),
      ]),
    ),
    hooks: Schema.optionalKey(
      Schema.StructWithRest(Schema.Struct({ PreToolUse: Schema.optionalKey(HookMatchers) }), [
        Schema.Record(Schema.String, Schema.Unknown),
      ]),
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const decodeSettings = Schema.decodeUnknownOption(Settings);
const decodeSettingsText = Schema.decodeUnknownOption(fromLenientJson(Settings));

const SHELL_TOOLS = ["Bash", "PowerShell"] as const;

function matchesShellTool(matcher: string | undefined): boolean {
  if (matcher === undefined || matcher === "" || matcher === "*") return true;
  try {
    const pattern = new RegExp(matcher);
    return SHELL_TOOLS.some((tool) => pattern.test(tool));
  } catch {
    return true;
  }
}

/**
 * Claude matches rules and other hooks against the command text, so a rewrite could slip past a
 * rule that names it. Settings that cannot be read allow nothing.
 */
export function claudeHeavyCommandAccess(
  settings: ReadonlyArray<string | object>,
): ClaudeHeavyCommandAccess {
  let access: ClaudeHeavyCommandAccess = "all";
  for (const source of settings) {
    const decoded =
      typeof source === "string" ? decodeSettingsText(source) : decodeSettings(source);
    if (Option.isNone(decoded)) return "none";
    const { permissions, sandbox, hooks, ...rest } = decoded.value;
    // The sandbox can block the helper's socket. The others mean policy this cannot see.
    if (
      sandbox?.enabled === true ||
      rest.policyHelper !== undefined ||
      rest.forceRemoteSettingsRefresh === true ||
      rest.managedSettings !== undefined ||
      rest.settings !== undefined
    ) {
      return "none";
    }
    if (
      [...(permissions?.deny ?? []), ...(permissions?.ask ?? [])].some((rule) =>
        /^\s*(?:Bash|PowerShell|\*)/i.test(rule),
      ) ||
      (hooks?.PreToolUse ?? []).some(({ matcher }) => matchesShellTool(matcher))
    ) {
      access = "approved";
    }
  }
  return access;
}

/** The tool input with its heavy commands leased, or undefined when it should run as written. */
export function leaseClaudeToolInput(
  toolName: string,
  toolInput: unknown,
): (Record<string, unknown> & { readonly command: string }) | undefined {
  if (toolName !== "Bash" && toolName !== "PowerShell") return undefined;
  if (typeof toolInput !== "object" || toolInput === null) return undefined;
  const command = Reflect.get(toolInput, "command");
  if (typeof command !== "string") return undefined;
  const leased = leaseShellCommand(command, toolName === "Bash" ? "posix" : "powershell");
  return leased === undefined ? undefined : { ...toolInput, command: leased };
}

/** Claude's own removal check reads the script, and one it cannot follow would now be refused. */
export const mentionsRemoval = (toolInput: { readonly command: string }): boolean =>
  /\b(?:rm|rmdir|unlink|del|erase|rd|ri|remove-item)\b/i.test(toolInput.command);
