import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isRoleProviderBlocked } from "@t3tools/client-runtime/state/roles";
import type { EnvironmentId, ProjectRole, RoleHandoff } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { SendIcon } from "lucide-react";

import { useQuietThreadShell } from "~/state/entities";
import { Button } from "../ui/button";
import { RoleProtectionNotice } from "./RoleProtectionNotice";
import { useRoleModel } from "./useRoleModel";

interface HandoffRecipient {
  readonly environmentId: EnvironmentId;
  readonly handoff: RoleHandoff;
  /** Who gets the handoff now, which can be someone other than its first recipient. */
  readonly target: ProjectRole | undefined;
}

/**
 * The agent that would answer the handoff, if it can't hold its read-only role. Unlike a post in
 * the Studio Room, a handoff keeps the model of the role's chat, and only a role with no chat yet
 * starts on its card's.
 */
function useBlockedProvider({ environmentId, handoff, target }: HandoffRecipient) {
  const chatId = target?.primaryThreadId ?? null;
  const chat = useQuietThreadShell(chatId === null ? null : scopeThreadRef(environmentId, chatId));
  const { entry } = useRoleModel(
    environmentId,
    handoff.projectId,
    chat?.modelSelection ?? target?.modelSelection ?? null,
  );
  // Without its chat loaded, the agent is unknown, and the host checks it.
  const provider = chatId !== null && chat === null ? undefined : entry?.snapshot;
  return isRoleProviderBlocked(target?.permissionMode, provider) ? provider : undefined;
}

// These two read the providers themselves, so a card that was already answered never does.

/** Sends a pending handoff. `noticeId` is the id of the `HandoffProtectionNotice` beside it. */
export function ApproveHandoffButton({
  disabled,
  noticeId,
  describedBy,
  onApprove,
  ...recipient
}: HandoffRecipient & {
  readonly disabled: boolean;
  readonly noticeId: string;
  readonly describedBy?: string | undefined;
  readonly onApprove: () => void;
}) {
  const gt = useGT();
  const blocked = useBlockedProvider(recipient) !== undefined;
  return (
    <Button
      size="xs"
      disabled={disabled || blocked}
      aria-describedby={blocked ? noticeId : describedBy}
      onClick={onApprove}
    >
      <SendIcon aria-hidden />
      {recipient.handoff.origin === "agent"
        ? gt`Approve & send`
        : gt({ context: "button, sends a message" })`Send`}
    </Button>
  );
}

/** Says why a pending handoff can't be sent to this role. Empty when it can. */
export function HandoffProtectionNotice({
  id,
  ...recipient
}: HandoffRecipient & { readonly id: string }) {
  const provider = useBlockedProvider(recipient);
  return provider ? (
    <div id={id} className="min-w-0">
      <RoleProtectionNotice provider={provider} />
    </div>
  ) : null;
}
