import {
  type ExecutionEnvironmentPlatform,
  isProviderAvailable,
  type ProviderInstallState,
  type ServerProvider,
} from "@t3tools/contracts";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

/**
 * What codeQomposer tells the user about a provider it sets up with its own downloads. Each text is
 * a `msg()` source. The server reports what happens once Set up runs; this is what must be said first.
 */
export interface ProviderSetupGuide {
  /** What gets installed and how much room it takes, shown before anything can start. */
  readonly installs: string;
  /** Why this computer can't run the provider, or null when it can. */
  readonly unsupported: (platform: SetupPlatform) => string | null;
  /** A sign-in that happens in another program on the computer that runs codeQomposer. */
  readonly signInApp: {
    readonly name: string;
    readonly how: string;
    readonly waiting: string;
  } | null;
  /** Something to know before signing in. It goes away with the first sign-in. */
  readonly beforeSignIn: {
    readonly text: string;
    readonly link: string;
    readonly href: string;
  } | null;
  /** Who gets billed for a conversation. */
  readonly billing: {
    readonly account: string;
    readonly apiKey: { readonly allowed: string; readonly inUse: string } | null;
  };
}

type SetupPlatform = Pick<ExecutionEnvironmentPlatform, "os" | "arch">;

const GUIDES: Readonly<Record<string, ProviderSetupGuide>> = {
  deepseekHarness: {
    installs: msg(
      "Installs DeepSeek Harness, its adapter and a private copy of Node.js, about 900 MB on disk. A copy of Harness that is already here is used instead.",
    ),
    unsupported: () => null,
    signInApp: null,
    beforeSignIn: null,
    billing: {
      account: msg("Conversations use your DeepSeek account. API keys are not used."),
      apiKey: {
        allowed: msg(
          "API key billing is allowed below. If DeepSeek Harness runs on a key instead of your account, DeepSeek charges that key for every request.",
        ),
        inUse: msg("Conversations use a DeepSeek API key. DeepSeek charges it for every request."),
      },
    },
  },
  zcode: {
    installs: msg(
      "Installs the ZCode adapter, about 3 MB. If ZCode Desktop is missing, it also downloads that app from Z.ai, about 240 MB, and installs it for you.",
    ),
    unsupported: ({ os, arch }) =>
      os === "unknown" || (os === "windows" && arch === "x64")
        ? null
        : msg("ZCode needs codeQomposer to run on a Windows computer with an x64 processor."),
    signInApp: {
      name: "ZCode Desktop",
      how: msg(
        "ZCode Desktop opens on the computer that runs codeQomposer. Sign in to Z.ai there and choose Individual Coding Plan.",
      ),
      waiting: msg(
        "Sign in to Z.ai in ZCode Desktop, on the computer that runs codeQomposer, and choose Individual Coding Plan. This page updates when you are done.",
      ),
    },
    beforeSignIn: {
      text: msg(
        "Z.ai lists ZCode as a supported tool for the Coding Plan. It has not confirmed that this covers using ZCode from other editors such as codeQomposer, and it can limit a plan used outside supported tools.",
      ),
      link: msg("Read Z.ai's plan terms"),
      href: "https://docs.z.ai/legal-agreement/subscription-terms",
    },
    billing: {
      account: msg(
        "Conversations use the Z.ai Individual Coding Plan you signed in to in ZCode Desktop. API keys are not used.",
      ),
      apiKey: null,
    },
  },
};

/** What a conversation costs right now: the key in use, else what the settings allow. */
export function billingText(
  { billing }: ProviderSetupGuide,
  config: unknown,
  auth: ServerProvider["auth"] | undefined,
): string {
  if (billing.apiKey === null) return billing.account;
  if (auth?.status === "authenticated" && auth.type === "apiKey") return billing.apiKey.inUse;
  const allowed =
    typeof config === "object" &&
    config !== null &&
    "allowApiKeyBilling" in config &&
    config.allowApiKeyBilling === true;
  return allowed ? billing.apiKey.allowed : billing.account;
}

/** The guide for a driver codeQomposer sets up with its own downloads, or null for any other. */
export const providerSetupGuide = (driver: string): ProviderSetupGuide | null =>
  Object.hasOwn(GUIDES, driver) ? GUIDES[driver]! : null;

/**
 * Marks a provider this computer can't run as unavailable, with the reason. A provider that is off
 * is never checked by the server, so without this it would offer a setup that can't work.
 */
export function withHostSupport(
  provider: ServerProvider,
  platform: SetupPlatform | null | undefined,
  resolve: MessageResolver = mSource,
): ServerProvider {
  if (platform == null || !isProviderAvailable(provider)) return provider;
  const reason = providerSetupGuide(provider.driver)?.unsupported(platform);
  return reason == null
    ? provider
    : { ...provider, availability: "unavailable", unavailableReason: resolve(reason) };
}

/**
 * What an install does before it starts. The server knows what this computer still lacks, so its own
 * words win while nothing runs.
 */
export const installSummary = (
  guide: ProviderSetupGuide,
  installation: ProviderInstallState | null,
): string => (installation?.phase === "idle" && installation.message) || guide.installs;
