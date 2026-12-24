import type { EnvironmentId } from "@t3tools/contracts";

import { deriveProviderEntriesByEnvironment } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { getDisplayModelName } from "../chat/providerIconUtils";

export interface AgentName {
  readonly agent: string;
  readonly model: string | null;
}

/**
 * A recorded agent and model by the names people chose them under. A connection or model the
 * server no longer lists keeps its recorded id, so a record is never renamed to something else.
 */
export function useAgentNames() {
  const entries = deriveProviderEntriesByEnvironment(useEnvironmentProviders());
  return (
    environmentId: EnvironmentId,
    recorded: { readonly provider: string | null | undefined; readonly model: string | null },
  ): AgentName | null => {
    const { provider, model } = recorded;
    const entry = provider ? entries.get(environmentId)?.get(provider) : undefined;
    const listed = model ? entry?.models.find((candidate) => candidate.slug === model) : undefined;
    const modelName = listed ? getDisplayModelName(listed) : model;
    const agent = entry?.displayName ?? provider;
    if (agent) return { agent, model: modelName };
    return modelName ? { agent: modelName, model: null } : null;
  };
}
