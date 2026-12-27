import type { ServerProviderAuth, ServerProviderFeatureSupport } from "@t3tools/contracts";
import {
  buildServerProvider,
  type ProviderProbeResult,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Result from "effect/Result";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";

import type { DeepSeekHarnessSettings } from "../settings.ts";
import { BILLING_MESSAGES, deepSeekBilling, isAcpRequestError } from "./billing.ts";
import { type DeepSeekInstance, makeAuthStatus, openHarnessConnection } from "./connection.ts";
import {
  DEEPSEEK_HARNESS_NAME,
  DEEPSEEK_HARNESS_PROVIDER,
  DEEPSEEK_RUNTIME_MODES,
} from "./constants.ts";
import { hasEnvironmentApiKey } from "./environment.ts";
import {
  BUILT_IN_CATALOG,
  catalogFromSession,
  type DeepSeekCatalog,
  deepSeekModels,
} from "./models.ts";
import { forksFromMessage, HARNESS_COMMANDS, speaksV2, takesSteering } from "./protocol.ts";

/** The adapter knows this name: it opens the session for reading only and starts no Harness. */
const PROBE_CLIENT_NAME = "t3-code-provider-test";
const PROBE_TIMEOUT_MS = 60_000;
const DOCUMENTATION_URL = "https://github.com/ExtraHighEffort-Labs/deepseek-harness-acp#readme";

export type DiscoveredModels = ReadonlyArray<{ readonly value: string; readonly name: string }>;

/** Harness asks before file changes only. Its sandbox does not limit reading or the network. */
const RUNTIME_MODE_DESCRIPTIONS: NonNullable<ServerProviderDraft["runtimeModeDescriptions"]> = [
  {
    mode: "approval-required",
    description:
      "Asks before file changes. Commands run without asking: they cannot change files, but can read your files and use the network.",
  },
  {
    mode: "auto-accept-edits",
    description:
      "Changes files in the project without asking. Commands run without asking too, and can read your other files and use the network.",
  },
];

const PRESENTATION = {
  displayName: DEEPSEEK_HARNESS_NAME,
  showInteractionModeToggle: true,
  reportsContextWindow: true,
  supportedRuntimeModes: DEEPSEEK_RUNTIME_MODES,
  design: {
    available: true,
    protection: "checked",
    detail:
      "Harness blocks commands from changing files and asks before it edits, but your own MCP servers may not ask.",
  },
} as const;

interface SnapshotInput {
  readonly settings: DeepSeekHarnessSettings;
  readonly checkedAt: string;
  readonly probe: ProviderProbeResult;
  readonly catalog?: DeepSeekCatalog;
  readonly discovered?: DiscoveredModels;
  readonly handshake?: EffectAcpSchema.InitializeResponse;
  readonly platform?: NodeJS.Platform;
  /** An install cannot correct a path the user set. */
  readonly ownPathFails?: boolean;
}

/** What the running adapter said it can do, in the words of the provider's settings page. */
function deepSeekFeatureSupport(
  handshake: EffectAcpSchema.InitializeResponse,
  platform: NodeJS.Platform,
): ReadonlyArray<ServerProviderFeatureSupport> {
  const agent = handshake.agentCapabilities;
  const v2 = speaksV2(handshake);
  const feature = (
    id: string,
    label: string,
    available: boolean,
    detail?: string,
  ): ServerProviderFeatureSupport =>
    available
      ? {
          id,
          label,
          status: detail === undefined ? "available" : "limited",
          ...(detail ? { detail } : {}),
        }
      : {
          id,
          label,
          status: "unavailable",
          detail: "The installed adapter does not offer this. Update it to use it.",
        };
  return [
    feature("steering", "Send messages while it works", takesSteering(handshake)),
    feature("fork", "Copy a conversation from any message", forksFromMessage(handshake)),
    feature("history", "Reopen and import conversations", v2 && agent?.loadSession === true),
    feature("plan", "Plan mode and questions", v2),
    feature("teamwork", "Agent teamwork", v2),
    feature("mcp", "codeQomposer tools and MCP servers", agent?.mcpCapabilities !== undefined),
    feature(
      "images",
      "Images",
      agent?.promptCapabilities?.image === true,
      "DeepSeek V4.1 Flash reads images. DeepSeek V4 Pro reads text only.",
    ),
    feature(
      "approvals",
      "Approvals",
      true,
      "Harness asks before it changes files in Supervised, and before it changes files outside the project in Auto-accept edits. Commands run without asking in both. A sandbox limits which files they can change, but not what they read or send over the network.",
    ),
    ...(platform === "win32"
      ? [
          feature(
            "projectCommands",
            "Commands in Auto-accept edits",
            true,
            "Harness needs full control of the project folder, which you normally have for folders under your user folder. Elsewhere, such as on another drive, commands can fail until you give your Windows account full control or choose another access mode. Harness also permanently changes the permissions of the folders it runs commands in.",
          ),
        ]
      : []),
    {
      id: "textGeneration",
      label: "Conversation titles and commit messages",
      status: "unavailable",
      detail: "Another provider writes these, so nothing is spent on your DeepSeek account.",
    },
  ];
}

function snapshot(input: SnapshotInput): ServerProviderDraft {
  const { settings, handshake } = input;
  const agent = handshake?.agentCapabilities;
  const sessions = agent?.sessionCapabilities;
  const models = deepSeekModels(settings, input.catalog ?? BUILT_IN_CATALOG, input.discovered);
  return {
    ...buildServerProvider({
      driver: DEEPSEEK_HARNESS_PROVIDER,
      presentation: PRESENTATION,
      enabled: settings.enabled,
      checkedAt: input.checkedAt,
      models:
        agent?.promptCapabilities?.audio === true
          ? models.map((model) => ({ ...model, supportsAudioInput: true }))
          : models,
      slashCommands: HARNESS_COMMANDS,
      probe: input.probe,
    }),
    runtimeModeDescriptions: RUNTIME_MODE_DESCRIPTIONS,
    supportsTextGeneration: false,
    setup: {
      canAuthenticate: true,
      canInstall: input.ownPathFails !== true,
      documentationUrl: DOCUMENTATION_URL,
    },
    ...(handshake === undefined
      ? {}
      : {
          nativeSessions: {
            canList: sessions?.list != null,
            canLoad: agent?.loadSession === true,
            canResume: sessions?.resume != null,
            canDelete: sessions?.delete != null,
          },
          featureSupport: deepSeekFeatureSupport(handshake, input.platform ?? "linux"),
        }),
  };
}

const unavailableSnapshot = (
  settings: DeepSeekHarnessSettings,
  checkedAt: string,
  reason: string,
): ServerProviderDraft => ({
  ...snapshot({
    settings: { ...settings, enabled: false },
    checkedAt,
    probe: {
      installed: false,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message: reason,
    },
  }),
  setup: { canAuthenticate: false, canInstall: false, documentationUrl: DOCUMENTATION_URL },
  availability: "unavailable",
  unavailableReason: reason,
});

export const buildInitialDeepSeekSnapshot = Effect.fn("buildInitialDeepSeekSnapshot")(function* (
  settings: DeepSeekHarnessSettings,
  unsupported: string | null,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (unsupported !== null) return unavailableSnapshot(settings, checkedAt, unsupported);
  return snapshot({
    settings,
    checkedAt,
    probe: {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: settings.enabled
        ? `Checking ${DEEPSEEK_HARNESS_NAME}.`
        : `${DEEPSEEK_HARNESS_NAME} is turned off in Settings.`,
    },
  });
});

const probeAdapter = Effect.fn("DeepSeekHarness.probe")(function* (instance: DeepSeekInstance) {
  const platform = yield* HostProcess.Platform;
  const authStatus = yield* makeAuthStatus;
  const connection = yield* openHarnessConnection(
    { ...instance, environment: providerProbeEnvironment(instance.environment) },
    { clientName: PROBE_CLIENT_NAME, onAuthStatus: authStatus.onUpdate },
  );
  const handshake = connection.initializeResult;
  if (handshake.agentCapabilities?.auth?.status == null) {
    return { handshake, billing: undefined, catalog: undefined };
  }
  const billing = deepSeekBilling(yield* authStatus.read(connection.authStatus), {
    allowApiKeyBilling: instance.settings.allowApiKeyBilling,
    environmentApiKey: hasEnvironmentApiKey(instance.environment, platform),
  });
  // Asked only when a conversation could start. Nothing is saved for a session that gets no prompt.
  const catalog =
    billing.route === "none"
      ? undefined
      : catalogFromSession(
          yield* connection.request("session/new", { cwd: instance.cwd, mcpServers: [] }),
        );
  return { handshake, billing, catalog };
}, Effect.scoped);

const AUTH: Record<"account" | "apiKey", ServerProviderAuth> = {
  account: {
    status: "authenticated",
    type: "account",
    label: "DeepSeek account",
    canLogout: true,
  },
  apiKey: {
    status: "authenticated",
    type: "apiKey",
    label: "DeepSeek API key, billed per request",
    canLogout: false,
  },
};

/** Clients tell "a key was found, but it is not used" from "signed out" by this type. */
const FOUND_KEY: ServerProviderAuth = {
  status: "unauthenticated",
  type: "apiKey",
  label: "DeepSeek API key found, not used",
};

const describeProbeFailure = (cause: unknown) =>
  isAcpRequestError(cause) && /\bdsh\b/u.test(cause.errorMessage)
    ? `The adapter cannot use this copy of ${DEEPSEEK_HARNESS_NAME}. Reinstall it, or clear its folder in this provider's settings.`
    : `${DEEPSEEK_HARNESS_NAME} is installed but did not start. Reinstall it. If it keeps happening, check the server logs in Settings.`;

/**
 * Looks without touching anything: no prompt, no conversation, no MCP server, no sign-in, and
 * nothing written to the Harness home.
 */
export const checkDeepSeekHarnessStatus = Effect.fn("checkDeepSeekHarnessStatus")(function* (
  instance: DeepSeekInstance,
  discovered: DiscoveredModels = [],
): Effect.fn.Return<
  ServerProviderDraft,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const { settings } = instance;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const platform = yield* HostProcess.Platform;
  const { unsupported } = instance.installation;
  if (unsupported !== null) return unavailableSnapshot(settings, checkedAt, unsupported);
  const report = (
    probe: ProviderProbeResult,
    rest: Pick<SnapshotInput, "catalog" | "handshake" | "ownPathFails"> = {},
  ) => snapshot({ settings, checkedAt, probe, discovered, platform, ...rest });

  const { overridesFor, resolve } = instance.installation;
  const resolved = yield* overridesFor(settings).pipe(
    Effect.mapError(({ detail }) => ({ detail, ownPathFails: true })),
    Effect.flatMap((overrides) =>
      resolve(overrides).pipe(Effect.mapError(({ detail }) => ({ detail, ownPathFails: false }))),
    ),
    Effect.result,
  );
  if (Result.isFailure(resolved)) {
    return report(
      {
        installed: false,
        version: null,
        status: settings.enabled ? "error" : "warning",
        auth: { status: "unknown" },
        message: resolved.failure.detail,
      },
      { ownPathFails: resolved.failure.ownPathFails },
    );
  }
  // The text the update check compares with, so it has to name the same parts.
  const { version } = resolved.success;
  if (!settings.enabled) {
    return report({
      installed: true,
      version,
      status: "warning",
      auth: { status: "unknown" },
      message: `${DEEPSEEK_HARNESS_NAME} is turned off in Settings.`,
    });
  }

  const timeoutMs = resolveProviderProbeTimeoutMs(
    "deepseek_harness",
    PROBE_TIMEOUT_MS,
    instance.environment,
  );
  const probed = yield* probeAdapter(instance).pipe(
    Effect.timeout(timeoutMs),
    Effect.tapError((cause) => Effect.logWarning("DeepSeek Harness check failed", { cause })),
    Effect.result,
  );
  if (Result.isFailure(probed)) {
    return report({
      installed: true,
      version,
      status: "error",
      auth: { status: "unknown" },
      message:
        probed.failure._tag === "TimeoutError"
          ? `${DEEPSEEK_HARNESS_NAME} took too long to answer. Antivirus may still be checking it. Refresh to try again.`
          : describeProbeFailure(probed.failure),
    });
  }
  const { handshake, billing, catalog } = probed.success;
  const found = { handshake, ...(catalog === undefined ? {} : { catalog }) };
  if (billing === undefined) {
    return report(
      {
        installed: true,
        version,
        status: "warning",
        auth: { status: "unknown" },
        message: BILLING_MESSAGES.oldAdapter,
      },
      found,
    );
  }
  if (billing.route === "none") {
    const unknown = billing.reason === "unknown";
    return report(
      {
        installed: true,
        version,
        status: unknown ? "warning" : "error",
        auth:
          billing.reason === "keyFound"
            ? FOUND_KEY
            : { status: unknown ? "unknown" : "unauthenticated" },
        message: unknown
          ? "Could not read the DeepSeek sign-in. Refresh to try again."
          : BILLING_MESSAGES[billing.reason],
      },
      found,
    );
  }
  return report(
    {
      installed: true,
      version,
      status: catalog === undefined ? "warning" : "ready",
      auth: AUTH[billing.route],
      ...(catalog === undefined
        ? { message: "Could not read the list of DeepSeek models. Refresh to try again." }
        : {}),
    },
    found,
  );
});
