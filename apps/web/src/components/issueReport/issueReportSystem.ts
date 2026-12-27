import type { IssueReportDiagnostics } from "@t3tools/client-runtime/issue-report";

import { APP_VERSION } from "~/branding";
import { currentClientMetadata } from "~/connection/platform";

interface PlatformHints {
  readonly getHighEntropyValues?: (
    hints: ReadonlyArray<string>,
  ) => Promise<{ readonly platformVersion?: string }>;
}

const ENGINE_MAJOR: Readonly<Record<string, RegExp>> = {
  Electron: /\bElectron\/(\d+)/,
  Edge: /\bEdg(?:e|A|iOS)?\/(\d+)/,
  Opera: /\b(?:OPR|OPiOS)\/(\d+)/,
  "Samsung Internet": /\bSamsungBrowser\/(\d+)/,
  Firefox: /\b(?:Firefox|FxiOS)\/(\d+)/,
  Chrome: /\b(?:Chrome|CriOS)\/(\d+)/,
  Safari: /\bVersion\/(\d+)/,
};

/** User agents freeze or leave out the system's version, so only Chromium's hint is trusted. */
async function systemVersion(os: string): Promise<string | undefined> {
  if (os === "iOS") {
    return /\bOS (\d+(?:_\d+){0,2}) like Mac/.exec(navigator.userAgent)?.[1]?.replaceAll("_", ".");
  }
  const hints = (navigator as Navigator & { readonly userAgentData?: PlatformHints }).userAgentData;
  const answer = await hints
    ?.getHighEntropyValues?.(["platformVersion"])
    .catch((): { readonly platformVersion?: string } => ({}));
  const version = answer?.platformVersion;
  if (os !== "Windows" || version === undefined) return version;
  // Windows answers with its UniversalApiContract version, which reached 13 with Windows 11.
  const contract = Number.parseInt(version, 10);
  return contract >= 13 ? "11" : contract > 0 ? "10" : undefined;
}

/** What this client knows about itself, before the allowlist decides what a report may carry. */
export async function readIssueReportSystem(): Promise<Omit<IssueReportDiagnostics, "serverOs">> {
  const client = currentClientMetadata();
  const os = client.os ?? "unknown";
  const engine = client.surface === "desktop" ? "Electron" : client.browser;
  return {
    appVersion: APP_VERSION,
    buildCommit: import.meta.env.VITE_CODEQOMPOSER_BUILD_COMMIT,
    client:
      client.surface === "desktop"
        ? "desktop"
        : client.deviceType === "mobile"
          ? "phone"
          : "browser",
    os,
    osVersion: await systemVersion(os),
    engine,
    engineMajor: ENGINE_MAJOR[engine ?? ""]?.exec(navigator.userAgent)?.[1],
  };
}
