import type { ProviderInstallState } from "@t3tools/contracts";
import { ProviderInstallationError } from "@t3tools/provider-core/server/installation";
import type { ResolvedComponent } from "@t3tools/provider-core/server/managedInstallation";
import { newestGitHubRelease } from "@t3tools/provider-core/server/managedInstallationRelease";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import { satisfiesSemverRange } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";

import { ZCODE_DRIVER_KIND } from "./constants.ts";
import type { ZCodeInstallation } from "./installation.ts";
import { ZCODE_ADAPTER_RANGE, ZCODE_ADAPTER_REPOSITORY, zcodeAdapterAsset } from "./release.ts";

const manualOnly = makeManualOnlyProviderMaintenanceCapabilities({
  provider: ZCODE_DRIVER_KIND,
  packageName: null,
});

const isRunning = (state: ProviderInstallState) =>
  state.phase === "downloading" || state.phase === "extracting" || state.phase === "verifying";

/** Runs the install that Settings runs, and follows it to its end. */
const runManagedUpdate = (installation: ZCodeInstallation["Service"]) =>
  Effect.fn("ZCode.updateAdapter")(function* (
    onProgress: (message: string) => Effect.Effect<void>,
  ) {
    const started = yield* installation.start;
    const finished = yield* installation.changes.pipe(
      Stream.takeUntil((state) => state.operationId !== started.operationId || !isRunning(state)),
      Stream.changesWith((previous, next) => previous.message === next.message),
      Stream.tap((state) =>
        state.message !== null && isRunning(state) ? onProgress(state.message) : Effect.void,
      ),
      Stream.runLast,
      Effect.map(Option.getOrElse(() => started)),
    );
    if (finished.phase === "succeeded") return;
    return yield* new ProviderInstallationError({
      operation: "update",
      detail: finished.message ?? "The ZCode adapter could not be updated. Try again.",
    });
  });

/** What the adapter's own updater would install, or null when this driver could not use it. */
const lookupChannelRelease = newestGitHubRelease({
  repository: ZCODE_ADAPTER_REPOSITORY,
  // Any version: its updater takes the newest release, not the newest one that fits here.
  tagPattern: /^v(\d+\.\d+\.\d+)$/u,
  assetName: zcodeAdapterAsset,
}).pipe(
  Effect.map((release) =>
    release !== null && satisfiesSemverRange(release.version, ZCODE_ADAPTER_RANGE)
      ? release.version
      : null,
  ),
);

/**
 * Who updates the adapter that runs now. codeQomposer's own copy goes through its installer. One
 * from the adapter's Setup is the user's, with its own choice about automatic updates. Any update
 * action here would also be taken by codeQomposer's automatic updates, so they get the command.
 * ZCode Desktop updates itself and is never touched.
 */
export const resolveZCodeMaintenance = Effect.fn("ZCode.resolveMaintenance")(function* (input: {
  readonly installation: ZCodeInstallation["Service"];
  /** Null when no adapter is there. */
  readonly adapter: ResolvedComponent | null;
  readonly executable: string | null;
  readonly isCustomPath: boolean;
}): Effect.fn.Return<ProviderMaintenanceCapabilities, never, HttpClient.HttpClient> {
  const { adapter, executable, installation } = input;
  if (adapter === null || executable === null) return manualOnly;
  if (input.isCustomPath) {
    return makeManualOnlyProviderMaintenanceCapabilities({
      provider: ZCODE_DRIVER_KIND,
      packageName: null,
      installPath: executable,
    });
  }
  if (adapter.source === "managed") {
    const { version } = yield* installation.state;
    return {
      ...manualOnly,
      latestVersion: version,
      managedUpdate: { lockKey: "zcode-managed", run: runManagedUpdate(installation) },
    };
  }
  const http = yield* HttpClient.HttpClient;
  return {
    ...makeManualOnlyProviderMaintenanceCapabilities({
      provider: ZCODE_DRIVER_KIND,
      packageName: null,
      installPath: executable,
      // PowerShell runs a quoted path only after `&`.
      manualCommand: executable.includes(" ")
        ? `& "${executable}" --update`
        : `${executable} --update`,
      lookupLatestVersion: lookupChannelRelease.pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      ),
    }),
    requireVerifiedLatestVersion: true,
  };
});
