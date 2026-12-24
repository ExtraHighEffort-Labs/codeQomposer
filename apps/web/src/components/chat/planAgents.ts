import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { getDisplayModelName, type ModelEsque } from "./providerIconUtils";

/** An agent and model by the names people chose them under; their ids where the catalog has none. */
export function agentNames(
  choices: {
    readonly entries: ReadonlyArray<ProviderInstanceEntry>;
    readonly options: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  },
  selection: Pick<ModelSelection, "instanceId" | "model">,
): { agent: string; model: string } {
  const entry = choices.entries.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = choices.options
    .get(selection.instanceId)
    ?.find((candidate) => candidate.slug === selection.model);
  return entry && model
    ? { agent: entry.displayName, model: getDisplayModelName(model) }
    : { agent: selection.instanceId, model: selection.model };
}
