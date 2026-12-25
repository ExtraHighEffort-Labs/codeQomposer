import { TextGenerationError } from "@t3tools/contracts";
import { type ProviderDriver, type ProviderInstance } from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeCachedProviderMaintenanceResolution,
} from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { acpSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { DeepSeekHarnessSettings } from "../settings.ts";
import type { DeepSeekHarnessAdapterDriverEnv } from "./adapter.ts";
import { makeDeepSeekHarnessAuth } from "./auth.ts";
import { makeHarnessBilling } from "./billedRoute.ts";
import type { DeepSeekInstance } from "./connection.ts";
import {
  DEEPSEEK_HARNESS_NAME,
  DEEPSEEK_HARNESS_PROVIDER,
  DeepSeekHarnessCapabilities,
} from "./constants.ts";
import { harnessHomeKey, resolveHarnessHome } from "./environment.ts";
import { DeepSeekHarnessInstallation } from "./installation.ts";
import { resolveDeepSeekMaintenance } from "./maintenance.ts";
import { DEFAULT_MODEL_SLUG, FLASH_MODEL } from "./models.ts";
import { makeSessionManagement } from "./sessions.ts";
import {
  buildInitialDeepSeekSnapshot,
  checkDeepSeekHarnessStatus,
  type DiscoveredModels,
} from "./status.ts";

const decodeSettings = Schema.decodeSync(DeepSeekHarnessSettings);

// A title or commit message would be billed work the user did not ask this provider for.
const unsupportedTextGeneration: ProviderTextGeneration = (() => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: `${DEEPSEEK_HARNESS_NAME} does not write titles or commit messages.`,
      }),
    );
  return {
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateThreadTitle: () => unsupported("generateThreadTitle"),
    generateReviewGuide: () => unsupported("generateReviewGuide"),
    generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
  };
})();

export type DeepSeekHarnessDriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | DeepSeekHarnessAdapterDriverEnv
  | DeepSeekHarnessInstallation
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions;

export const DeepSeekHarnessDriver: ProviderDriver<
  DeepSeekHarnessSettings,
  DeepSeekHarnessDriverEnv
> = {
  driverKind: DEEPSEEK_HARNESS_PROVIDER,
  metadata: { displayName: DEEPSEEK_HARNESS_NAME, supportsMultipleInstances: true },
  configSchema: DeepSeekHarnessSettings,
  defaultConfig: () => decodeSettings({}),
  create: Effect.fn("DeepSeekHarnessDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const installation = yield* DeepSeekHarnessInstallation;
    const settings = { ...config, enabled } satisfies DeepSeekHarnessSettings;
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      environment,
      yield* HostProcess.Environment,
    );
    const home = yield* resolveHarnessHome(settings.homePath, processEnvironment);
    const homeKey = yield* harnessHomeKey(home);
    const instance: DeepSeekInstance = {
      settings,
      environment: processEnvironment,
      home,
      cwd: host.paths.stateDir,
      installation,
    };
    // Conversations live in the Harness home, so any instance on that home can continue them.
    const continuationIdentity = {
      driverKind: DEEPSEEK_HARNESS_PROVIDER,
      continuationKey: `${DEEPSEEK_HARNESS_PROVIDER}:home:${homeKey}`,
    };
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DEEPSEEK_HARNESS_PROVIDER,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });

    const discovered = yield* Ref.make<DiscoveredModels>([]);
    const resolveMaintenance = yield* makeCachedProviderMaintenanceResolution(
      resolveDeepSeekMaintenance(settings, installation),
    );
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(settings);
    const snapshot = yield* makeManagedServerProvider<
      ProviderSnapshotSettings<DeepSeekHarnessSettings>
    >({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (current) =>
        buildInitialDeepSeekSnapshot(current.provider, installation.unsupported).pipe(
          Effect.map(stampIdentity),
        ),
      checkProvider: Ref.get(discovered).pipe(
        Effect.flatMap((models) => checkDeepSeekHarnessStatus(instance, models)),
        Effect.map(stampIdentity),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
      awaitEnrichmentOnRefresh: true,
      enrichSnapshot: Effect.fn("DeepSeekHarnessDriver.enrichSnapshot")(
        function* ({ settings: current, snapshot: checked, publishSnapshot }) {
          const { enableProviderUpdateChecks } = current;
          if (!enableProviderUpdateChecks || !checked.installed) return;
          yield* publishSnapshot(
            yield* enrichProviderSnapshotWithVersionAdvisory(checked, yield* resolveMaintenance(), {
              enableProviderUpdateChecks,
            }),
          );
        },
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DEEPSEEK_HARNESS_PROVIDER,
            instanceId,
            detail: "Failed to build the DeepSeek Harness snapshot.",
            cause,
          }),
      ),
    );

    const { useAccount } = yield* makeHarnessBilling(home);
    const auth = yield* makeDeepSeekHarnessAuth({
      instanceId,
      instance,
      homeKey,
      onSignedIn: useAccount.pipe(Effect.ignore({ log: true })),
      onChanged: snapshot.refresh.pipe(Effect.asVoid),
    });

    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: DEEPSEEK_HARNESS_PROVIDER,
      getCapabilities: () => Effect.succeed(DeepSeekHarnessCapabilities),
      planSelectionTransition: (transition) => Effect.succeed(acpSelectionTransition(transition)),
      loadModule: () => import("./adapter.ts"),
      create: ({ makeDeepSeekHarnessAdapterDriver }) =>
        makeDeepSeekHarnessAdapterDriver(instance, {
          defaultModel: snapshot.getSnapshot.pipe(
            Effect.map(
              ({ models }) =>
                models.find((model) => model.slug === DEFAULT_MODEL_SLUG)?.aliases?.[0] ??
                FLASH_MODEL,
            ),
          ),
          onModels: (models) => Ref.set(discovered, models),
          ...(auth.withAccess === undefined ? {} : { withAccess: auth.withAccess }),
        }).create({
          instanceId,
          displayName,
          accentColor,
          environment,
          enabled,
          config: settings,
        }),
    });

    return {
      instanceId,
      driverKind: DEEPSEEK_HARNESS_PROVIDER,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration: unsupportedTextGeneration,
      auth,
      ...(installation.unsupported === null
        ? { installation: installation.controllerFor(settings) }
        : {}),
      acpSessionManagement: yield* makeSessionManagement(instance, auth.logout(Effect.void)),
    } satisfies ProviderInstance;
  }),
};
