import type { ModelSelection, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";

import type { ModelEsque } from "./providerIconUtils";

/** Keeps a hidden model visible while its provider is locked or turned off. */
export function retainedModelWhileProviderLocked(
  entry: {
    readonly driverKind: ProviderDriverKind;
    readonly enabled: boolean;
    readonly isAvailable: boolean;
    readonly models: ReadonlyArray<Pick<ModelEsque, "slug" | "name" | "shortName" | "subProvider">>;
  } | null,
  model: string,
): ModelEsque | undefined {
  if (!entry || (entry.enabled && entry.isAvailable) || !model) return undefined;
  if (entry.driverKind === "opencode" || entry.driverKind === "antigravity") return undefined;
  return entry.models.find((candidate) => candidate.slug === model) ?? { slug: model, name: model };
}

/** True while `pick` is still the draft's choice; a newer pick, even of the same model, replaces it. */
export function isCurrentModelPick(
  draft:
    | {
        readonly activeProvider: ProviderInstanceId | null;
        readonly modelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>>;
      }
    | undefined,
  pick: ModelSelection,
): boolean {
  if (!draft?.activeProvider) return false;
  return draft.modelSelectionByProvider[draft.activeProvider] === pick;
}
