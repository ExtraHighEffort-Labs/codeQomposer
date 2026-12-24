import {
  isManagedSettingPath,
  isRuntimeModeAbove,
  type ManagedPolicySummary,
  ResponseStreamingMode,
  RuntimeMode,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const AgentProfiles = Schema.Array(
  Schema.Struct({
    name: Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(40)),
    defaultRuntimeMode: RuntimeMode,
    responseStreamingMode: ResponseStreamingMode,
  }),
);
export type AgentProfile = (typeof AgentProfiles.Type)[number];

type ProfileValues = Pick<ServerSettings, "defaultRuntimeMode" | "responseStreamingMode">;

// Keep the snapshot and the eventual settings patch on the same explicit allowlist.
export function profileValues(settings: ProfileValues): ProfileValues {
  return {
    defaultRuntimeMode: settings.defaultRuntimeMode,
    responseStreamingMode: settings.responseStreamingMode,
  };
}

export function previewAgentProfile(
  profile: AgentProfile,
  current: ProfileValues,
  policy: ManagedPolicySummary | undefined,
) {
  const blocked =
    isManagedSettingPath(policy, "defaultRuntimeMode") ||
    isManagedSettingPath(policy, "responseStreamingMode") ||
    isRuntimeModeAbove(profile.defaultRuntimeMode, policy?.limits?.maxRuntimeMode);
  return {
    patch: blocked ? null : profileValues(profile),
    raises: isRuntimeModeAbove(profile.defaultRuntimeMode, current.defaultRuntimeMode),
    matches:
      profile.defaultRuntimeMode === current.defaultRuntimeMode &&
      profile.responseStreamingMode === current.responseStreamingMode,
  };
}
