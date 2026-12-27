import type {
  ProviderOptionDescriptor,
  ServerProviderAuth,
  ServerProviderModel,
} from "@t3tools/contracts";
import { findModelConfigOption } from "@t3tools/provider-acp/server/runtimeModel";
import {
  acpProviderOptionDescriptors,
  flattenSelectChoices,
} from "@t3tools/provider-acp/server/sessionConfig";
import {
  buildServerProvider,
  COMPACT_SLASH_COMMAND,
  type ProviderProbeResult,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as EffectAcpSchema from "effect-acp/compat";

import type { ZCodeSettings } from "../settings.ts";
import { zcodeSlashCommands } from "./commands.ts";
import {
  ZCODE_DEFAULT_MODEL_SLUG,
  ZCODE_DISPLAY_NAME,
  ZCODE_DRIVER_KIND,
  ZCODE_MODE_CONFIG_ID,
  ZCODE_PERMISSIONS_CONFIG_ID,
  ZCODE_SUPPORTED_RUNTIME_MODES,
} from "./constants.ts";
import type { ZCodeDoctorReport } from "./doctor.ts";
import { limitedModeText, zcodeFeatureSupport } from "./features.ts";
import type { ZCodeCatalog } from "./probe.ts";

const PLAN_NAME = "Z.ai Individual Coding Plan";
const DOCUMENTATION_URL = "https://docs.z.ai/devpack/tool/others";

const PRESENTATION = {
  displayName: ZCODE_DISPLAY_NAME,
  showInteractionModeToggle: true,
  reportsContextWindow: true,
  supportedRuntimeModes: ZCODE_SUPPORTED_RUNTIME_MODES,
  design: {
    available: true,
    protection: "checked",
    detail: "ZCode asks before it changes files, except where you always allowed it for a project.",
  } as const,
};

/** ZCode's option names assume its docs. Anything not listed keeps the name ZCode gives it. */
const OPTION_LABELS: Readonly<
  Record<
    string,
    {
      readonly label: string;
      readonly description?: string;
      readonly group?: "Tools" | "Workers";
    }
  >
> = {
  thought: {
    label: "Reasoning",
    description: "How long the model thinks. These models always reason a little.",
  },
  routing: {
    label: "Model routing",
    group: "Tools",
    description: "Lets ZCode pick a plan model for each message. Manual uses the model you picked.",
  },
  teamwork: {
    label: "Agent teamwork",
    group: "Workers",
    description: "Lets ZCode start worker agents for parts of a task. They use your plan too.",
  },
  maxWorkers: {
    label: "Workers at once",
    group: "Workers",
    description: "How many worker agents may run at the same time.",
  },
  workerModel: {
    label: "Worker model",
    group: "Workers",
    description: "The model new worker agents use.",
  },
  workerMode: {
    label: "Waiting for workers",
    group: "Workers",
    description: "Whether ZCode goes on while workers run, or waits for their results.",
  },
  background: {
    label: "Finished commands",
    group: "Tools",
    description:
      "What happens when a background command ends: tell ZCode with your next message, or right away, which uses a request.",
  },
  context: {
    label: "Skills",
    group: "Tools",
    description: "Whether ZCode's skill list is part of the context. Lean leaves it out.",
  },
  toolLoading: {
    label: "Tool loading",
    group: "Tools",
    description:
      "Load optional tools when needed, which keeps messages small, or all of them at the start.",
  },
  autoCompact: {
    label: "Compact automatically",
    group: "Tools",
    description: "Summarize the conversation when the context is this full. Uses plan requests.",
  },
};
const REASONING_LABELS: Readonly<Record<string, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  max: "Max",
};
/** The composer has its own controls for these two. */
const REPLACED_OPTIONS = new Set([ZCODE_MODE_CONFIG_ID, ZCODE_PERMISSIONS_CONFIG_ID]);

function withPlainLabels(descriptor: ProviderOptionDescriptor): ProviderOptionDescriptor {
  const known = OPTION_LABELS[descriptor.id];
  const labeled = known === undefined ? descriptor : { ...descriptor, ...known };
  return labeled.id === "thought" && labeled.type === "select"
    ? {
        ...labeled,
        options: labeled.options.map((choice) => ({
          ...choice,
          label: REASONING_LABELS[choice.id] ?? choice.label,
        })),
      }
    : labeled;
}

/** Only what the adapter offers right now. In limited mode the worker controls are not among it. */
function zcodeOptionDescriptors(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
): ReadonlyArray<ProviderOptionDescriptor> {
  return acpProviderOptionDescriptors({
    configOptions: configOptions.filter((option) => !REPLACED_OPTIONS.has(option.id)),
    modeState: undefined,
  }).map(withPlainLabels);
}

function zcodeModels(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> = [],
): ReadonlyArray<ServerProviderModel> {
  const capabilities = createModelCapabilities({
    optionDescriptors: zcodeOptionDescriptors(configOptions),
  });
  const option = findModelConfigOption(configOptions);
  const choices = option?.type === "select" ? flattenSelectChoices(option.options) : [];
  const current =
    option?.type === "select"
      ? choices.find((choice) => choice.value === option.currentValue)?.name
      : undefined;
  return [
    {
      slug: ZCODE_DEFAULT_MODEL_SLUG,
      name: current === undefined ? "Default" : `Default (${current})`,
      isCustom: false,
      isDefault: true,
      capabilities,
    },
    ...choices.map((choice) => ({
      slug: choice.value,
      name: choice.name,
      isCustom: false,
      capabilities,
    })),
  ];
}

interface SnapshotInput {
  readonly settings: ZCodeSettings;
  readonly checkedAt: string;
  readonly canInstall?: boolean;
  readonly probe: ProviderProbeResult;
  readonly catalog?: ZCodeCatalog;
  readonly report?: ZCodeDoctorReport;
}

function snapshot({
  settings,
  checkedAt,
  canInstall = true,
  probe,
  catalog,
  report,
}: SnapshotInput): ServerProviderDraft {
  const session = catalog?.initializeResult.agentCapabilities?.sessionCapabilities;
  return {
    ...buildServerProvider({
      driver: ZCODE_DRIVER_KIND,
      presentation: PRESENTATION,
      enabled: settings.enabled,
      checkedAt,
      models: zcodeModels(catalog?.configOptions),
      slashCommands:
        catalog === undefined ? [COMPACT_SLASH_COMMAND] : zcodeSlashCommands(catalog.commands),
      probe: { ...probe, auth: { ...probe.auth, canLogout: false } },
    }),
    supportsTextGeneration: false,
    setup: {
      canAuthenticate: true,
      // A path set by the user is theirs to install and update.
      canInstall: canInstall && settings.binaryPath.trim() === "",
      documentationUrl: DOCUMENTATION_URL,
    },
    ...(catalog === undefined || report === undefined
      ? {}
      : {
          featureSupport: zcodeFeatureSupport(report, catalog),
          nativeSessions: {
            canList: session?.list != null,
            canLoad: catalog.initializeResult.agentCapabilities?.loadSession === true,
            canResume: session?.resume != null,
            canDelete: session?.delete != null,
          },
        }),
  };
}

const checkedNow = Effect.map(DateTime.now, DateTime.formatIso);

/** Before the first check, and while ZCode is off, when only its files are looked for. */
export const buildInitialZCodeSnapshot = Effect.fn("ZCode.initialSnapshot")(function* (
  settings: ZCodeSettings,
  found: { readonly version: string | null } | null = null,
) {
  return snapshot({
    settings,
    checkedAt: yield* checkedNow,
    probe: {
      installed: found !== null,
      version: found?.version ?? null,
      status: "warning",
      auth: { status: "unknown" },
      message: settings.enabled
        ? "Checking ZCode on this computer."
        : "ZCode is turned off in codeQomposer's settings.",
    },
  });
});

export type ZCodeStatus =
  | { readonly type: "unsupported"; readonly reason: string }
  | {
      readonly type: "notInstalled";
      readonly message: string;
      /** False when only the user can solve it, such as a ZCode Desktop in another folder. */
      readonly canInstall: boolean;
    }
  | { readonly type: "broken"; readonly version: string | null; readonly message: string }
  | {
      readonly type: "signedOut";
      readonly version: string | null;
      readonly report: ZCodeDoctorReport;
    }
  | {
      readonly type: "ready";
      readonly version: string | null;
      readonly report: ZCodeDoctorReport;
      readonly catalog: ZCodeCatalog;
    };

const SIGNED_IN: ServerProviderAuth = { status: "authenticated", type: "plan", label: PLAN_NAME };

export const zcodeAuthLabel = (plan: string | undefined) =>
  plan === undefined ? PLAN_NAME : `Z.ai Coding Plan ${plan}`;

/** What Settings and the model picker show for each state of the local check. */
export const buildZCodeSnapshot = Effect.fn("ZCode.buildSnapshot")(function* (
  settings: ZCodeSettings,
  status: ZCodeStatus,
) {
  const checkedAt = yield* checkedNow;
  const unknown = { status: "unknown" } as const;
  switch (status.type) {
    case "unsupported": {
      const base = snapshot({
        settings,
        checkedAt,
        probe: {
          installed: false,
          version: null,
          status: "error",
          auth: unknown,
          message: status.reason,
        },
      });
      return {
        ...base,
        setup: { canAuthenticate: false, canInstall: false },
        availability: "unavailable" as const,
        unavailableReason: status.reason,
      };
    }
    case "notInstalled":
      return snapshot({
        settings,
        checkedAt,
        canInstall: status.canInstall,
        probe: {
          installed: false,
          version: null,
          status: "error",
          auth: unknown,
          message: status.message,
        },
      });
    case "broken":
      return snapshot({
        settings,
        checkedAt,
        probe: {
          installed: true,
          version: status.version,
          status: "error",
          auth: unknown,
          message: status.message,
        },
      });
    case "signedOut":
      return snapshot({
        settings,
        checkedAt,
        probe: {
          installed: true,
          version: status.version,
          status: "error",
          auth: { status: "unauthenticated" },
          message:
            "ZCode is not signed in. Sign in to Z.ai in ZCode Desktop and choose Individual Coding Plan.",
        },
      });
    case "ready": {
      const { report } = status;
      return snapshot({
        settings,
        checkedAt,
        report,
        catalog: status.catalog,
        probe: {
          installed: true,
          version: status.version,
          status: "ready",
          auth: SIGNED_IN,
          ...(report.verified ? {} : { message: `Limited mode. ${limitedModeText(report)}` }),
        },
      });
    }
  }
});
