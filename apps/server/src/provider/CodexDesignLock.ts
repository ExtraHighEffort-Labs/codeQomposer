import type * as CodexSchema from "effect-codex-app-server/schema";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";

export const CODEX_DESIGN_PROFILE = "codeqomposer-design";

/** The first Codex known to keep its sandbox, whatever the saved rules, while any read is denied. */
const FIRST_LOCKING_VERSION = "0.166.0";

/**
 * A saved allow rule runs its command outside Codex's sandbox, unless the permission profile denies
 * a read. Nothing matches this pattern, so every file stays readable.
 */
const NEVER_MATCHED_PATTERN = "~/.codeqomposer-design-lock/*";

type CodexConfig = CodexSchema.V2ConfigReadResponse["config"];
type JsonRecord = Readonly<Record<string, Schema.Json>>;

const isRecord = (value: unknown): value is JsonRecord => Predicate.isObject(value);

export interface CodexDesignLock {
  /** Codex knows the settings that lock the project and take its subagent tools away. */
  readonly supported: boolean;
  /** Why saved allow rules can still leave the sandbox. Null: they can't. */
  readonly gap: string | null;
}

export function codexDesignLock(input: {
  readonly version: string | undefined;
  readonly isWindows: boolean;
  readonly config: CodexConfig;
  readonly requirements: CodexSchema.V2ConfigRequirementsReadResponse | undefined;
}): CodexDesignLock {
  const { version, config } = input;
  if (
    version === undefined ||
    parseSemver(version) === null ||
    compareSemverVersions(version, FIRST_LOCKING_VERSION) < 0
  ) {
    return {
      supported: false,
      gap: "Commands you always allow in Codex can still change files. Update Codex to lock the project.",
    };
  }
  const profiles = input.requirements?.requirements?.allowedPermissionProfiles;
  if (profiles && profiles[CODEX_DESIGN_PROFILE] !== true) {
    return {
      supported: true,
      gap: "Commands you always allow in Codex can still change files, because your organization's Codex settings don't allow the profile that locks the project.",
    };
  }
  const { windows, features } = config;
  const sandbox = isRecord(windows) ? windows.sandbox : undefined;
  const elevated =
    sandbox === "elevated" ||
    (sandbox == null && isRecord(features) && features.elevated_windows_sandbox === true);
  // The unelevated sandbox refuses to run any command under a profile that denies a read.
  if (input.isWindows && !elevated) {
    return {
      supported: true,
      gap: "Commands you always allow in Codex can still change files, because Codex uses its unelevated Windows sandbox.",
    };
  }
  return { supported: true, gap: null };
}

/** The reads the user's own permission profile denies, which Design's profile replaces. */
function deniedReads(config: CodexConfig): Record<string, Schema.Json> {
  const profiles = isRecord(config.permissions) ? config.permissions : {};
  const filesystem: Record<string, Schema.Json> = {};
  const visited = new Set<unknown>();
  let name: unknown = config.default_permissions;
  while (typeof name === "string" && !visited.has(name)) {
    visited.add(name);
    const profile = profiles[name];
    if (!isRecord(profile)) break;
    for (const [path, access] of Object.entries(
      isRecord(profile.filesystem) ? profile.filesystem : {},
    )) {
      const nearer = filesystem[path];
      filesystem[path] =
        nearer === undefined
          ? access
          : isRecord(nearer) && isRecord(access)
            ? { ...access, ...nearer }
            : nearer;
    }
    name = profile.extends;
  }
  const isDenied = (access: unknown) => access === "deny" || access === "none";
  return Object.fromEntries(
    Object.entries(filesystem).flatMap(([path, access]): Array<[string, Schema.Json]> => {
      if (path === "glob_scan_max_depth" ? typeof access === "number" : isDenied(access)) {
        return [[path, access]];
      }
      if (!isRecord(access)) return [];
      const denied = Object.entries(access).filter(([, nested]) => isDenied(nested));
      return denied.length === 0 ? [] : [[path, Object.fromEntries(denied)]];
    }),
  );
}

/** Thread config for a Design turn, beside the MCP servers it may keep. */
export function codexDesignThreadConfig(
  lock: CodexDesignLock,
  config: CodexConfig,
): Record<string, Schema.Json> {
  return {
    "features.connectors": false,
    "features.apps": false,
    "features.plugins": false,
    // A subagent from a Code turn keeps the access it started with. Turning subagents off as a
    // feature would keep them off in the thread's later Code turns.
    "agents.max_depth": 0,
    ...(lock.supported
      ? {
          "features.multi_agent_v2": { disable_native_tools: true },
          "features.agent_message_board": false,
        }
      : {}),
    ...(lock.gap === null
      ? {
          default_permissions: CODEX_DESIGN_PROFILE,
          [`permissions.${CODEX_DESIGN_PROFILE}`]: {
            extends: ":read-only",
            filesystem: { ...deniedReads(config), [NEVER_MATCHED_PATTERN]: "deny" },
          },
        }
      : {}),
  };
}
