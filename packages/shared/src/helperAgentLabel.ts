import {
  type ModelSelection,
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
} from "@t3tools/contracts";

/**
 * "Codex · gpt-6-luna": the agent a helper request will run on, for the control that starts it.
 * An instance missing from settings is a built-in one whose id is its driver; the agent name
 * falls back to the instance id when its driver has no display name.
 */
export function helperAgentLabel(
  selection: ModelSelection | null | undefined,
  driverOf: (instanceId: string) => string | undefined,
): string | null {
  if (selection === null || selection === undefined) return null;
  // A built-in instance is not listed in settings; its id is its driver.
  const driver = driverOf(selection.instanceId) ?? selection.instanceId;
  const agent = PROVIDER_DISPLAY_NAMES[driver as ProviderDriverKind] ?? selection.instanceId;
  return `${agent} · ${selection.model}`;
}
