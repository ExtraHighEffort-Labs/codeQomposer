import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { deriveWorkspaceMutationId } from "@t3tools/client-runtime/state/threads";
import type { DesignFileName, EnvironmentId } from "@t3tools/contracts";

import { designEnvironment } from "~/state/design";
import {
  useProject,
  useQuietThreadVisibleTurnItems,
  useThreadCheckpointSummaries,
  useThreadWorkspace,
} from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQueryData } from "~/state/query";
import type { DesignStudio } from "./designStudio";

/** A style file at the top of the project, as `useProjectStyle` reads it. */
export const projectStyleFileAtom = (
  environmentId: EnvironmentId,
  cwd: string,
  file: DesignFileName,
) =>
  projectEnvironment.readFile({
    environmentId,
    input: { cwd, relativePath: file, allowMissing: true },
  });

/**
 * The draft's style files, when each one is the same as the project's own. Compared, not
 * remembered: the draft is read again at each revision, the project's files whenever the chat's
 * agent may have changed them.
 */
export function useProjectStyle(
  { threadRef, state }: Pick<DesignStudio, "threadRef" | "state">,
  enabled: boolean,
): readonly DesignFileName[] | null {
  const { environmentId, threadId } = threadRef;
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(workspace && scopeProjectRef(environmentId, workspace.projectId));
  const cwd = workspace?.worktreePath ?? project?.workspaceRoot ?? null;
  const readsFor = enabled ? threadRef : null;
  const workspaceRevision = deriveWorkspaceMutationId(
    useQuietThreadVisibleTurnItems(readsFor),
    useThreadCheckpointSummaries(readsFor).at(-1)?.completedAt ?? null,
  );
  const has = (file: DesignFileName) => state?.files.some((entry) => entry.file === file) ?? false;
  const draftOf = (file: DesignFileName) =>
    enabled && state && has(file)
      ? revisionedQuery(
          designEnvironment.file({ environmentId, input: { threadId, file } }),
          String(state.revision),
        )
      : null;
  const projectOf = (file: DesignFileName) =>
    enabled && cwd !== null && has(file)
      ? revisionedQuery(projectStyleFileAtom(environmentId, cwd, file), workspaceRevision)
      : null;
  const rules = useEnvironmentQueryData(draftOf("DESIGN.md"));
  const tokens = useEnvironmentQueryData(draftOf("tokens.css"));
  const projectRules = useEnvironmentQueryData(projectOf("DESIGN.md"));
  const projectTokens = useEnvironmentQueryData(projectOf("tokens.css"));
  const style = [
    { file: "DESIGN.md", draft: rules, own: projectRules },
    { file: "tokens.css", draft: tokens, own: projectTokens },
  ] as const;
  const used = style.filter(({ file }) => has(file));
  return used.length > 0 &&
    used.every(({ draft, own }) => draft !== null && draft.content === own?.contents)
    ? used.map(({ file }) => file)
    : null;
}
