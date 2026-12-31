import { useAtomValue } from "@effect/atom-react";
import { isSwarmNote } from "@t3tools/client-runtime/state/swarm-knowledge";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  DEFAULT_KNOWLEDGE_PROJECT,
  KNOWLEDGE_INTERNAL_ROOT_ID,
  type EnvironmentId,
  hasKnowledgeMapping,
  internalKnowledgeEnabled,
  isKnowledgeDesignNoteId,
  type KnowledgeMapping,
  type KnowledgeNote,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import { knowledgeEnvironment } from "~/state/knowledge";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";

export interface KnowledgeTarget {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly draft?: boolean;
}

export function useKnowledgePanel(
  { threadRef, projectId, draft }: KnowledgeTarget,
  options?: { readonly includeLinkTargets: boolean },
) {
  const { environmentId, threadId } = threadRef;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canReadThread = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canRead = canReadFiles && canReadThread;
  const enabled = canRead && settings && hasKnowledgeMapping(settings, projectId);
  const project = enabled
    ? (settings.projectSettingsOverrides[projectId]?.knowledge ?? DEFAULT_KNOWLEDGE_PROJECT)
    : undefined;
  const query = useEnvironmentQuery(
    project
      ? knowledgeEnvironment.state({
          environmentId,
          input: { projectId, ...(!draft && { threadId }), ...options },
        })
      : null,
  );
  const state = query.isSuccess && query.data?.connected ? query.data : null;
  const capture = state?.captureTarget;
  return { canRead, settings, project, query, state, capture };
}

/** Role files and memory live in the built-in notes, which a project can turn off. */
export function useBuiltInNotes(environmentId: EnvironmentId, projectId: ProjectId) {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  return (
    settings !== null &&
    internalKnowledgeEnabled(settings.projectSettingsOverrides[projectId]?.knowledge)
  );
}

export function writableNote(
  mappings: readonly KnowledgeMapping[],
  { id, roleGuidance }: KnowledgeNote,
) {
  if (isSwarmNote({ id }) || isKnowledgeDesignNoteId(id) || roleGuidance) return false;
  if (id.startsWith(KNOWLEDGE_INTERNAL_ROOT_ID + "/")) return true;
  let closest: KnowledgeMapping | undefined;
  let length = -1;
  for (const mapping of mappings) {
    const prefix = mapping.rootId + "/" + (mapping.folder === "." ? "" : mapping.folder + "/");
    if (
      id.startsWith(prefix) &&
      (prefix.length > length || (prefix.length === length && !mapping.writable))
    ) {
      closest = mapping;
      length = prefix.length;
    }
  }
  return closest?.writable === true;
}
