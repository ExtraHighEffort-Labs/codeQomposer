import {
  changeReferences,
  draftFromReply,
  EMPTY_HANDOFF_DRAFT,
  HANDOFF_NOTE_LIMIT,
  HANDOFF_SUMMARY_LIMIT,
  type HandoffDraft,
  handoffDraftProblems,
  handoffProposal,
  handoffRecipient,
  linkReference,
  openReference,
  pastHandoffs,
} from "@t3tools/client-runtime/state/role-handoffs";
import type {
  KnowledgeNote,
  ProposeRoleHandoffInput,
  RoleHandoff,
  RoleTeam,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FilePenLineIcon, PlusIcon, SendIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { cn, randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useFeatures } from "~/state/features";
import { environmentThreadDetails } from "~/state/threads";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon } from "../ui/input-group";
import { Label } from "../ui/label";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useRoleEditor } from "./RoleEditor";
import { OpenRoleChat, type RoleChatProps, roleName, threadKeyOf } from "./RoleHandoffs";
import { RoleRecipientSelect } from "./RoleRecipientSelect";
import {
  type RemovedReference,
  RoleReferencePicker,
  RoleReferences,
  useNoteReferences,
  useReferenceOptions,
} from "./RoleReferences";
import { useRoles } from "./useRoles";

type Roles = ReturnType<typeof useRoles>;

type RoleMessageButtonProps = RoleChatProps & { readonly inHeader?: boolean };

/** Writes a message from this chat's role to a teammate and sends it in one step. */
export function RoleMessageButton(props: RoleMessageButtonProps) {
  const features = useFeatures(props.threadRef.environmentId);
  return features.roles ? (
    <MessageDialog key={`${props.projectId}:${threadKeyOf(props.threadRef)}`} {...props} />
  ) : null;
}

function MessageDialog({ threadRef, projectId, inHeader }: RoleMessageButtonProps) {
  const gt = useGT();
  const roles = useRoles({
    environmentId: threadRef.environmentId,
    projectId,
    threadId: threadRef.threadId,
  });
  const [open, setOpen] = useState(false);
  // An answer can arrive after the form closed or the chat changed.
  const openRef = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [draft, setDraft] = useState<HandoffDraft>(EMPTY_HANDOFF_DRAFT);
  const formRef = useRef<HTMLDivElement>(null);
  const [created, setCreated] = useState<string | null>(null);
  const editor = useRoleEditor({
    environmentId: threadRef.environmentId,
    projectId,
    roles,
    onCreated: (teammate) => {
      setCreated(teammate.id);
      setDraft((current) => ({ ...current, targetRoleId: teammate.id }));
    },
    // The new role replaces the button that opened the editor with the form.
    finalFocus: () => {
      const form = formRef.current;
      return form?.querySelector("textarea") ?? form?.querySelector("button") ?? null;
    },
  });
  const { role, team } = roles;
  if (!role || role.archived || !team) return null;
  const label = gt`Hand off`;
  const show = (next: boolean) => {
    openRef.current = next;
    setOpen(next);
  };
  const send = async (input: ProposeRoleHandoffInput, written: HandoffDraft, again = false) => {
    let reason = gt`The message was not sent. Try again.`;
    setFailure(null);
    const sent = await roles.sendMessage(input, {
      ...(written.draftId && { draftId: written.draftId }),
      onError: (message) => {
        reason = message;
      },
    });
    if (!sent) {
      setFailure(reason);
      if (openRef.current && formRef.current) return;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Message to @${{ role: roleName(team, input.targetRoleId) }} was not sent`,
          description: reason,
          actionProps: {
            children: gt`Try again`,
            onClick: () => void send(input, written, true),
          },
        }),
      );
      return;
    }
    // A retry from the notification must not clear or close what was written since.
    setDraft((current) => (current === written ? EMPTY_HANDOFF_DRAFT : current));
    if (!again) show(false);
    const { targetRoleId, targetThreadId } = sent;
    const toastId = toastManager.add({
      type: "success",
      title: gt`Sent to @${{ role: roleName(team, targetRoleId) }}`,
      ...(targetThreadId && {
        actionProps: {
          children: gt`Open chat`,
          onClick: () => {
            toastManager.close(toastId);
            void roles.visit(targetRoleId, targetThreadId);
          },
        },
      }),
    });
  };
  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            size={inHeader ? "sm" : "sm-pill"}
            variant={inHeader ? "ghost" : "outline"}
            aria-label={label}
            aria-haspopup="dialog"
            disabled={!roles.canOperate}
            onClick={() => {
              setCreated(null);
              // Whoever the form opens with counts as chosen, so nobody can take their place unseen.
              setDraft((current) => {
                const target = handoffRecipient(current, team.roles, role.id).target;
                return current.targetRoleId === null && target
                  ? { ...current, targetRoleId: target.id }
                  : current;
              });
              show(true);
            }}
          />
        }
        label={gt`Message a teammate`}
      >
        <SendIcon aria-hidden />
        <span data-role-handoff-label="" className="text-xs">
          {label}
        </span>
      </SharedTooltipTrigger>
      <Dialog open={open} onOpenChange={show}>
        {/* React sends portal events to the chat header, whose own menu would open. */}
        <DialogPopup onContextMenu={(event) => event.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>{gt`Message a teammate`}</DialogTitle>
            <DialogDescription>
              {gt`It goes straight to their chat, from @${{ role: role.name }}.`}
            </DialogDescription>
          </DialogHeader>
          <div ref={formRef} className="contents">
            <MessageForm
              draft={draft}
              onDraft={setDraft}
              onClose={() => show(false)}
              onSend={send}
              failure={failure}
              onNewRole={() => editor.edit(null)}
              created={created}
              roles={roles}
              team={team}
              sourceRoleId={role.id}
              threadRef={threadRef}
              projectId={projectId}
            />
          </div>
          {editor.dialog}
        </DialogPopup>
      </Dialog>
    </>
  );
}

/** The agent's newest finished reply in the chat, or null. */
function latestReply(threadRef: ScopedThreadRef) {
  const thread = appAtomRegistry.get(environmentThreadDetails.threadAtom(threadRef));
  const reply = thread?.projection.turnItems.findLast(
    (item) => item.type === "assistant_message" && !item.streaming && item.text.trim() !== "",
  );
  return reply?.type === "assistant_message" ? reply.text : null;
}

function MessageForm({
  draft,
  onDraft,
  onClose,
  onSend,
  failure,
  onNewRole,
  created,
  roles,
  team,
  sourceRoleId,
  threadRef,
  projectId,
}: RoleChatProps & {
  readonly draft: HandoffDraft;
  readonly onDraft: (draft: HandoffDraft) => void;
  readonly onClose: () => void;
  readonly onSend: (input: ProposeRoleHandoffInput, written: HandoffDraft) => Promise<void>;
  /** Why the last send failed, even if the form was closed since. */
  readonly failure: string | null;
  readonly onNewRole: () => void;
  /** The role just made from this form. The team can list it a moment later. */
  readonly created: string | null;
  readonly roles: Roles;
  readonly team: RoleTeam;
  readonly sourceRoleId: string;
}) {
  const gt = useGT();
  const id = useId();
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const inFlight = useRef(false);
  const [checked, setChecked] = useState(false);
  const [nothingToDraft, setNothingToDraft] = useState(false);
  const { targets, target, missing } = handoffRecipient(draft, team.roles, sourceRoleId, created);
  const values = { ...draft, targetRoleId: target?.id ?? null };
  const problems = checked ? handoffDraftProblems(values) : null;
  const readOnly = roles.busy || !roles.canOperate;
  const notes = useNoteReferences({ threadRef, projectId }, draft.noteIds);
  const change = (patch: Partial<HandoffDraft>) =>
    onDraft({ ...draft, targetRoleId: draft.targetRoleId ?? values.targetRoleId, ...patch });

  async function submit(form: HTMLFormElement) {
    if (inFlight.current || readOnly) return;
    const input = handoffProposal(values, { projectId, threadId: threadRef.threadId });
    if (!input) {
      flushSync(() => setChecked(true));
      form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    inFlight.current = true;
    const written = { ...draft, draftId: draft.draftId ?? randomUUID() };
    onDraft(written);
    await onSend(input, written).finally(() => {
      inFlight.current = false;
    });
  }

  function remove(reference: RemovedReference) {
    if (reference === "work") change({ commitSha: "", receiptId: "" });
    else if (reference === "design") {
      const { designSnapshotId: _, ...rest } = draft;
      onDraft(rest);
    } else {
      const kept = notes.filter((note) => note.id !== reference.noteId);
      change({
        noteIds: kept.map((note) => note.id),
        summary: changeReferences(draft.summary, notes, kept),
      });
    }
    messageRef.current?.focus();
  }

  function draftFromChat() {
    const reply = latestReply(threadRef);
    setNothingToDraft(reply === null);
    if (reply === null) return;
    flushSync(() => change({ summary: draftFromReply(draft.summary, reply) }));
    messageRef.current?.focus();
  }

  // A draft that lost its recipient stays open, so nothing written in it goes missing.
  if (targets.length === 0 && !missing) {
    return (
      <>
        <DialogPanel>
          <p className="text-sm text-muted-foreground">
            {roles.canManage
              ? gt`This project has no other active role yet. Add one to hand work off.`
              : gt`This project has no other active role yet. Someone who can change this project needs to add one.`}
          </p>
        </DialogPanel>
        <DialogFooter>
          {roles.canManage ? (
            <Button onClick={onNewRole}>
              <PlusIcon aria-hidden />
              {gt`New role`}
            </Button>
          ) : (
            <Button variant="outline" onClick={onClose}>
              {gt({ context: "button, closes the dialog" })`Close`}
            </Button>
          )}
        </DialogFooter>
      </>
    );
  }

  return (
    <form
      noValidate
      aria-busy={roles.busy}
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <DialogPanel>
        <div className="grid grid-cols-1 gap-1.5">
          <Label htmlFor={`${id}-target`}>{gt`Send to`}</Label>
          <RoleRecipientSelect
            id={`${id}-target`}
            targets={targets}
            target={target}
            disabled={readOnly}
            error={missing || problems?.target ? `${id}-target-error` : undefined}
            onChange={(targetRoleId) => change({ targetRoleId })}
          />
          {missing ? (
            <>
              <div role="alert">
                <FieldError id={`${id}-target-error`}>
                  {targets.length > 0
                    ? gt`@${{ role: roleName(team, draft.targetRoleId ?? "") }} is no longer on this project's active team. Choose who gets this instead.`
                    : gt`@${{ role: roleName(team, draft.targetRoleId ?? "") }} is no longer on this project's active team, and no other role is active.`}
                </FieldError>
              </div>
              {targets.length === 0 && roles.canManage && (
                <div className="mt-1">
                  <Button size="sm" variant="outline" onClick={onNewRole}>
                    <PlusIcon aria-hidden />
                    {gt`New role`}
                  </Button>
                </div>
              )}
            </>
          ) : (
            problems?.target && (
              <FieldError id={`${id}-target-error`}>{gt`Choose a role.`}</FieldError>
            )
          )}
        </div>
        <div className="grid grid-cols-1 gap-1.5">
          <Label htmlFor={`${id}-message`}>{gt`Message`}</Label>
          <InputGroup>
            <MessageField
              id={`${id}-message`}
              fieldRef={messageRef}
              autoFocus={created !== null}
              threadRef={threadRef}
              projectId={projectId}
              draft={draft}
              notes={notes}
              readOnly={readOnly}
              error={problems?.summary ? `${id}-message-error` : undefined}
              onChange={change}
            />
            <InputGroupAddon align="block-end">
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={readOnly}
                onClick={draftFromChat}
              >
                <FilePenLineIcon aria-hidden />
                {gt`Draft from chat`}
              </Button>
              <RoleReferencePicker
                threadRef={threadRef}
                projectId={projectId}
                selected={draft.noteIds}
                disabled={readOnly}
                onNote={(note) =>
                  change({
                    noteIds: [...draft.noteIds, note.id],
                    summary: changeReferences(draft.summary, notes, [...notes, note]),
                  })
                }
                onTask={({ receiptId, receiptLeadId }) =>
                  change({ receiptId, receiptLeadId, commitSha: "" })
                }
                onCommit={(commitSha) => change({ commitSha, receiptId: "" })}
              />
            </InputGroupAddon>
          </InputGroup>
          {problems?.summary && (
            <FieldError id={`${id}-message-error`}>{gt`Write a short message.`}</FieldError>
          )}
          {nothingToDraft && (
            <p role="status" className="text-xs text-muted-foreground">
              {gt`This chat has no finished reply to draft from yet.`}
            </p>
          )}
        </div>
        <RoleReferences
          references={{ ...draft, notes }}
          threadRef={null}
          onRemove={readOnly ? undefined : remove}
        />
        {failure !== null && (
          <p role="alert" className="text-sm text-destructive-foreground">
            {failure}
          </p>
        )}
        <PastMessages
          team={team}
          roles={roles}
          threadRef={threadRef}
          onOpen={onClose}
          onReuse={(handoff) => {
            onDraft({
              targetRoleId: handoff.targetRoleId,
              summary: handoff.summary,
              // The host reads a task's commit from the task itself.
              commitSha: handoff.receiptId ? "" : (handoff.commitSha ?? ""),
              receiptId: handoff.receiptId ?? "",
              receiptLeadId: handoff.receiptLeadId,
              noteIds: handoff.noteIds ?? [],
              ...(handoff.designSnapshotId && { designSnapshotId: handoff.designSnapshotId }),
            });
            const field = messageRef.current;
            const available = targets.some((role) => role.id === handoff.targetRoleId);
            if (available) field?.focus();
            else field?.ownerDocument.getElementById(`${id}-target`)?.focus();
          }}
        />
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {gt`Cancel`}
        </Button>
        <Button type="submit" disabled={readOnly || targets.length === 0}>
          <SendIcon aria-hidden />
          {gt({ context: "button, sends a message" })`Send`}
        </Button>
      </DialogFooter>
    </form>
  );
}

function FieldError({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  return (
    <p id={id} className="text-xs text-destructive-foreground">
      {children}
    </p>
  );
}

/** The message text. Typing `[[` lists specs, designs and notes to link. */
function MessageField({
  id,
  fieldRef,
  autoFocus,
  threadRef,
  projectId,
  draft,
  notes,
  readOnly,
  error,
  onChange,
}: RoleChatProps & {
  readonly id: string;
  readonly fieldRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly autoFocus: boolean;
  readonly draft: HandoffDraft;
  /** The notes already linked, with their titles. */
  readonly notes: ReturnType<typeof useNoteReferences>;
  readonly readOnly: boolean;
  readonly error: string | undefined;
  readonly onChange: (patch: Partial<HandoffDraft>) => void;
}) {
  const gt = useGT();
  const [reference, setReference] = useState<ReturnType<typeof openReference>>(null);
  const [active, setActive] = useState(0);
  const options = useReferenceOptions(
    { threadRef, projectId },
    draft.noteIds,
    reference?.query ?? null,
  ).slice(0, 6);
  const listed = reference !== null && !readOnly && options.length > 0;
  const current = Math.min(active, options.length - 1);
  const optionId = (index: number) => `${id}-option-${index}`;

  function pick(note: KnowledgeNote) {
    if (!reference) return;
    const next = linkReference(draft.summary, reference, note, notes);
    flushSync(() => {
      setReference(null);
      onChange({
        summary: next.text,
        ...(draft.noteIds.length < HANDOFF_NOTE_LIMIT && {
          noteIds: [...draft.noteIds, note.id],
        }),
      });
    });
    fieldRef.current?.focus();
    fieldRef.current?.setSelectionRange(next.caret, next.caret);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!listed || event.nativeEvent.isComposing) return;
    const note = options[current];
    if (event.key === "ArrowDown") setActive((current + 1) % options.length);
    else if (event.key === "ArrowUp") setActive((current + options.length - 1) % options.length);
    else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && note) pick(note);
    else if (event.key === "Escape") setReference(null);
    else return;
    event.preventDefault();
    // Escape closes the list here, not the dialog.
    event.stopPropagation();
  }

  return (
    <>
      <Textarea
        ref={fieldRef}
        id={id}
        unstyled
        rows={5}
        required
        autoFocus={autoFocus}
        maxLength={HANDOFF_SUMMARY_LIMIT}
        readOnly={readOnly}
        placeholder={gt`What should they do? Type [[ to link a spec, design or note.`}
        value={draft.summary}
        aria-invalid={error ? true : undefined}
        aria-describedby={error}
        aria-autocomplete="list"
        aria-controls={listed ? `${id}-options` : undefined}
        aria-activedescendant={listed ? optionId(current) : undefined}
        onKeyDown={onKeyDown}
        onBlur={() => setReference(null)}
        onChange={({ target }) => {
          setActive(0);
          setReference(openReference(target.value, target.selectionStart));
          onChange({ summary: target.value });
        }}
        onSelect={({ currentTarget: field }) => {
          // Moving the caret out of an open reference closes its list.
          const caret = field.selectionStart;
          if (reference && (caret !== field.selectionEnd || caret !== reference.end)) {
            setReference(null);
          }
        }}
      />
      {listed && (
        <div
          id={`${id}-options`}
          role="listbox"
          aria-label={gt`Knowledge`}
          className="max-h-48 w-full overflow-y-auto border-t p-1"
        >
          {options.map((note, index) => (
            <div
              key={note.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === current}
              className={cn(
                "cursor-pointer truncate rounded-md px-2 py-1.5 text-xs hover:bg-accent pointer-coarse:py-3",
                index === current && "bg-accent",
              )}
              dir="auto"
              // Keeps the caret in the message.
              onPointerDown={(event) => event.preventDefault()}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(note)}
            >
              {note.title}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function PastMessages({
  team,
  roles,
  threadRef,
  onOpen,
  onReuse,
}: {
  readonly team: RoleTeam;
  readonly roles: Roles;
  readonly threadRef: ScopedThreadRef;
  readonly onOpen: () => void;
  readonly onReuse: (handoff: RoleHandoff) => void;
}) {
  const gt = useGT();
  const past = pastHandoffs(team.handoffs, threadRef.threadId);
  if (past.length === 0) return null;
  return (
    <details>
      <summary className="w-fit cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        {gt`Reuse an earlier message`}
      </summary>
      <ul role="list" className="mt-2 grid grid-cols-1 gap-2 pointer-coarse:gap-4">
        {past.map((handoff) => {
          const name = roleName(team, handoff.targetRoleId);
          return (
            <li
              key={handoff.id}
              className="flex min-w-0 flex-wrap items-center gap-2 text-xs pointer-coarse:gap-y-4"
            >
              <span className="min-w-32 flex-1">
                <span className="block font-medium wrap-anywhere" dir="auto">
                  @{name} ·{" "}
                  {handoff.status === "sent"
                    ? handoff.autoApproved
                      ? gt({
                          context: "handoff was delivered without approval",
                        })`Sent automatically`
                      : gt({ context: "handoff was delivered" })`Sent`
                    : gt({ context: "handoff was declined" })`Dismissed`}
                </span>
                <span className="block truncate text-muted-foreground" dir="auto">
                  {handoff.summary}
                </span>
              </span>
              <Button
                size="xs"
                variant="ghost-muted"
                aria-label={gt`Use the message to @${{ role: name }} again`}
                onClick={() => onReuse(handoff)}
              >
                {gt`Use again`}
              </Button>
              {handoff.status === "sent" && (
                <OpenRoleChat
                  roles={roles}
                  team={team}
                  roleId={handoff.targetRoleId}
                  threadRef={threadRef}
                  onOpen={onOpen}
                >
                  {gt`Open @${{ role: name }}`}
                </OpenRoleChat>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
