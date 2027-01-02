import { currentRoleChat } from "@t3tools/client-runtime/state/role-cards";
import {
  discardHandoffMessage,
  editHandoffMessage,
  HANDOFF_SUMMARY_LIMIT,
  handoffDecision,
  type HandoffEdit,
  inactiveHandoffRole,
  isOutdatedEdit,
  isRevisedHandoff,
  visibleHandoffs,
} from "@t3tools/client-runtime/state/role-handoffs";
import type { ProjectId, RoleHandoff, RoleTeam, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon, CirclePauseIcon, XIcon } from "lucide-react";
import { Fragment, type ReactNode, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { create } from "zustand";

import { cn } from "~/lib/utils";
import { useFeatures } from "~/state/features";
import { DesignSwarmNote } from "../design/DesignSwarmChoice";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { ApproveHandoffButton, HandoffProtectionNotice } from "./HandoffApproval";
import { useIsSendingRoleMessage } from "./roleMessages";
import { RoleMessageReceipt } from "./RoleMessageReceipt";
import { RoleRecipient, RoleRecipientSelect } from "./RoleRecipientSelect";
import { RoleReferences, useNoteReferences } from "./RoleReferences";
import { useProjectShells } from "./useRoleChats";
import { useRoles } from "./useRoles";
import "./role-handoffs.css";

export interface RoleChatProps {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
}

type Roles = ReturnType<typeof useRoles>;

// Switching chats unmounts the card, so its edits are kept outside it.
const useSuggestionEdits = create<ReadonlyMap<string, HandoffEdit>>(() => new Map());

function setSuggestionEdit(key: string, edit: HandoffEdit | null) {
  useSuggestionEdits.setState((current) => {
    const next = new Map(current);
    if (edit === null) next.delete(key);
    else next.set(key, edit);
    return next;
  }, true);
}

export function threadKeyOf({ environmentId, threadId }: ScopedThreadRef) {
  return `${environmentId}:${threadId}`;
}

export function roleName(team: RoleTeam, roleId: string) {
  return team.roles.find((role) => role.id === roleId)?.name ?? roleId;
}

/** Says that Auto-collaborate held this message as a repeat, and how to go on. */
export function HandoffPausedNote({ id }: { readonly id: string }) {
  const gt = useGT();
  return (
    <p id={id} className="flex min-w-0 items-start gap-1.5 text-xs text-warning-foreground">
      <CirclePauseIcon aria-hidden className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        {gt`Auto-collaborate paused on a repeated handoff. Approve to continue.`}
      </span>
    </p>
  );
}

/** Marks a waiting message its role has revised. Stays mounted, so a later revision is announced. */
export function HandoffUpdatedBadge({
  handoff,
  role,
}: {
  readonly handoff: RoleHandoff;
  /** The name of who would get it. */
  readonly role: string;
}) {
  const gt = useGT();
  const revised = isRevisedHandoff(handoff);
  return (
    <>
      <span role="status" className="sr-only">
        {revised && <span key={handoff.revision}>{gt`Updated message to @${{ role }}`}</span>}
      </span>
      {revised && (
        <Badge variant="info" size="sm" aria-hidden>
          {gt({ context: "badge on a proposed message that its agent has revised" })`Updated`}
        </Badge>
      )}
    </>
  );
}

/** Whether the whole message shows. Each revision opens it, since a folded one can hide the change. */
export function useMessageFold(handoff: RoleHandoff) {
  const { revision } = handoff;
  const [chosen, setChosen] = useState<{
    readonly open: boolean;
    readonly revision: number | undefined;
  } | null>(null);
  const open =
    chosen !== null && chosen.revision === revision ? chosen.open : isRevisedHandoff(handoff);
  return [open, (next: boolean) => setChosen({ open: next, revision })] as const;
}

/** Messages to teammates that wait for the person's answer, and those they just approved. */
export function RoleHandoffs({
  covered,
  ...props
}: RoleChatProps & {
  /** Something else fills the chat's space, so nobody can see its messages. */
  readonly covered: boolean;
}) {
  const features = useFeatures(props.threadRef.environmentId);
  return features.roles ? (
    <Fragment key={`${props.projectId}:${threadKeyOf(props.threadRef)}`}>
      <RoleMessageReceipt {...props} covered={covered} />
      <ThreadHandoffs {...props} />
    </Fragment>
  ) : null;
}

function ThreadHandoffs({ threadRef, projectId }: RoleChatProps) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const roles = useRoles({ environmentId, projectId, threadId });
  const sending = useIsSendingRoleMessage(threadRef);
  const [kept, setKept] = useState<ReadonlyMap<string, RoleHandoff>>(() => new Map());
  const { team } = roles;
  if (!team || !roles.role) return null;
  const handoffs = visibleHandoffs(team.handoffs, threadId, kept).filter(
    // The form saves a message just before it sends it.
    ({ status, origin }) => !(sending && status === "pending" && origin === "human"),
  );
  if (handoffs.length === 0) return null;
  const hide = (id: string) =>
    setKept((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });

  return (
    <section
      aria-label={gt`Messages to teammates`}
      className="mb-2 flex max-h-[40dvh] min-w-0 flex-col gap-1.5 overflow-y-auto"
    >
      {handoffs.map((handoff) => (
        <SuggestionCard
          key={handoff.id}
          handoff={handoff}
          team={team}
          roles={roles}
          threadRef={threadRef}
          onSent={(sent) => setKept((current) => new Map(current).set(sent.id, sent))}
          onHide={hide}
        />
      ))}
    </section>
  );
}

function SuggestionCard({
  handoff: stored,
  team,
  roles,
  threadRef,
  onSent,
  onHide,
}: {
  readonly handoff: RoleHandoff;
  readonly team: RoleTeam;
  readonly roles: Roles;
  readonly threadRef: ScopedThreadRef;
  readonly onSent: (handoff: RoleHandoff) => void;
  readonly onHide: (id: string) => void;
}) {
  const gt = useGT();
  const id = useId();
  const cardRef = useRef<HTMLElement>(null);
  // Two clicks can land before a render.
  const inFlight = useRef(false);
  const [failed, setFailed] = useState(false);
  // The answer can arrive before the team update that carries it.
  const [decided, setDecided] = useState<RoleHandoff | null>(null);
  const handoff = stored.status === "pending" && decided ? decided : stored;
  const [open, setOpen] = useMessageFold(handoff);
  const editKey = `${threadRef.environmentId}:${handoff.id}`;
  const edit = useSuggestionEdits((edits) => edits.get(editKey));
  const notes = useNoteReferences(
    { threadRef, projectId: handoff.projectId },
    handoff.noteIds ?? [],
  );
  if (handoff.status === "dismissed") return null;

  const cardProps = {
    ref: cardRef,
    tabIndex: -1,
    "data-role-handoff": handoff.status,
    "aria-labelledby": `${id}-title`,
    className:
      "flex min-w-0 shrink-0 flex-col gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
  };

  if (handoff.status === "sent") {
    const name = roleName(team, handoff.targetRoleId);
    return (
      <article {...cardProps}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <CheckIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />
          <h3 id={`${id}-title`} role="status" className="min-w-0 flex-auto basis-32 wrap-anywhere">
            {handoff.autoApproved
              ? gt`Sent automatically to @${{ role: name }}`
              : gt`Sent to @${{ role: name }}`}
          </h3>
          <OpenRoleChat
            roles={roles}
            team={team}
            roleId={handoff.targetRoleId}
            threadRef={threadRef}
          >
            {gt`Open @${{ role: name }}`}
          </OpenRoleChat>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Hide`}
            onClick={() => onHide(handoff.id)}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      </article>
    );
  }

  const targetRoleId = edit?.targetRoleId ?? handoff.targetRoleId;
  const target = team.roles.find((role) => role.id === targetRoleId);
  const recipient = { environmentId: threadRef.environmentId, handoff, target };
  const targetName = roleName(team, targetRoleId);
  const targets = team.roles.filter((role) => role.id !== handoff.sourceRoleId && !role.archived);
  const inactiveRoleId = inactiveHandoffRole({ ...handoff, targetRoleId }, team.roles);
  const summary = edit?.summary ?? handoff.summary;
  const editing = edit?.summary !== undefined;
  const outdated = isOutdatedEdit(edit, handoff);
  const disabled = roles.busy || !roles.canOperate;
  // An older host ignores the new recipient and would send to the first one.
  const canRedirect = team.handoffRedirect === true;
  const expanded = open || editing;

  async function decide(decision: "approve" | "dismiss") {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setFailed(false);
    const card = cardRef.current;
    const ownerDocument = card?.ownerDocument;
    const hadFocus = card?.contains(ownerDocument?.activeElement ?? null) ?? false;
    const result = await roles
      .decide(
        handoffDecision(handoff, decision, {
          summary: summary.trim(),
          ...(canRedirect && { targetRoleId }),
        }),
      )
      .finally(() => {
        inFlight.current = false;
      });
    if (!result) {
      setFailed(true);
      return;
    }
    setSuggestionEdit(editKey, null);
    if (result.status === "sent") onSent(result);
    flushSync(() => setDecided(result));
    // The pressed button is gone, so focus stays with the card unless the person moved on.
    if (hadFocus && ownerDocument?.activeElement === ownerDocument?.body) card?.focus();
  }

  /** Edits the message, or keeps the edits made over an earlier revision. False drops them. */
  function changeMessage(edited: boolean) {
    flushSync(() => {
      setFailed(false);
      setOpen(true);
      setSuggestionEdit(
        editKey,
        edited ? editHandoffMessage(edit, handoff) : discardHandoffMessage(edit),
      );
    });
    if (edited) cardRef.current?.querySelector("textarea")?.focus();
  }

  return (
    <article {...cardProps} aria-busy={roles.busy}>
      <h3 id={`${id}-title`} className="sr-only">
        {gt`Message to @${{ role: targetName }}`}
      </h3>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <div className="flex min-w-0 max-w-full items-center gap-1.5">
          <span aria-hidden className="shrink-0 text-xs text-muted-foreground">
            {gt({ context: "before the name of who gets a message" })`To`}
          </span>
          {canRedirect && roles.canOperate ? (
            <RoleRecipientSelect
              compact
              label={gt`Send to`}
              targets={targets}
              target={target}
              disabled={disabled}
              onChange={(roleId) => setSuggestionEdit(editKey, { ...edit, targetRoleId: roleId })}
            />
          ) : target ? (
            <RoleRecipient role={target} />
          ) : (
            <span dir="auto" className="min-w-0 truncate">
              @{targetName}
            </span>
          )}
        </div>
        <Badge variant="chip" size="sm">
          {handoff.origin === "agent"
            ? gt`Suggested by agent`
            : gt({ context: "a message that waits to be sent" })`Not sent yet`}
        </Badge>
        <HandoffUpdatedBadge handoff={handoff} role={targetName} />
        <div className="ms-auto flex shrink-0 items-center gap-1 pointer-coarse:gap-3">
          <ApproveHandoffButton
            {...recipient}
            disabled={disabled || outdated || inactiveRoleId !== null || summary.trim() === ""}
            noticeId={`${id}-protection`}
            describedBy={
              outdated ? `${id}-outdated` : handoff.autoPaused ? `${id}-paused` : undefined
            }
            onApprove={() => void decide("approve")}
          />
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={disabled}
            onClick={() => void decide("dismiss")}
          >
            {gt({ context: "decline a proposed handoff" })`Dismiss`}
          </Button>
        </div>
      </div>

      <HandoffProtectionNotice {...recipient} id={`${id}-protection`} />
      {handoff.autoPaused && <HandoffPausedNote id={`${id}-paused`} />}
      {!editing && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={`${id}-details`}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-start text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 motion-chevron", !expanded && "-rotate-90")}
          />
          <span dir="auto" className="min-w-0 flex-1 truncate">
            {expanded ? gt`Hide message` : handoff.summary}
          </span>
        </button>
      )}
      <div id={`${id}-details`} hidden={!expanded}>
        <div className="flex min-w-0 flex-col gap-2 pb-1">
          {outdated && (
            <div className="flex min-w-0 flex-col gap-1">
              <p id={`${id}-outdated`} className="text-xs text-warning-foreground wrap-anywhere">
                {gt`This message was updated while you were editing it. Choose which version to send.`}
              </p>
              <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                {handoff.summary}
              </p>
            </div>
          )}
          {editing ? (
            <Textarea
              aria-label={outdated ? gt`Your edited message` : gt`Message`}
              rows={3}
              maxLength={HANDOFF_SUMMARY_LIMIT}
              readOnly={disabled}
              value={summary}
              onChange={(event) =>
                setSuggestionEdit(editKey, { ...edit, summary: event.target.value })
              }
            />
          ) : (
            <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
              {handoff.summary}
            </p>
          )}
          <RoleReferences references={{ ...handoff, notes }} threadRef={threadRef} />
          <div className="flex min-w-0 flex-wrap gap-1.5 pointer-coarse:gap-3">
            <Button
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => changeMessage(!editing)}
            >
              {outdated ? gt`Use updated message` : editing ? gt`Discard edits` : gt`Edit message`}
            </Button>
            {outdated && (
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => changeMessage(true)}
              >
                {gt`Keep my edits`}
              </Button>
            )}
          </div>
        </div>
      </div>

      <DesignSwarmNote handoff={handoff} />
      {inactiveRoleId !== null && (
        <p className="text-xs text-warning-foreground">
          {gt`@${{ role: roleName(team, inactiveRoleId) }} is not on this project's active team. Restore the role to send this.`}
        </p>
      )}
      {!roles.canOperate && (
        <p className="text-xs text-muted-foreground">
          {gt`Only someone who can run agents here can answer this handoff.`}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive-foreground">
          {roles.error ?? gt`The message was not updated. Try again.`}
        </p>
      )}
    </article>
  );
}

/** Goes to the role's chat as it is now. The chat a handoff was sent in can be archived since. */
export function OpenRoleChat({
  roles,
  team,
  roleId,
  threadRef,
  onOpen,
  children,
}: {
  readonly roles: Roles;
  readonly team: RoleTeam;
  readonly roleId: string;
  readonly threadRef: ScopedThreadRef;
  readonly onOpen?: () => void;
  readonly children: ReactNode;
}) {
  const shells = useProjectShells(threadRef.environmentId, team.projectId);
  const chat = currentRoleChat(team, roleId, shells);
  return (
    <Button
      size="xs-multiline"
      variant="outline"
      className="max-w-full"
      disabled={chat === null}
      onClick={() => {
        if (chat === null) return;
        onOpen?.();
        void roles.visit(roleId, chat);
      }}
    >
      <span className="min-w-0 wrap-anywhere">{children}</span>
      <ArrowUpRightIcon aria-hidden />
    </Button>
  );
}
