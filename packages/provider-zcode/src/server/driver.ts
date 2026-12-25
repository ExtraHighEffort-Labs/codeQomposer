import {
  AcpRegistryOperationError,
  ProviderSetupError,
  TextGenerationError,
} from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import {
  loadProviderModule,
  makeLazyProviderAdapter,
} from "@t3tools/provider-core/server/lazyAdapter";
import { enrichProviderSnapshotWithVersionAdvisory } from "@t3tools/provider-core/server/maintenanceResolver";
import type { ResolvedComponent } from "@t3tools/provider-core/server/managedInstallation";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { acpSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { withUsageAccess } from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";

import { ZCodeSettings } from "../settings.ts";
import type { ZCodeAdapterEnv } from "./adapter.ts";
import { launchZCodeDesktop, makeZCodeAuth } from "./auth.ts";
import { ZCODE_DISPLAY_NAME, ZCODE_DRIVER_KIND, ZCodeProviderCapabilities } from "./constants.ts";
import { runZCodeDoctor, type ZCodeCheck } from "./doctor.ts";
import { ZCODE_SIGN_IN_REQUIRED } from "./failure.ts";
import { desktopElsewhereText, ZCodeInstallation, zcodeExecutable } from "./installation.ts";
import { resolveZCodeMaintenance } from "./maintenance.ts";
import type { ZCodeCatalog } from "./probe.ts";
import {
  buildInitialZCodeSnapshot,
  buildZCodeSnapshot,
  zcodeAuthLabel,
  type ZCodeStatus,
} from "./status.ts";
import { readZCodeUsage, type ZCodeUsage, zcodeUsageOf } from "./usageLimits.ts";

const decodeSettings = Schema.decodeSync(ZCodeSettings);

/** Every request ZCode makes uses the user's plan, so none is made in the background. */
const noTextGeneration: ProviderTextGeneration = (() => {
  const refuse = (operation: string) => () =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: "ZCode does not write titles or commit messages. Choose another provider for them.",
      }),
    );
  return {
    generateCommitMessage: refuse("generateCommitMessage"),
    generatePrContent: refuse("generatePrContent"),
    generateBranchName: refuse("generateBranchName"),
    generateThreadTitle: refuse("generateThreadTitle"),
    generateReviewGuide: refuse("generateReviewGuide"),
    generateTranscriptionPostProcessing: refuse("generateTranscriptionPostProcessing"),
  };
})();

/** A window this full is what stopped a message, allowing for the plan service's rounding. */
const EXHAUSTED_PERCENT = 98;

const planResetOf = (usage: ZCodeUsage | null) =>
  usage?.usageLimits.windows
    .flatMap(({ usedPercent, resetsAt }) =>
      usedPercent >= EXHAUSTED_PERCENT && resetsAt !== undefined ? [resetsAt] : [],
    )
    // Both windows must have room again.
    .toSorted()
    .at(-1);

const checkedNow = Effect.map(DateTime.now, DateTime.formatIso);

const noProviders = Effect.fail(
  new AcpRegistryOperationError({
    reason: "providers_unsupported",
    message: "ZCode uses your Z.ai plan only, so there is no other provider to set up.",
  }),
);
export type ZCodeDriverEnv =
  | ZCodeAdapterEnv
  | ZCodeInstallation
  | ChildProcessSpawner.ChildProcessSpawner
  | HttpClient.HttpClient
  | Path.Path
  | ProviderHost.ProviderHost
  | ProviderLatestVersions.ProviderLatestVersions
  | SecureRandom.SecureRandom;

export const ZCodeDriver: ProviderDriver<ZCodeSettings, ZCodeDriverEnv> = {
  driverKind: ZCODE_DRIVER_KIND,
  metadata: { displayName: ZCODE_DISPLAY_NAME, supportsMultipleInstances: true },
  configSchema: ZCodeSettings,
  defaultConfig: () => decodeSettings({}),
  create: Effect.fn("ZCodeDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    usageAccess = Effect.succeed(false),
    config,
  }) {
    const installation = yield* ZCodeInstallation;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const http = yield* HttpClient.HttpClient;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const processEnv = yield* mergeProviderInstanceEnvironment(
      environment,
      yield* HostProcess.Environment,
    );
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: ZCODE_DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: ZCODE_DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const settings = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath.trim(), homeDirectory),
    } satisfies ZCodeSettings;
    const overrides =
      settings.binaryPath === ""
        ? undefined
        : { adapter: { version: "custom", path: settings.binaryPath } };
    const withSpawner = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);

    const fs = yield* FileSystem.FileSystem;
    const withFiles = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
      );

    /** Null when the adapter or ZCode Desktop is missing. */
    const resolveAdapter = installation.resolve(overrides).pipe(
      Effect.map(({ components }): { adapter: ResolvedComponent; executable: string } => ({
        adapter: components.adapter,
        executable: zcodeExecutable(path, components.adapter),
      })),
      Effect.orElseSucceed(() => null),
    );
    const runDoctor = (executable: string) =>
      runZCodeDoctor({ executable, environment: processEnv }).pipe(withSpawner);

    const adapterVersion = ({ version }: ResolvedComponent) =>
      version === "custom" ? null : version;

    // The local answer about the sign-in, kept so that opening a chat need not ask again.
    let lastCheck: ZCodeCheck | null = null;
    const checkSignIn = resolveAdapter.pipe(
      Effect.flatMap((resolved) =>
        resolved === null
          ? Effect.succeed<ZCodeCheck>({ type: "notInstalled" })
          : runDoctor(resolved.executable),
      ),
      Effect.tap((check) =>
        Effect.sync(() => {
          lastCheck = check;
        }),
      ),
    );

    const catalogCache = yield* Ref.make<{ key: string; catalog: ZCodeCatalog } | null>(null);
    const readCatalog = Effect.fn("ZCodeDriver.readCatalog")(function* (
      executable: string,
      key: string,
    ) {
      const cached = yield* Ref.get(catalogCache);
      if (cached?.key === key) return cached.catalog;
      const { probeZCodeCatalog } = yield* loadProviderModule(() => import("./probe.ts"));
      const catalog = yield* probeZCodeCatalog({
        executable,
        environment: processEnv,
        cwd: host.paths.cwd,
      }).pipe(withSpawner);
      yield* Ref.set(catalogCache, { key, catalog });
      return catalog;
    });

    const initialSnapshot =
      installation.unsupported === null
        ? buildInitialZCodeSnapshot(settings)
        : buildZCodeSnapshot(settings, { type: "unsupported", reason: installation.unsupported });

    const describeMissing = Effect.gen(function* () {
      const missing = (message: string, canInstall: boolean) =>
        ({ type: "notInstalled", message, canInstall }) as const;
      const desktop = yield* installation.findDesktop;
      if (desktop === null) {
        const elsewhere = yield* installation.findDesktopElsewhere.pipe(
          Effect.orElseSucceed(() => null),
        );
        if (elsewhere !== null) return missing(desktopElsewhereText(elsewhere), false);
      }
      if (overrides !== undefined) {
        return missing(
          "ZCode Desktop is missing or incomplete. Install or repair it from zcode.z.ai, then check again.",
          false,
        );
      }
      if (desktop === null) {
        return missing(
          "ZCode Desktop is not installed. Click Install, and codeQomposer sets up everything ZCode needs.",
          true,
        );
      }
      return desktop.usable
        ? missing("ZCode is not set up yet. Click Install to add the ZCode adapter.", true)
        : missing(
            "ZCode Desktop is on this computer, but it lacks parts that the adapter needs. Update or repair ZCode Desktop, then check again.",
            false,
          );
    });

    /** Reads local files only, except for the plan allowance, which has its own permission. */
    const readStatus = Effect.gen(function* () {
      const { unsupported } = installation;
      if (unsupported !== null) return { type: "unsupported", reason: unsupported } as const;
      const resolved = yield* resolveAdapter;
      if (resolved === null) return yield* describeMissing;
      const { adapter, executable } = resolved;
      const check = yield* runDoctor(executable);
      lastCheck = check;
      const version = adapterVersion(adapter);
      switch (check.type) {
        case "notInstalled":
          return yield* describeMissing;
        case "failed":
          return { type: "broken", version, message: check.message } as const;
        case "signedOut":
          return { type: "signedOut", version, report: check.report } as const;
        case "signedIn": {
          const { report } = check;
          return yield* readCatalog(executable, [executable, version, report.text].join("\n")).pipe(
            Effect.map((catalog) => ({
              type: "ready" as const,
              version: version ?? catalog.initializeResult.agentInfo?.version ?? null,
              report,
              catalog,
            })),
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not read ZCode's models and commands", cause).pipe(
                Effect.as({
                  type: "broken" as const,
                  version,
                  message:
                    "The ZCode adapter is signed in but did not list its models. Restart ZCode Desktop, then check again.",
                }),
              ),
            ),
          );
        }
      }
    }).pipe(Effect.map((status): ZCodeStatus => status));

    const lastUsage = yield* Ref.make<ZCodeUsage | null>(null);
    /** Asks Z.ai, so it waits for the same permission as every other provider's usage. */
    const readUsage = Effect.gen(function* () {
      yield* Ref.set(lastUsage, null);
      const usageLimits = yield* withUsageAccess(
        usageAccess,
        Effect.gen(function* () {
          const resolved = yield* resolveAdapter;
          if (resolved === null) return zcodeUsageOf(undefined, yield* checkedNow).usageLimits;
          const usage = yield* readZCodeUsage({
            executable: resolved.executable,
            environment: processEnv,
          }).pipe(withSpawner);
          yield* Ref.set(lastUsage, usage);
          return usage.usageLimits;
        }),
      );
      const plan = (yield* Ref.get(lastUsage))?.plan;
      return { usageLimits, auth: { label: zcodeAuthLabel(plan) } };
    });

    const checkProvider = Effect.gen(function* () {
      if (!settings.enabled) {
        const found = installation.unsupported === null ? yield* resolveAdapter : null;
        if (found === null) return stampIdentity(yield* initialSnapshot);
        return stampIdentity(
          yield* buildInitialZCodeSnapshot(settings, { version: adapterVersion(found.adapter) }),
        );
      }
      const status = yield* readStatus;
      const draft = yield* buildZCodeSnapshot(settings, status);
      if (status.type !== "ready") return stampIdentity(draft);
      const { usageLimits, auth } = yield* readUsage;
      return stampIdentity({ ...draft, usageLimits, auth: { ...draft.auth, ...auth } });
    });

    const resolveMaintenance = Effect.fn("ZCodeDriver.resolveMaintenance")(function* (options?: {
      readonly fresh?: boolean;
    }) {
      // At most hourly, and only for codeQomposer's own copy.
      if (options?.fresh === true) yield* installation.checkForUpdate;
      const resolved = settings.enabled ? yield* resolveAdapter : null;
      return yield* resolveZCodeMaintenance({
        installation,
        adapter: resolved?.adapter ?? null,
        executable: resolved?.executable ?? null,
        isCustomPath: overrides !== undefined,
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));
    });

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(settings);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<ZCodeSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: () => Effect.map(initialSnapshot, stampIdentity),
      checkProvider,
      checkUsageLimits: readUsage,
      // Antivirus or a Desktop update that is still running often clears up by itself.
      retryCheckSoon: (provider) =>
        provider.enabled &&
        provider.installed &&
        provider.status === "error" &&
        provider.auth.status === "unknown",
      awaitEnrichmentOnRefresh: true,
      enrichSnapshot: ({ settings: current, snapshot: checked, publishSnapshot }) =>
        resolveMaintenance({ fresh: current.enableProviderUpdateChecks }).pipe(
          Effect.flatMap((capabilities) =>
            enrichProviderSnapshotWithVersionAdvisory(checked, capabilities, {
              enableProviderUpdateChecks: current.enableProviderUpdateChecks,
            }),
          ),
          Effect.flatMap(publishSnapshot),
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: ZCODE_DRIVER_KIND,
            instanceId,
            detail: "Failed to build the ZCode provider snapshot.",
            cause,
          }),
      ),
    );

    const setupError = (detail: string, cause?: unknown) =>
      new ProviderSetupError({
        instanceId,
        operation: "start",
        detail,
        ...(cause === undefined ? {} : { cause }),
      });
    const auth = yield* makeZCodeAuth({
      instanceId,
      credentialKey: `zcode:${processEnv["USERPROFILE"] ?? homeDirectory}`,
      check: checkSignIn,
      openDesktop: installation.findDesktop.pipe(
        Effect.flatMap((desktop) =>
          desktop?.executable == null
            ? Effect.fail(
                setupError(
                  "ZCode Desktop's program is missing. Install ZCode Desktop from zcode.z.ai again, then sign in.",
                ),
              )
            : launchZCodeDesktop(desktop.executable, processEnv).pipe(
                withSpawner,
                Effect.mapError((cause) =>
                  setupError(
                    "ZCode Desktop did not open. Start it from the Start menu, sign in there, then try again here.",
                    cause,
                  ),
                ),
              ),
        ),
      ),
      shownSignedIn: snapshot.getSnapshot.pipe(
        Effect.map((provider) => provider.auth.status === "authenticated"),
      ),
      refresh: snapshot.refresh.pipe(
        Effect.map((provider) => ({
          signedIn: provider.auth.status === "authenticated",
          ...(provider.message === undefined ? {} : { message: provider.message }),
        })),
      ),
    });

    /** Holds the adapter's files for the session, and refuses one that cannot reach the plan. */
    const acquireLaunch = Effect.gen(function* () {
      const { components } = yield* installation.acquire(overrides).pipe(
        Effect.mapError(
          (cause) =>
            new EffectAcpErrors.AcpSpawnError({
              command: ZCODE_DISPLAY_NAME,
              cause: setupError(cause.detail, cause),
            }),
        ),
      );
      const executable = zcodeExecutable(path, components.adapter);
      // An installed channel accepts a chat without a sign-in and fails at the first message.
      if (lastCheck?.type !== "signedIn" && (yield* checkSignIn).type === "signedOut") {
        const detail =
          "ZCode is not signed in. Sign in to Z.ai in ZCode Desktop, choose Individual Coding Plan, then send the message again.";
        return yield* new EffectAcpErrors.AcpRequestError({
          code: -32000,
          errorMessage: detail,
          cause: setupError(detail),
          data: { type: ZCODE_SIGN_IN_REQUIRED },
        });
      }
      return { executable, environment: processEnv };
    });

    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: ZCODE_DRIVER_KIND,
      getCapabilities: () => Effect.succeed(ZCodeProviderCapabilities),
      planSelectionTransition: (transition) => Effect.succeed(acpSelectionTransition(transition)),
      loadModule: () => import("./adapter.ts"),
      create: ({ makeHostedZCodeAdapter }) =>
        makeHostedZCodeAdapter({
          instanceId,
          acquireLaunch,
          planResetsAt: () => planResetOf(Ref.getUnsafe(lastUsage)),
        }),
    });

    /** Only ever for someone who asked to see or change the list of conversations. */
    const openSessions = Effect.all({
      sessions: loadProviderModule(() => import("./sessions.ts")),
      launch: acquireLaunch,
    }).pipe(
      Effect.mapError((cause) =>
        cause._tag === "AcpRequestError"
          ? new AcpRegistryOperationError({
              reason: "authentication_failed",
              message: cause.errorMessage,
              cause,
            })
          : new AcpRegistryOperationError({
              reason: "probe_failed",
              message: "ZCode could not start. Check it in Settings > Providers, then try again.",
              cause,
            }),
      ),
    );

    return {
      instanceId,
      driverKind: ZCODE_DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      invalidateCaches: Ref.set(catalogCache, null),
      orchestrationAdapter,
      textGeneration: noTextGeneration,
      auth,
      ...(installation.unsupported === null ? { installation } : {}),
      acpSessionManagement: {
        listSessions: (request) =>
          openSessions.pipe(
            Effect.flatMap(({ sessions, launch }) =>
              sessions.listZCodeSessions({ ...launch, ...request }),
            ),
            Effect.scoped,
            withSpawner,
            withFiles,
          ),
        deleteSession: (request) =>
          openSessions.pipe(
            Effect.flatMap(({ sessions, launch }) =>
              sessions.deleteZCodeSession({ ...launch, ...request }),
            ),
            Effect.scoped,
            withSpawner,
            withFiles,
          ),
        logout: () =>
          Effect.fail(
            new AcpRegistryOperationError({
              reason: "logout_unsupported",
              message:
                "This sign-in belongs to ZCode Desktop. Open ZCode Desktop and sign out there.",
            }),
          ),
        listProviders: () => noProviders,
        setProvider: () => noProviders,
        disableProvider: () => noProviders,
      },
    } satisfies ProviderInstance;
  }),
};
