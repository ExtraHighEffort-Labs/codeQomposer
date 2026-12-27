import type { ServerProvider } from "@t3tools/contracts";
import { isCodeQomposerBuild, reportedVersion } from "@t3tools/shared/releaseResource";

type ProviderStatus = Pick<ServerProvider, "driver" | "enabled" | "installed" | "status" | "auth">;

// Export a fixed vocabulary. CLI messages, names, URLs and logs can contain arbitrary user data.
export function supportSnapshot(
  version: string,
  commit: string | undefined,
  providers: readonly ProviderStatus[] | undefined,
  branded = isCodeQomposerBuild,
) {
  return {
    format: 1,
    application: "codeQomposer",
    version: /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)
      ? reportedVersion(version, branded)
      : "unknown",
    build: commit && /^[a-f0-9]{7,40}$/i.test(commit) ? commit : "unknown",
    agentStatus: providers === undefined ? "unavailable" : "loaded",
    agents:
      providers?.map((provider) => ({
        agent: ["codex", "claudeAgent", "openCode"].includes(provider.driver)
          ? String(provider.driver)
          : "other",
        status: !provider.enabled
          ? "disabled"
          : !provider.installed
            ? "cli_missing"
            : provider.auth.status === "unauthenticated"
              ? "sign_in_required"
              : provider.status === "error"
                ? "probe_failed"
                : provider.status === "warning"
                  ? "check_setup"
                  : provider.auth.status !== "authenticated"
                    ? "sign_in_unverified"
                    : provider.status === "ready"
                      ? "ready"
                      : "check_setup",
      })) ?? [],
  };
}
