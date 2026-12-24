import {
  type EnvironmentId,
  type ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { helperAgentLabel } from "@t3tools/shared/helperAgentLabel";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  resolveReviewGuideModelSelection,
  resolveSourceControlWriterModelSelection,
} from "@t3tools/shared/serverSettings";

import { useEnvironmentSettings } from "../hooks/useSettings";
import { useEnvironmentProviders } from "../state/environments";

/**
 * The agent and model a source-control helper will run on, resolved the way the server resolves
 * it for this project: the dedicated model when it is usable, otherwise the configured cascade.
 */
export function resolveHelperAgentLabel(
  unified: ServerSettings,
  providers: ReadonlyArray<ServerProvider> | undefined,
  projectId: ProjectId | null,
  helper: "writer" | "reviewGuide",
): string | null {
  const settings = resolveProjectSettings(unified, projectId).settings;
  const selection =
    helper === "writer"
      ? resolveSourceControlWriterModelSelection(settings, providers, projectId)
      : resolveReviewGuideModelSelection(settings, providers, projectId);
  return helperAgentLabel(
    selection,
    (instanceId) => settings.providerInstances[ProviderInstanceId.make(instanceId)]?.driver,
  );
}

export function useHelperAgentLabel(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  helper: "writer" | "reviewGuide",
): string | null {
  const providers = useEnvironmentProviders().get(environmentId);
  return useEnvironmentSettings(environmentId, (unified) =>
    resolveHelperAgentLabel(unified, providers, projectId, helper),
  );
}

/** One quiet line under a control that starts a helper request, naming who will answer it. */
export function HelperAgentNote(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly helper: "writer" | "reviewGuide";
  readonly children: (agent: string) => string;
  readonly className?: string;
}) {
  const agent = useHelperAgentLabel(props.environmentId, props.projectId, props.helper);
  if (agent === null) return null;
  return (
    <p className={props.className ?? "text-xs text-muted-foreground"} data-helper-agent="">
      {props.children(agent)}
    </p>
  );
}
