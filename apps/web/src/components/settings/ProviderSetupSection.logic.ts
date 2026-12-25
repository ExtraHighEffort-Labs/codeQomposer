import type { ProviderAuthState, ProviderInstallState, ServerProvider } from "@t3tools/contracts";

/**
 * What a provider's sign-in amounts to right now. `hasAccount` is the last account known, which a
 * running or failed change leaves in place; only `signedIn` may be shown as a result.
 */
export function describeSignIn(
  provider: Pick<ServerProvider, "auth"> | undefined,
  auth: ProviderAuthState | null,
) {
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const hasAccount =
    provider?.auth.status === "authenticated" ||
    (provider?.auth.status === "unknown" && auth?.phase === "succeeded");
  return { active, hasAccount, signedIn: hasAccount && !active && auth?.phase !== "failed" };
}

/** "unknown" until the first install snapshot, so no source is claimed before it is known. */
export type RuntimeSource = "managed" | "separate" | "none" | "unknown";
export type RuntimeAction = "install" | "update" | "repair" | "retry" | "remove";

export interface RuntimeView {
  readonly source: RuntimeSource;
  readonly version: string | null;
  readonly latest: string | null;
  readonly path: string | null;
  /** Each action this runtime offers, with why it can't run now when it can't. */
  readonly actions: ReadonlyArray<{
    readonly id: RuntimeAction;
    readonly unavailable: "separate" | "cannot-install" | null;
  }>;
}

/**
 * What can be done with the runtime. One installed apart from codeQomposer keeps Remove visible but
 * unavailable. With a custom path, `canInstall` is true only for a provider that installs around it.
 * Without a managed runtime the vendor's installer puts the CLI on PATH, so it is only offered
 * while the CLI is missing: it stops at an installed one.
 */
export function describeRuntime(input: {
  readonly installation: ProviderInstallState | null;
  readonly providerInstalled: boolean;
  readonly providerVersion: string | null;
  readonly canInstall: boolean;
  readonly binaryPath: string | undefined;
  readonly managedRuntime: boolean;
}): RuntimeView {
  const { installation } = input;
  const customPath = input.binaryPath?.trim() || null;
  const managedVersion = customPath === null ? (installation?.installedVersion ?? null) : null;
  const separate =
    customPath !== null ||
    installation?.source === "local" ||
    (installation !== null && input.providerInstalled && managedVersion === null);
  const source: RuntimeSource = separate
    ? "separate"
    : managedVersion
      ? "managed"
      : installation === null
        ? "unknown"
        : "none";
  const version =
    source === "managed" ? managedVersion : input.providerInstalled ? input.providerVersion : null;
  const latest =
    installation?.version && installation.version !== version ? installation.version : null;
  const active =
    installation?.phase === "downloading" ||
    installation?.phase === "extracting" ||
    installation?.phase === "verifying";
  const actions: Array<RuntimeView["actions"][number]> = [];
  const missing = !input.providerInstalled && !installation?.installedVersion;
  if (!active && (input.managedRuntime || missing)) {
    const failed = installation?.phase === "failed" || installation?.phase === "cancelled";
    // The server runs a compatible local copy as it is, so a download would change nothing.
    const runsLocalCopy =
      installation?.source === "local" &&
      installation.installedVersion !== null &&
      !installation.canRemove;
    const start: RuntimeAction = installation?.installedVersion
      ? latest
        ? "update"
        : "repair"
      : failed
        ? "retry"
        : "install";
    if (input.canInstall && !runsLocalCopy) actions.push({ id: start, unavailable: null });
    else if (source === "none") actions.push({ id: "install", unavailable: "cannot-install" });
    // Removing deletes only codeQomposer's own download, even while a separate copy runs.
    if (installation?.canRemove) actions.push({ id: "remove", unavailable: null });
    // With an install on offer nothing runs yet, so there is no copy to explain.
    else if (source === "separate" && !(missing && actions.length > 0))
      actions.push({ id: "remove", unavailable: "separate" });
  }
  return {
    source,
    version,
    latest,
    path: customPath ?? installation?.executablePath ?? null,
    actions,
  };
}

/** What a confirmation was asked about; any change makes the question stale. */
export function runtimeSnapshot(installation: ProviderInstallState | null, view: RuntimeView) {
  return JSON.stringify([
    installation?.phase ?? null,
    installation?.installedVersion ?? null,
    installation?.version ?? null,
    installation?.canRemove ?? null,
    view.source,
    view.path,
  ]);
}
