import type { ProviderInstallState } from "@t3tools/contracts";
import { ProviderInstallationError } from "@t3tools/provider-core/server/installation";
import type { ProviderInstallationController } from "@t3tools/provider-core/server/installation";
import type { ProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenance";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { DeepSeekHarnessSettings } from "../settings.ts";
import { DEEPSEEK_HARNESS_NAME, DEEPSEEK_HARNESS_PROVIDER } from "./constants.ts";
import { type DeepSeekHarnessInstallation, describeVersion } from "./installation.ts";

const MANUAL = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DEEPSEEK_HARNESS_PROVIDER,
  packageName: null,
});

const isFinished = (state: ProviderInstallState) =>
  state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled";

/** Runs the installer and follows the operation it started, which another client may cancel. */
const runUpdate = Effect.fn("DeepSeekHarness.runUpdate")(function* (
  installation: ProviderInstallationController,
  onProgress: (message: string) => Effect.Effect<void>,
) {
  const { operationId } = yield* installation.start;
  yield* installation.changes.pipe(
    Stream.filter((state) => state.operationId === operationId),
    Stream.tap((state) => (state.message === null ? Effect.void : onProgress(state.message))),
    Stream.takeUntil(isFinished),
    Stream.runForEach((state) =>
      state.phase === "failed" || state.phase === "cancelled"
        ? Effect.fail(
            new ProviderInstallationError({
              operation: "update",
              detail: state.message ?? `${DEEPSEEK_HARNESS_NAME} was not updated. Try again.`,
            }),
          )
        : Effect.void,
    ),
  );
});

/**
 * One click updates what codeQomposer installed. A copy the user installed stays theirs: they get
 * the exact command, which names the official release file and never the npm name.
 */
export const resolveDeepSeekMaintenance = Effect.fn("DeepSeekHarness.resolveMaintenance")(
  function* (
    settings: DeepSeekHarnessSettings,
    installation: DeepSeekHarnessInstallation["Service"],
  ): Effect.fn.Return<ProviderMaintenanceCapabilities> {
    const resolved = yield* installation.overridesFor(settings).pipe(
      Effect.flatMap(installation.resolve),
      Effect.orElseSucceed(() => null),
    );
    if (resolved === null) return MANUAL;
    const { adapter, harness, node } = resolved.components;
    if (adapter.source === "external") {
      const latest = yield* installation.latestAdapter;
      return {
        ...makeManualOnlyProviderMaintenanceCapabilities({
          provider: DEEPSEEK_HARNESS_PROVIDER,
          packageName: null,
          installPath: adapter.path,
          ...(latest ? { manualCommand: `npm install -g ${latest.url}` } : {}),
        }),
        // Described like the installed version, whose Harness and Node.js the command leaves alone.
        latestVersion: latest
          ? describeVersion({
              adapter: latest.version,
              harness: harness.version,
              node: node.version,
            })
          : null,
        compareVersions: () =>
          latest ? compareSemverVersions(adapter.version, latest.version) : 0,
      };
    }
    const controller = installation.controllerFor(settings);
    yield* installation.checkForUpdate;
    const state = yield* controller.state;
    return {
      ...MANUAL,
      latestVersion: state.version,
      // The installer never offers an older release, so any other version is a newer one.
      compareVersions: (current, latest) => (current === latest ? 0 : -1),
      managedUpdate: {
        lockKey: `${DEEPSEEK_HARNESS_PROVIDER}-managed`,
        run: (onProgress) => runUpdate(controller, onProgress),
      },
    };
  },
);
