import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { formatModelSelectionEffort } from "@t3tools/client-runtime/state/thread-execution";
import {
  type EnvironmentId,
  isManagedDriverAllowed,
  type ModelSelection,
  type ProjectId,
} from "@t3tools/contracts";
import { resolveSelectableModel } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveRoleModelSelection } from "@t3tools/shared/usageLimits";

import { useNowAfterDeadlines } from "~/hooks/useDeadline";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getAppModelOptionsForInstance } from "~/modelSelection";
import { isProviderInstancePickerReady, providerInstanceEntriesFor } from "~/providerInstances";
import { isRuntimeModelDefaultAlias } from "~/providerModels";
import { useProject } from "~/state/entities";
import { useManagedPolicy } from "~/state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";

export function useRoleModel(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  selection: ModelSelection | null,
) {
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);
  const effective = resolveProjectSettings(settings, projectId, project).settings;
  const deadlines =
    selection === null && effective.fallbackModelSelection
      ? providers.flatMap(({ usageLimits }) =>
          (usageLimits?.windows ?? []).flatMap(({ usedPercent, resetsAt }) =>
            (usedPercent ?? 0) >= 100 && resetsAt ? [Date.parse(resetsAt)] : [],
          ),
        )
      : [];
  const now = useNowAfterDeadlines(deadlines);
  const resolved = resolveRoleModelSelection({
    explicitSelection: selection,
    settings: effective,
    projectId,
    providers,
    managedPolicy,
    now,
  });
  const entries = providerInstanceEntriesFor(providers, settings, projectId);
  const entry = entries.find((candidate) => candidate.instanceId === resolved?.instanceId);
  const ready =
    !!entry &&
    isManagedDriverAllowed(managedPolicy, entry.driverKind) &&
    isProviderInstancePickerReady(entry) &&
    entry.installed &&
    entry.status !== "error" &&
    entry.status !== "disabled" &&
    entry.snapshot.auth.status !== "unauthenticated";
  const options = entry ? getAppModelOptionsForInstance(settings, entry) : [];
  const slug =
    entry && resolved
      ? (resolveSelectableModel(entry.driverKind, resolved.model, options) ??
        (isRuntimeModelDefaultAlias(entry.driverKind, resolved.model)
          ? options.find((option) => option.isDefault)?.slug
          : undefined))
      : undefined;
  const model = options.find((option) => option.slug === slug);
  const name = model ? getTriggerDisplayModelName(model, entry?.driverKind) : resolved?.model;
  const shown = resolved && model ? { ...resolved, model: model.slug } : resolved;
  const effort = shown ? formatModelSelectionEffort(shown, entry?.models) : null;
  return { settings, providers, entries, entry, ready, shown, model, name, effort };
}
