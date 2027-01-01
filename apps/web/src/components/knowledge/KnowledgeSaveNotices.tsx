import { announceKnowledgeSaves, memoryNoteRoleId } from "@t3tools/client-runtime/state/knowledge";
import type { EnvironmentId, KnowledgeReceiptInfo, ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { useFeatures } from "~/state/features";
import { useEnvironmentQuery } from "~/state/query";
import { roleEnvironment } from "~/state/roles";
import { openRole } from "../roles/openRole";
import { toastManager } from "../ui/toast";
import { openKnowledge } from "./openKnowledge";
import type { KnowledgeTarget } from "./useKnowledgePanel";

/** Every save of one note shares a toast, so repeats refresh it instead of stacking. */
export const knowledgeSaveToastId = (
  environmentId: EnvironmentId,
  projectId: ProjectId,
  noteId: string,
) => `knowledge-save:${JSON.stringify([environmentId, projectId, noteId])}`;

/** Says briefly that a note was saved while this chat is open. Undo stays in Knowledge. */
export function KnowledgeSaveNotices({
  threadRef,
  projectId,
  receipts,
}: KnowledgeTarget & { readonly receipts: readonly KnowledgeReceiptInfo[] }) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const { roles } = useFeatures(environmentId);
  const team = useEnvironmentQuery(
    roles ? roleEnvironment.state({ environmentId, input: { projectId, threadId } }) : null,
  );
  const boundRole = team.data?.bindings.find((binding) => binding.threadId === threadId)?.roleId;
  const role = team.data?.roles.find(({ id }) => id === boundRole);

  const notify = useEffectEvent(({ noteId, title }: KnowledgeReceiptInfo) => {
    const id = knowledgeSaveToastId(environmentId, projectId, noteId);
    // The Role tab only shows this chat's own role. Knowledge lists every change made here.
    const inRoleTab = role?.memoryPath !== undefined && role.id === memoryNoteRoleId(noteId);
    toastManager.add({
      id,
      type: "success",
      title: gt`Saved ${{ title }}`,
      data: { threadRef },
      actionProps: {
        children: gt`View changes`,
        onClick: () => {
          toastManager.close(id);
          if (!inRoleTab || !openRole(threadRef)) openKnowledge(threadRef, noteId);
        },
      },
    });
  });

  const announced = useRef<ReadonlySet<string> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- turns saves the server reports into toasts, once each
  useEffect(() => {
    const next = announceKnowledgeSaves(receipts, announced.current);
    announced.current = next.announced;
    for (const receipt of next.saves) notify(receipt);
  }, [receipts]);

  return null;
}
