import type { EnvironmentId, ModelSelection, ProjectId, UnifiedSettings } from "@t3tools/contracts";
import { pickModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { useEnvironmentProviders } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useTextGenerationTargets } from "../../textGenerators";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";

export function useIllustrationModels(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
  settings: UnifiedSettings,
  selection: ModelSelection | null,
) {
  const available = useEnvironmentProviders();
  const targets = useTextGenerationTargets({
    environmentId,
    projectId,
    settings,
    providers:
      (environmentId ? available.get(environmentId) : undefined)?.filter(
        (p) => p.supportsTextGeneration !== false,
      ) ?? EMPTY_SERVER_PROVIDERS,
    selections: [selection],
  });
  // The picker needs a highlighted row even when no account is selected.
  const highlight = selection ?? resolveAppModelSelectionState(settings, targets.providers);
  const modelOptionsByInstance = getTextGenerationModelOptionsByInstance(
    settings,
    targets.providers,
    selection?.instanceId,
    selection?.model,
  );
  const entry = targets.entries.find((it) => it.instanceId === selection?.instanceId);
  const usable = !!(
    selection &&
    entry?.enabled &&
    entry.isAvailable &&
    modelOptionsByInstance
      .get(entry.instanceId)
      ?.some((m) => m.slug === selection.model && !m.isUnavailable)
  );
  return {
    environmentId,
    selection,
    highlight,
    modelOptionsByInstance,
    entries: targets.entries,
    usable,
  };
}

export function IllustrationModel({
  source,
  onPick,
  automatic = false,
  disabledReason,
}: {
  source: ReturnType<typeof useIllustrationModels>;
  onPick: (selection: ModelSelection) => void;
  automatic?: boolean;
  disabledReason?: (instance: ModelSelection["instanceId"], model: string) => string | null;
}) {
  const gt = useGT();
  if (!source.entries.length)
    return (
      <span className="text-muted-foreground">{gt`No text generation providers available.`}</span>
    );
  return (
    <ProviderModelPicker
      environmentId={source.environmentId}
      activeInstanceId={source.highlight.instanceId}
      model={source.highlight.model}
      lockedProvider={null}
      instanceEntries={source.entries}
      modelOptionsByInstance={source.modelOptionsByInstance}
      {...(!source.selection
        ? { triggerLabel: automatic ? gt`Current agent` : gt`Choose a model` }
        : {})}
      {...(disabledReason ? { getModelDisabledReason: disabledReason } : {})}
      onInstanceModelChange={(instance, model) =>
        onPick(pickModelSelection(source.selection, instance, model))
      }
    />
  );
}
