import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import {
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  resolveSelectableProviderInstanceEntry,
} from "~/providerInstances";
import { useQuietThreadShellSelector, useThreadModelSelection } from "~/state/entities";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import type { ModelTarget, TicketTarget } from "./TicketsPanel.logic";

/** What a target runs on. Null follows the Lead. */
export function useTicketModelChoice(
  { threadRef, projectId }: Pick<TicketTarget, "threadRef" | "projectId">,
  target: ModelTarget | null,
) {
  const { environmentId } = threadRef;
  const lead = useThreadModelSelection(threadRef);
  const leadOptions = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.modelSelection.options,
  );
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  const selectedId =
    target?.providerInstanceId ??
    (target?.driverKind
      ? entries.find((entry) => entry.driverKind === target.driverKind)?.instanceId
      : lead?.instanceId);
  const entry = entries.find((candidate) => candidate.instanceId === selectedId);
  const instanceId =
    selectedId ?? resolveSelectableProviderInstanceEntry(entries, undefined)?.instanceId;
  const model = target?.model ?? (selectedId === lead?.instanceId ? lead?.model : undefined);
  // Delegation merges matching Lead options unless an explicit empty list clears them.
  const inherited =
    lead && selectedId === lead.instanceId && model === lead.model && target?.options?.length !== 0
      ? leadOptions
      : undefined;
  const options = [
    ...(target?.options ?? []),
    ...(inherited?.filter(({ id }) => !target?.options?.some((option) => option.id === id)) ?? []),
  ];
  // A retained catalog can keep the picker usable after a failed provider check.
  const ready =
    !!entry &&
    isProviderInstancePickerReady(entry) &&
    entry.installed &&
    entry.status !== "error" &&
    entry.status !== "disabled" &&
    entry.snapshot.auth.status !== "unauthenticated";
  return { settings, providers, entries, selectedId, entry, instanceId, model, options, ready };
}

/** Picks a provider and model, or null for whatever the Lead runs on. */
export function TicketModelPicker({
  threadRef,
  projectId,
  target,
  disabled,
  unavailableMessage,
  reset,
  onPick,
}: Pick<TicketTarget, "threadRef" | "projectId"> & {
  readonly target: ModelTarget | null;
  readonly disabled: boolean;
  readonly unavailableMessage?: string;
  /** Names the button that undoes a choice. Null hides it where `target` is already the default. */
  readonly reset?: string | null;
  readonly onPick: (target: ModelTarget | null) => void;
}) {
  const gt = useGT();
  const { environmentId } = threadRef;
  const { settings, providers, entries, selectedId, entry, instanceId, model, options, ready } =
    useTicketModelChoice({ threadRef, projectId }, target);
  const label = target ? (target.model ? undefined : entry?.displayName) : gt`Lead's model`;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {entries.length > 0 && instanceId ? (
        <div className="min-w-0 rounded-lg border border-input bg-background">
          <ProviderModelPicker
            environmentId={environmentId}
            activeInstanceId={instanceId}
            model={model ?? ""}
            lockedProvider={null}
            instanceEntries={entries}
            modelOptionsByInstance={getCustomModelOptionsByInstance(
              settings,
              providers,
              instanceId,
              model ?? null,
            )}
            disabled={disabled}
            {...(label ? { triggerLabel: label } : {})}
            onInstanceModelChange={(providerInstanceId, picked) =>
              onPick(
                target && selectedId === providerInstanceId && model === picked
                  ? { ...target, providerInstanceId, model: picked }
                  : { providerInstanceId, model: picked },
              )
            }
          />
        </div>
      ) : (
        <span className="text-muted-foreground">{gt`No providers available.`}</span>
      )}
      {entry && model && (
        <TraitsPicker
          provider={entry.driverKind}
          instanceId={entry.instanceId}
          models={entry.models}
          model={model}
          modelOptions={options}
          allowPromptInjectedEffort={false}
          disabled={disabled}
          onModelOptionsChange={(next) =>
            onPick({
              ...target,
              providerInstanceId: entry.instanceId,
              model,
              options: next ?? [],
            })
          }
        />
      )}
      {target && reset !== null && (
        <Button
          size="compact"
          variant="ghost-muted"
          disabled={disabled}
          onClick={(event) => {
            event.currentTarget.parentElement?.querySelector("button")?.focus();
            onPick(null);
          }}
        >
          {reset ?? gt`Use the Lead's model`}
        </Button>
      )}
      {unavailableMessage && !ready && (
        <p role="status" className="basis-full text-xs text-warning-foreground">
          {unavailableMessage}
        </p>
      )}
    </div>
  );
}
