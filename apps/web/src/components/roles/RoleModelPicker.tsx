import { roleProtection, roleRequirement } from "@t3tools/client-runtime/state/roles";
import type { EnvironmentId, ModelSelection, ProjectId, RoleCardDraft } from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import { useId } from "react";

import { cn } from "~/lib/utils";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { resolveSelectableProviderInstanceEntry } from "~/providerInstances";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { RoleProtectionNotice, useRoleProtectionText } from "./RoleProtectionNotice";
import type { GetProviderNotice } from "./roleProtection.logic";
import { useRoleModel } from "./useRoleModel";

/** Picks a provider, model and its options, or null to follow the project. */
export function RoleModelPicker({
  environmentId,
  projectId,
  selection,
  access,
  disabled,
  layout = "panel",
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly selection: ModelSelection | null;
  /** The role's own limits, which not every agent can hold. */
  readonly access: Pick<RoleCardDraft, "permissionMode" | "workspaceMode">;
  readonly disabled: boolean;
  readonly layout?: "panel" | "editor";
  readonly onPick: (selection: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const defaultNoteId = useId();
  const describeProtection = useRoleProtectionText();
  const { settings, providers, entries, entry, ready, shown, model, name, effort } = useRoleModel(
    environmentId,
    projectId,
    selection,
  );
  const projectDefault = useRoleModel(environmentId, projectId, null).entry;
  const requirement = roleRequirement(access);
  const getProviderNotice: GetProviderNotice = (candidateId) => {
    const candidate = entries.find((item) => item.instanceId === candidateId);
    return candidate && requirement
      ? describeProtection(candidate.snapshot, requirement, candidate.displayName)
      : null;
  };
  const defaultBlocked =
    projectDefault !== undefined &&
    requirement !== null &&
    roleProtection(projectDefault.snapshot, requirement) === "unavailable";
  const instanceId =
    shown?.instanceId ?? resolveSelectableProviderInstanceEntry(entries, undefined)?.instanceId;
  const editor = layout === "editor";
  const detail =
    selection === null ? [gt`Project's default model`, effort].filter(Boolean).join(" · ") : null;
  const warning = !entries.some((candidate) => candidate.enabled)
    ? gt`Enable a provider in Settings`
    : !shown
      ? gt`No model is currently available for this chat.`
      : !ready
        ? gt`This provider isn't ready. Check Settings or choose another one.`
        : !model
          ? gt`The selected model is unavailable. Choose another model first.`
          : null;

  return (
    <div className={cn("flex min-w-0 flex-wrap items-center", editor ? "gap-1" : "gap-2")}>
      {entries.length > 0 && instanceId ? (
        <div className={cn("min-w-0 max-w-full", editor && "basis-full")}>
          <ProviderModelPicker
            environmentId={environmentId}
            activeInstanceId={instanceId}
            model={shown?.model ?? ""}
            lockedProvider={null}
            instanceEntries={entries}
            modelOptionsByInstance={getCustomModelOptionsByInstance(
              settings,
              providers,
              instanceId,
              shown?.model,
            )}
            disabled={disabled}
            getProviderNotice={getProviderNotice}
            getModelDisabledReason={(candidateId) => {
              const notice = getProviderNotice(candidateId);
              return notice?.blocked ? notice.message : null;
            }}
            triggerClassName={cn(
              "max-w-full rounded-lg border-input bg-background text-start sm:max-w-full",
              editor && "h-9 w-full px-3 sm:h-8",
            )}
            triggerDetail={detail}
            {...(!model ? { triggerLabel: name ?? gt`Choose model` } : {})}
            onInstanceModelChange={(nextInstanceId, nextModel) => {
              const next = pickModelSelection(shown, nextInstanceId, nextModel);
              if (selection === null || next !== shown) onPick(next);
            }}
          />
        </div>
      ) : (
        <span className="min-w-0 truncate text-sm text-muted-foreground">
          {name ?? gt`No providers available.`}
        </span>
      )}
      {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
      {selection && entry && (
        <TraitsPicker
          provider={entry.driverKind}
          instanceId={entry.instanceId}
          models={entry.models}
          model={model?.slug ?? selection.model}
          modelOptions={selection.options}
          allowPromptInjectedEffort={false}
          disabled={disabled}
          size={editor ? "xs" : "sm"}
          triggerClassName="max-w-full sm:max-w-full"
          onModelOptionsChange={(options) =>
            onPick(createModelSelection(selection.instanceId, selection.model, options))
          }
        />
      )}
      {selection && (
        <Button
          size="compact"
          variant="ghost-muted"
          disabled={disabled || defaultBlocked}
          aria-describedby={defaultBlocked ? defaultNoteId : undefined}
          onClick={(event) => {
            event.currentTarget.parentElement
              ?.querySelector<HTMLButtonElement>("[data-chat-provider-model-picker]")
              ?.focus();
            onPick(null);
          }}
        >
          {gt`Use the project's default`}
        </Button>
      )}
      {selection && defaultBlocked && (
        <p id={defaultNoteId} className="basis-full text-xs text-muted-foreground">
          {gt`This role can't use the project's default agent, ${{ agent: projectDefault.displayName }}.`}
        </p>
      )}
      {!warning && entry && requirement && getProviderNotice(entry.instanceId) && (
        <div className="min-w-0 basis-full">
          <RoleProtectionNotice provider={entry.snapshot} requirement={requirement} />
        </div>
      )}
      {warning && (
        <p role="status" className="basis-full text-xs text-warning-foreground">
          {warning}
        </p>
      )}
    </div>
  );
}
