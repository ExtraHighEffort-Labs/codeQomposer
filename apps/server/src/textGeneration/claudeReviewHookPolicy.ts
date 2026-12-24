// oxlint-disable effecttsgo/node-builtin-import -- standalone metadata worker, with the same environment as the review CLI.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import { resolveSettings, type Settings } from "@anthropic-ai/claude-agent-sdk";

type ReviewHookPolicy = "isolated" | "managed-hooks" | "managed-plugin" | "dynamic" | "unknown";

const decodePolicyDocument = Schema.decodeUnknownSync(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);

function readPolicy(settings: Settings): ReviewHookPolicy {
  if (
    settings.policyHelper ||
    settings.forceRemoteSettingsRefresh ||
    settings.env?.CLAUDE_CONFIG_DIR
  )
    return "dynamic";
  if (
    settings.env?.CLAUDE_CODE_OAUTH_TOKEN ||
    settings.env?.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR ||
    settings.env?.ANTHROPIC_PROFILE
  )
    return "dynamic";
  if (settings.disableAllHooks === true) return "isolated";
  if (
    settings.disableAllHooks === false ||
    Object.values(settings.hooks ?? {}).some((entries) => entries.length > 0)
  )
    return "managed-hooks";
  if (Object.values(settings.enabledPlugins ?? {}).some((value) => value !== false))
    return "managed-plugin";
  return "isolated";
}

// A dropped or unreadable endpoint policy must not look like an unmanaged machine.
async function validateEndpointFiles(): Promise<void> {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone SDK worker checks its own operating system.
  const platform = process.platform;
  const dir =
    platform === "win32"
      ? NodePath.join(process.env.ProgramFiles || "C:\\Program Files", "ClaudeCode")
      : platform === "darwin"
        ? "/Library/Application Support/ClaudeCode"
        : "/etc/claude-code";
  const dropIns = NodePath.join(dir, "managed-settings.d");
  const names = await NodeFSP.readdir(dropIns).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const main = NodePath.join(dir, "managed-settings.json");
  for (const file of [
    main,
    ...names
      .filter((n) => !n.startsWith(".") && n.endsWith(".json"))
      .map((n) => NodePath.join(dropIns, n)),
  ]) {
    const text = await NodeFSP.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" && file === main) return undefined;
      throw error;
    });
    if (text !== undefined) decodePolicyDocument(text);
  }
}

export async function reviewHookPolicy(cwd: string): Promise<ReviewHookPolicy> {
  try {
    await validateEndpointFiles();
    const dir = process.env.CLAUDE_CONFIG_DIR || NodePath.join(NodeOS.homedir(), ".claude");
    const contents = await NodeFSP.readFile(
      NodePath.resolve(cwd, dir, "remote-settings.json"),
      "utf8",
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    // The SDK doesn't initialize remote-cache eligibility in the host. A cached document
    // must neither hide endpoint policy nor be silently omitted when the CLI would use it.
    const documents: Settings[] = [{}];
    if (contents !== undefined) {
      const cached = decodePolicyDocument(contents);
      // An unreadable or newer cache format cannot attest to the absence of managed hooks.
      if ("settings" in cached || "managedSettings" in cached) return "unknown";
      documents.push(cached);
    }
    for (const serverManagedSettings of documents) {
      const policy = await resolveSettings({ cwd, settingSources: [], serverManagedSettings });
      const decision = readPolicy(policy.effective);
      if (decision !== "isolated") return decision;
    }
    return "isolated";
  } catch {
    return "unknown";
  }
}
