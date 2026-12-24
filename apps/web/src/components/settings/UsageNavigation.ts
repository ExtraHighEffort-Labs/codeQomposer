import { redirect } from "@tanstack/react-router";
import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { SettingsScopeSearch } from "./settingsScope";

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeProviderInstanceId = Schema.decodeUnknownOption(ProviderInstanceId);

export function providerViewSearch(
  { machine, project, checkout }: SettingsScopeSearch,
  view?: "usage" | "limits",
) {
  return { machine, project, checkout, ...(view ? { view } : {}) };
}

/** The Usage page's limits for the machine and provider of the chat that asked. */
export function usageLimitsLink(
  environmentId: EnvironmentId | undefined,
  instanceId: ProviderInstanceId | null,
) {
  return {
    to: "/settings/providers",
    search: { view: "usage", environmentId, instanceId: instanceId ?? undefined },
    hash: "limits",
  } as const;
}

export function validateProviderSearch(raw: Record<string, unknown>): {
  view?: "usage" | "limits";
  environmentId?: EnvironmentId | undefined;
  instanceId?: ProviderInstanceId | undefined;
} {
  const environmentId = Option.getOrUndefined(decodeEnvironmentId(raw.environmentId));
  return {
    ...(raw.view === "usage" || raw.view === "limits" ? { view: raw.view } : {}),
    ...(environmentId ? { environmentId } : {}),
    // An explicit undefined stops an invalid raw id from surviving the router's search merge.
    instanceId: Option.getOrUndefined(decodeProviderInstanceId(raw.instanceId)),
  };
}

export function redirectToProviderView(view: "usage" | "limits") {
  throw redirect({
    to: "/settings/providers",
    search: (previous) => ({ ...previous, view }),
    hash: true,
    replace: true,
  });
}
