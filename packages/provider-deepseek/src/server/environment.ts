import type { AcpSpawnInput } from "@t3tools/provider-acp/server/AcpSessionRuntime";
import type { ResolvedInstallation } from "@t3tools/provider-core/server/managedInstallation";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { ADAPTER_PACKAGE, HARNESS_PACKAGE } from "./release.ts";

export type DeepSeekComponentId = "node" | "harness" | "adapter";
export type DeepSeekInstallation = ResolvedInstallation<DeepSeekComponentId>;

const API_KEY_VARIABLE = "DEEPSEEK_API_KEY";
const ALLOW_API_KEY_VARIABLE = "DSH_ACP_ALLOW_API_KEY";
const HOME_VARIABLE = "DSH_HOME";

const readVariable = (environment: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform) =>
  (platform === "win32"
    ? Object.entries(environment).find(([key]) => key.toUpperCase() === name)?.[1]
    : environment[name]
  )?.trim() || undefined;

export const hasEnvironmentApiKey = (environment: NodeJS.ProcessEnv, platform: NodeJS.Platform) =>
  readVariable(environment, API_KEY_VARIABLE, platform) !== undefined;

/** Where Harness puts its temporary folders on Windows, found the way Node.js finds it. */
export const windowsTempFolder = (environment: NodeJS.ProcessEnv): string | undefined => {
  const read = (name: string) => readVariable(environment, name, "win32");
  const windows = read("SYSTEMROOT") ?? read("WINDIR");
  return read("TEMP") ?? read("TMP") ?? (windows && `${windows}\\temp`);
};

/** Harness's own order: the setting, then DSH_HOME, then `~/.dsh`. */
export const resolveHarnessHome = Effect.fn("DeepSeekHarness.resolveHome")(function* (
  homePath: string,
  environment: NodeJS.ProcessEnv,
) {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const userHome =
    readVariable(environment, platform === "win32" ? "USERPROFILE" : "HOME", platform) ??
    (yield* HostProcess.HomeDirectory);
  const configured = homePath || readVariable(environment, HOME_VARIABLE, platform);
  return path.resolve(
    configured ? expandHomePath(configured, userHome) : path.join(userHome, ".dsh"),
  );
});

/** One name for a home however it is spelled, so instances that share it share its sign-in. */
export const harnessHomeKey = Effect.fn("DeepSeekHarness.homeKey")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  // A home that does not exist yet is named by its nearest existing folder.
  let existing = home;
  const missing: Array<string> = [];
  let real = yield* fs.realPath(existing).pipe(Effect.orElseSucceed(() => undefined));
  while (real === undefined && path.dirname(existing) !== existing) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
    real = yield* fs.realPath(existing).pipe(Effect.orElseSucceed(() => undefined));
  }
  const key = path.join(real ?? existing, ...missing);
  return platform === "win32" ? key.toLowerCase() : key;
});

/**
 * The adapter's environment. The key variables follow only the "Allow API key billing" setting:
 * whatever the server, the instance or the workspace sets for them is dropped first.
 */
export function harnessEnvironment(input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly path: Path.Path;
  readonly installation: DeepSeekInstallation;
  readonly home: string;
  readonly allowApiKeyBilling: boolean;
  /** Sign-in works from any device here, while the adapter withholds it from SSH sessions. */
  readonly forSignIn?: boolean;
}): NodeJS.ProcessEnv {
  const dropped = new Set([
    ALLOW_API_KEY_VARIABLE,
    HOME_VARIABLE,
    "DSH_ACP_ROOT",
    "DSH_ACP_ACCOUNT_AUTH",
    ...(input.allowApiKeyBilling ? [] : [API_KEY_VARIABLE]),
    ...(input.forSignIn === true ? ["SSH_CONNECTION", "SSH_TTY"] : []),
  ]);
  const kept = Object.entries(input.environment).filter(
    ([name]) => !dropped.has(input.platform === "win32" ? name.toUpperCase() : name),
  );
  return {
    ...Object.fromEntries(kept),
    [HOME_VARIABLE]: input.home,
    DSH_ACP_ROOT: packageDirectory(input.installation.components.harness, input.path),
    DSH_ACP_ACCOUNT_AUTH: "1",
    ...(input.allowApiKeyBilling ? { [ALLOW_API_KEY_VARIABLE]: "1" } : {}),
  };
}

/** A managed component is a version folder; an existing one is the package folder itself. */
function packageDirectory(
  component: DeepSeekInstallation["components"]["harness" | "adapter"],
  path: Path.Path,
): string {
  if (component.source === "external") return component.path;
  const name = component.id === "harness" ? HARNESS_PACKAGE : ADAPTER_PACKAGE;
  return path.join(component.path, "node_modules", ...name.split("/"));
}

export const nodeExecutable = (
  component: DeepSeekInstallation["components"]["node"],
  path: Path.Path,
  platform: NodeJS.Platform,
) => path.join(component.path, ...(platform === "win32" ? ["node.exe"] : ["bin", "node"]));

export const adapterEntry = (installation: DeepSeekInstallation, path: Path.Path) =>
  path.join(packageDirectory(installation.components.adapter, path), "src", "cli.js");

export function harnessSpawn(input: {
  readonly installation: DeepSeekInstallation;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly path: Path.Path;
  readonly platform: NodeJS.Platform;
}): AcpSpawnInput {
  const { components } = input.installation;
  return {
    command: nodeExecutable(components.node, input.path, input.platform),
    args: [adapterEntry(input.installation, input.path)],
    cwd: input.cwd,
    env: input.environment,
    shell: false,
  };
}
