import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { providersIgnoringCheckedAtAtom } from "../../state/server";

export function useProjectModelChoices(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  return {
    entries: providerInstanceEntriesFor(providers, settings, projectId),
    options: getCustomModelOptionsByInstance(settings, providers),
  };
}
