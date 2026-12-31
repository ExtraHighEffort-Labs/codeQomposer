import { designBuilders } from "@t3tools/client-runtime/state/role-handoffs";
import type { DesignSnapshot, ProjectId, ProjectRole, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { useServerConfigs } from "~/state/entities";
import { useRoles } from "../roles/useRoles";
import { stackedThreadToast, toastManager } from "../ui/toast";

export interface DesignHandoff {
  /** The first is who Implement sends to. */
  readonly builders: readonly ProjectRole[];
  readonly send: (snapshot: DesignSnapshot, role: ProjectRole) => Promise<void>;
  /** Why the last design was not sent. */
  readonly error: string | null;
}

/** Hands a Design role's saved design to a role that writes code. */
export function useDesignHandoff(
  { environmentId, threadId }: ScopedThreadRef,
  projectId: ProjectId,
): DesignHandoff {
  const gt = useGT();
  const configs = useServerConfigs();
  const { team, role, canOperate, error, sendMessage, jump } = useRoles({
    environmentId,
    projectId,
    threadId,
  });
  const [failed, setFailed] = useState(false);
  // An older server would deliver the message without the design.
  const supported =
    configs.get(environmentId)?.environment.capabilities.designRoleHandoff === true && canOperate;
  return {
    builders: supported && team ? designBuilders(role, team, threadId) : [],
    error: failed ? (error ?? gt`The design was not sent. Try again.`) : null,
    send: async (snapshot, builder) => {
      setFailed(false);
      const { id, number, name } = snapshot;
      const sent = await sendMessage({
        projectId,
        threadId,
        targetRoleId: builder.id,
        summary: name
          ? gt`Implement “${{ name }}” (D${{ number }}) in this project.`
          : gt`Implement D${{ number }} in this project.`,
        designSnapshotId: id,
      });
      if (!sent) {
        setFailed(true);
        return;
      }
      const chat = sent.targetThreadId;
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt`D${{ number }} sent to ${{ role: builder.name }}`,
          ...(chat === null
            ? {}
            : { actionProps: { children: gt`Open chat`, onClick: () => void jump(chat) } }),
        }),
      );
    },
  };
}
