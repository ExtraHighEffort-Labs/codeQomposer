import type { ProjectId, RoleHandoff, RoleTeam, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowRightIcon,
  ArrowRightLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  FileTextIcon,
  GitCommitHorizontalIcon,
  ReceiptTextIcon,
  XIcon,
} from "lucide-react";
import { createContext, type ReactNode, use, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { create } from "zustand";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { useFeatures } from "~/state/features";
import { openKnowledge } from "../knowledge/openKnowledge";
import { useKnowledgePanel } from "../knowledge/useKnowledgePanel";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { openRole } from "./openRole";
import {
  EMPTY_HANDOFF_DRAFT,
  HANDOFF_NOTE_LIMIT,
  HANDOFF_SUMMARY_LIMIT,
  type HandoffDraft,
  handoffDraftProblems,
  handoffNoteLabel,
  handoffProposal,
  isIncomingHandoff,
  pastHandoffs,
  visibleHandoffs,
} from "@t3tools/client-runtime/state/role-handoffs";
import { useRoles } from "./useRoles";
import "./role-handoffs.css";

interface RoleHandoffsProps {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
}

type Roles = ReturnType<typeof useRoles>;

// Switching chats unmounts the card, so an edited summary is kept outside it.
const useSummaryEdits = create<ReadonlyMap<string, string>>(() => new Map());

function setSummaryEdit(key: string, summary: string | null) {
  useSummaryEdits.setState((current) => {
    const next = new Map(current);
    if (summary === null) next.delete(key);
    else next.set(key, summary);
    return next;
  }, true);
}

function threadKeyOf({ environmentId, threadId }: ScopedThreadRef) {
  return `${environmentId}:${threadId}`;
}

function cardId(threadRef: ScopedThreadRef, id: string) {
  return `role-handoff-${threadKeyOf(threadRef)}-${id}`;
}

const DraftFocus = createContext<((id: string) => void) | null>(null);

export function RoleHandoffFocus({
  children,
  covered,
  onRevealChat,
}: {
  readonly children: ReactNode;
  readonly covered: boolean;
  readonly onRevealChat: () => void;
}) {
  const view = useOwnerWindow();
  const pending = useRef<string | null>(null);
  function focus(id: string) {
    if (!covered) {
      view.document.getElementById(id)?.focus();
      return;
    }
    pending.current = id;
    onRevealChat();
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Wait for the workspace sheet to release focus and the chat to stop being inert.
  useEffect(() => {
    const id = pending.current;
    if (covered || !id) return;
    pending.current = null;
    queueMicrotask(() => view.document.getElementById(id)?.focus());
  }, [covered, view]);
  return <DraftFocus value={focus}>{children}</DraftFocus>;
}

function roleName(team: RoleTeam, roleId: string) {
  return team.roles.find((role) => role.id === roleId)?.name ?? roleId;
}

/** Handoffs that wait for the person's answer, and new ones that arrived in this chat. */
export function RoleHandoffs(props: RoleHandoffsProps) {
  const features = useFeatures(props.threadRef.environmentId);
  return features.roles ? (
    <ThreadHandoffs key={`${props.projectId}:${threadKeyOf(props.threadRef)}`} {...props} />
  ) : null;
}

function ThreadHandoffs({ threadRef, projectId }: RoleHandoffsProps) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const roles = useRoles({ environmentId, projectId, threadId });
  const [kept, setKept] = useState<ReadonlyMap<string, RoleHandoff>>(() => new Map());
  const seen = useRef(new Set<string>());
  const { team } = roles;
  if (!team || !roles.role) return null;
  const handoffs = visibleHandoffs(team.handoffs, threadId, kept);
  if (handoffs.length === 0) return null;
  const keep = (handoff: RoleHandoff) =>
    setKept((current) => new Map(current).set(handoff.id, handoff));
  const hide = (id: string) =>
    setKept((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  const markSeen = (handoff: RoleHandoff) => {
    const { id } = handoff;
    if (seen.current.has(id)) return;
    seen.current.add(id);
    keep({ ...handoff, read: true });
    void roles.markRead([id]).then((marked) => {
      if (!marked) seen.current.delete(id);
    });
  };

  return (
    <section
      aria-label={gt`Role handoffs`}
      className="flex max-h-[40dvh] min-w-0 flex-col gap-2 overflow-y-auto"
    >
      {handoffs.map((handoff) => (
        <HandoffCard
          key={handoff.id}
          handoff={handoff}
          team={team}
          roles={roles}
          threadRef={threadRef}
          onSeen={markSeen}
          onSent={keep}
          onHide={hide}
        />
      ))}
    </section>
  );
}

function HandoffCard({
  handoff: stored,
  team,
  roles,
  threadRef,
  onSeen,
  onSent,
  onHide,
}: {
  readonly handoff: RoleHandoff;
  readonly team: RoleTeam;
  readonly roles: Roles;
  readonly threadRef: ScopedThreadRef;
  readonly onSeen: (handoff: RoleHandoff) => void;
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
  const editKey = `${threadRef.environmentId}:${handoff.id}`;
  const edit = useSummaryEdits((edits) => edits.get(editKey));
  if (handoff.status === "dismissed") return null;

  const pending = handoff.status === "pending";
  const incoming = isIncomingHandoff(handoff, threadRef.threadId);
  const target = team.roles.find((role) => role.id === handoff.targetRoleId);
  const targetName = roleName(team, handoff.targetRoleId);
  const sourceName = roleName(team, handoff.sourceRoleId);
  const unavailable = pending && (!target || target.archived);
  const summary = edit ?? handoff.summary;
  const disabled = roles.busy || !roles.canOperate;

  async function decide(decision: "approve" | "dismiss") {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setFailed(false);
    const card = cardRef.current;
    const ownerDocument = card?.ownerDocument;
    const hadFocus = card?.contains(ownerDocument?.activeElement ?? null) ?? false;
    const edited = summary.trim();
    const result = await roles
      .decide({
        projectId: handoff.projectId,
        threadId: handoff.threadId,
        handoffId: handoff.id,
        decision,
        ...(decision === "approve" && { expectedSummary: handoff.summary, summary: edited }),
      })
      .finally(() => {
        inFlight.current = false;
      });
    if (!result) {
      setFailed(true);
      return;
    }
    setSummaryEdit(editKey, null);
    if (result.status === "sent") onSent(result);
    flushSync(() => setDecided(result));
    // The pressed button is gone, so focus stays with the card unless the person moved on.
    if (hadFocus && ownerDocument?.activeElement === ownerDocument?.body) card?.focus();
  }

  return (
    <article
      ref={cardRef}
      id={cardId(threadRef, handoff.id)}
      tabIndex={-1}
      data-role-handoff={incoming ? "incoming" : handoff.status}
      aria-labelledby={`${id}-title`}
      aria-busy={roles.busy}
      className={`relative flex min-w-0 shrink-0 flex-col gap-2 rounded-lg border p-3 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${
        incoming ? "border-success/35 bg-success/5" : "border-primary/30 bg-primary/5"
      }`}
    >
      {incoming && !handoff.read && roles.canMarkRead && (
        <SeenMarker onSeen={() => onSeen(handoff)} />
      )}
      <div className="flex min-w-0 items-center gap-2">
        <ArrowRightLeftIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h3 id={`${id}-title`} className="min-w-0 flex-1 font-medium wrap-anywhere">
          {incoming
            ? gt`Handoff from @${{ role: sourceName }}`
            : pending
              ? gt`Hand off to @${{ role: targetName }}?`
              : gt`Handoff to @${{ role: targetName }}`}
        </h3>
        {incoming && !handoff.read && (
          <Badge variant="success" size="sm">
            {gt({ context: "badge on a handoff that just arrived" })`New`}
          </Badge>
        )}
        {pending && handoff.origin === "agent" && (
          <Badge variant="chip" size="sm">
            {gt`Suggested by agent`}
          </Badge>
        )}
        {!pending && (!incoming || handoff.read) && (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Hide handoff`}
            onClick={() => onHide(handoff.id)}
          >
            <XIcon aria-hidden />
          </Button>
        )}
      </div>

      {pending && edit !== undefined ? (
        <Textarea
          id={`${id}-summary`}
          aria-label={gt`Handoff summary`}
          rows={3}
          maxLength={HANDOFF_SUMMARY_LIMIT}
          readOnly={disabled}
          value={edit}
          onChange={(event) => setSummaryEdit(editKey, event.target.value)}
        />
      ) : (
        <div
          tabIndex={0}
          role="group"
          aria-label={gt`Handoff summary`}
          dir="auto"
          className="max-h-32 overflow-y-auto rounded-sm whitespace-pre-wrap text-muted-foreground wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {handoff.summary}
        </div>
      )}

      <HandoffLinks handoff={handoff} threadRef={threadRef} />

      {unavailable && (
        <p className="text-xs text-warning-foreground">
          {gt`@${{ role: targetName }} is not on this project's active team. Restore the role to send this.`}
        </p>
      )}
      {pending && !roles.canOperate && (
        <p className="text-xs text-muted-foreground">
          {gt`Only someone who can run agents here can answer this handoff.`}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-xs text-destructive-foreground">
          {roles.error ?? gt`The handoff was not updated. Try again.`}
        </p>
      )}

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p role="status" className="contents">
          {!pending && !incoming && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-success-foreground">
              <CheckIcon aria-hidden className="size-3.5" />
              {gt({ context: "handoff was delivered" })`Sent`}
            </span>
          )}
        </p>
        {pending ? (
          <>
            <Button
              size="sm"
              disabled={disabled || unavailable || summary.trim() === ""}
              onClick={() => void decide("approve")}
            >
              {gt`Approve & send`}
              <ArrowRightIcon aria-hidden />
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                flushSync(() =>
                  setSummaryEdit(editKey, edit === undefined ? handoff.summary : null),
                );
                if (edit === undefined) cardRef.current?.querySelector("textarea")?.focus();
              }}
            >
              {edit === undefined ? gt`Edit summary` : gt`Discard edits`}
            </Button>
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={disabled}
              onClick={() => void decide("dismiss")}
            >
              {gt({ context: "decline a proposed handoff" })`Dismiss`}
            </Button>
          </>
        ) : (
          <OpenRoleChat
            roles={roles}
            threadId={incoming ? handoff.threadId : handoff.targetThreadId}
          >
            {gt`Open @${{ role: incoming ? sourceName : targetName }}`}
          </OpenRoleChat>
        )}
      </div>
    </article>
  );
}

function OpenRoleChat({
  roles,
  threadId,
  onOpen,
  children,
}: {
  readonly roles: Roles;
  readonly threadId: RoleHandoff["targetThreadId"];
  readonly onOpen?: () => void;
  readonly children: ReactNode;
}) {
  if (threadId === null) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={!roles.team?.bindings.some((binding) => binding.threadId === threadId)}
      onClick={() => {
        onOpen?.();
        void roles.jump(threadId);
      }}
    >
      {children}
      <ArrowUpRightIcon aria-hidden />
    </Button>
  );
}

/** Calls `onSeen` once, when `node` is on screen in a visible window. */
function watchUntilSeen(node: HTMLElement, onSeen: () => void) {
  const { ownerDocument } = node;
  let onScreen = false;
  const observer = new IntersectionObserver(
    (entries) => {
      onScreen = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.9;
      check();
    },
    { threshold: 0.9 },
  );
  function stop() {
    observer.disconnect();
    ownerDocument.removeEventListener("visibilitychange", check);
  }
  function check() {
    if (!onScreen || ownerDocument.visibilityState !== "visible") return;
    stop();
    onSeen();
  }
  observer.observe(node);
  ownerDocument.addEventListener("visibilitychange", check);
  return stop;
}

function SeenMarker({ onSeen }: { readonly onSeen: () => void }) {
  return (
    <span
      ref={(node) => (node ? watchUntilSeen(node, onSeen) : undefined)}
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 h-10"
    />
  );
}

function HandoffLinks({
  handoff,
  threadRef,
}: {
  readonly handoff: RoleHandoff;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const features = useFeatures(threadRef.environmentId);
  const { commitSha, receiptId, noteIds = [] } = handoff;
  if (!commitSha && !receiptId && noteIds.length === 0) return null;
  return (
    <ul role="list" aria-label={gt`Linked evidence`} className="flex min-w-0 flex-wrap gap-1.5">
      {commitSha && (
        <li className="min-w-0">
          <Badge variant="chip" size="chip" title={commitSha}>
            <GitCommitHorizontalIcon aria-hidden />
            <span className="sr-only">{gt`Commit`}</span>
            <code dir="ltr">{commitSha.slice(0, 10)}</code>
          </Badge>
        </li>
      )}
      {receiptId && (
        <li className="min-w-0">
          <Badge variant="chip" size="chip" title={receiptId}>
            <ReceiptTextIcon aria-hidden />
            <span className="sr-only">{gt`Verified Swarm task`}</span>
            <code dir="ltr" className="min-w-0 max-w-48 truncate">
              {receiptId}
            </code>
          </Badge>
        </li>
      )}
      {noteIds.map((noteId) => (
        <li key={noteId} className="min-w-0">
          <Badge
            variant="chip"
            size="chip"
            title={noteId}
            {...(features.knowledge && {
              render: (
                <button
                  type="button"
                  aria-label={gt`Open note ${{ note: handoffNoteLabel(noteId) }}`}
                  onClick={() => openKnowledge(threadRef, noteId)}
                />
              ),
            })}
          >
            <FileTextIcon aria-hidden />
            <span dir="auto" className="min-w-0 max-w-48 truncate">
              {handoffNoteLabel(noteId)}
            </span>
          </Badge>
        </li>
      ))}
    </ul>
  );
}

/** Drafts a handoff from this chat's role. The draft waits in the chat until it is approved. */
type HandoffButtonProps = RoleHandoffsProps & { readonly inHeader?: boolean };

export function RoleHandoffButton(props: HandoffButtonProps) {
  const features = useFeatures(props.threadRef.environmentId);
  return features.roles ? (
    <HandoffDialog key={`${props.projectId}:${threadKeyOf(props.threadRef)}`} {...props} />
  ) : null;
}

function HandoffDialog({ threadRef, projectId, inHeader }: HandoffButtonProps) {
  const gt = useGT();
  const focus = use(DraftFocus);
  const roles = useRoles({
    environmentId: threadRef.environmentId,
    projectId,
    threadId: threadRef.threadId,
  });
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [draft, setDraft] = useState<HandoffDraft>(EMPTY_HANDOFF_DRAFT);
  const { role, team } = roles;
  if (!role || role.archived || !team) return null;
  const label = gt`Hand off`;
  // The RPC may finish before the subscription has mounted the new card.
  const ready = added !== null && team.handoffs.some((handoff) => handoff.id === added);
  if (open && ready) setOpen(false);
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
              setAdded(null);
              setOpen(true);
            }}
          />
        }
        label={gt`Hand off to another role`}
      >
        <ArrowRightLeftIcon aria-hidden />
        <span data-role-handoff-label="" className="text-xs">
          {label}
        </span>
      </SharedTooltipTrigger>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* React sends portal events to the chat header, whose own menu would open. */}
        <DialogPopup
          onContextMenu={(event) => event.stopPropagation()}
          {...(ready &&
            focus && {
              finalFocus: () => {
                // Base UI otherwise picks the first tabbable child and prevents scrolling.
                queueMicrotask(() => focus(cardId(threadRef, added)));
                return false;
              },
            })}
        >
          <DialogHeader>
            <DialogTitle>{gt`Hand off from @${{ role: role.name }}`}</DialogTitle>
            <DialogDescription>
              {gt`This adds a draft to the chat. Nothing is sent until you approve it there.`}
            </DialogDescription>
          </DialogHeader>
          <HandoffForm
            draft={draft}
            onDraft={setDraft}
            onAdded={setAdded}
            adding={added !== null}
            onClose={() => setOpen(false)}
            roles={roles}
            team={team}
            sourceRoleId={role.id}
            threadRef={threadRef}
            projectId={projectId}
          />
        </DialogPopup>
      </Dialog>
    </>
  );
}

function HandoffForm({
  draft,
  onDraft,
  onAdded,
  adding,
  onClose,
  roles,
  team,
  sourceRoleId,
  threadRef,
  projectId,
}: RoleHandoffsProps & {
  readonly draft: HandoffDraft;
  readonly onDraft: (draft: HandoffDraft) => void;
  readonly onAdded: (id: string) => void;
  readonly adding: boolean;
  readonly onClose: () => void;
  readonly roles: Roles;
  readonly team: RoleTeam;
  readonly sourceRoleId: string;
}) {
  const gt = useGT();
  const id = useId();
  const features = useFeatures(threadRef.environmentId);
  const inFlight = useRef(false);
  const [checked, setChecked] = useState(false);
  const [failed, setFailed] = useState(false);
  const targets = team.roles.filter((role) => role.id !== sourceRoleId && !role.archived);
  const picked = targets.find((role) => role.id === draft.targetRoleId);
  const target = picked ?? (targets.length === 1 ? targets[0] : undefined);
  const values = { ...draft, targetRoleId: target?.id ?? null };
  const problems = checked ? handoffDraftProblems(values) : null;
  const readOnly = adding || roles.busy || !roles.canOperate;
  const change = (patch: Partial<HandoffDraft>) => onDraft({ ...draft, ...patch });

  async function submit(form: HTMLFormElement) {
    if (inFlight.current || readOnly) return;
    const input = handoffProposal(values, { projectId, threadId: threadRef.threadId });
    if (!input) {
      flushSync(() => setChecked(true));
      const invalid = form.querySelector<HTMLElement>('[aria-invalid="true"]');
      const links = invalid?.closest("details");
      if (links) links.open = true;
      invalid?.focus();
      return;
    }
    inFlight.current = true;
    setFailed(false);
    const proposed = await roles.propose(input).finally(() => {
      inFlight.current = false;
    });
    if (!proposed) {
      setFailed(true);
      return;
    }
    onDraft(EMPTY_HANDOFF_DRAFT);
    onAdded(proposed.id);
  }

  if (targets.length === 0) {
    return (
      <>
        <DialogPanel>
          <p className="text-sm text-muted-foreground">
            {gt`This project has no other active role yet. Add one to hand work off.`}
          </p>
        </DialogPanel>
        <DialogFooter>
          <Button
            onClick={() => {
              onClose();
              openRole(threadRef);
            }}
          >
            {gt`Open role panel`}
          </Button>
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
          <Select
            value={target?.id ?? null}
            disabled={readOnly}
            onValueChange={(value) => {
              if (value) change({ targetRoleId: value });
            }}
          >
            <SelectTrigger
              id={`${id}-target`}
              aria-invalid={problems?.target || undefined}
              aria-describedby={problems?.target ? `${id}-target-error` : undefined}
            >
              <SelectValue>{target ? `@${target.name}` : gt`Choose a role`}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {targets.map((role) => (
                <SelectItem key={role.id} value={role.id}>
                  @{role.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {problems?.target && (
            <FieldError id={`${id}-target-error`}>{gt`Choose a role.`}</FieldError>
          )}
        </div>
        <div className="grid grid-cols-1 gap-1.5">
          <Label htmlFor={`${id}-summary`}>{gt`Summary`}</Label>
          <Textarea
            id={`${id}-summary`}
            rows={4}
            required
            maxLength={HANDOFF_SUMMARY_LIMIT}
            readOnly={readOnly}
            placeholder={gt`What is done, what is next, and anything to watch for`}
            value={draft.summary}
            aria-invalid={problems?.summary || undefined}
            aria-describedby={problems?.summary ? `${id}-summary-error` : undefined}
            onChange={(event) => change({ summary: event.target.value })}
          />
          {problems?.summary && (
            <FieldError id={`${id}-summary-error`}>{gt`Write a short summary.`}</FieldError>
          )}
        </div>
        <details className="group">
          <summary className="w-fit cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {gt`Link evidence (optional)`}
          </summary>
          <div className="mt-3 grid grid-cols-1 gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid grid-cols-1 content-start gap-1.5">
                <Label htmlFor={`${id}-commit`}>{gt`Commit SHA`}</Label>
                <Input
                  id={`${id}-commit`}
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={40}
                  readOnly={readOnly}
                  value={draft.commitSha}
                  aria-invalid={problems?.commit || undefined}
                  aria-describedby={problems?.commit ? `${id}-commit-error` : undefined}
                  onChange={(event) => change({ commitSha: event.target.value })}
                />
                {problems?.commit && (
                  <FieldError id={`${id}-commit-error`}>
                    {gt`Enter 7 to 40 letters a–f and digits.`}
                  </FieldError>
                )}
              </div>
              <div className="grid grid-cols-1 content-start gap-1.5">
                <Label htmlFor={`${id}-receipt`}>{gt`Verified Swarm task`}</Label>
                <Input
                  id={`${id}-receipt`}
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={256}
                  readOnly={readOnly}
                  placeholder="T-1"
                  value={draft.receiptId}
                  aria-describedby={`${id}-receipt-hint`}
                  onChange={(event) => change({ receiptId: event.target.value })}
                />
                <p id={`${id}-receipt-hint`} className="text-xs text-muted-foreground">
                  {gt`The ID of a verified task from this thread, such as T-1.`}
                </p>
              </div>
            </div>
            {features.knowledge && (
              <HandoffNotes
                threadRef={threadRef}
                projectId={projectId}
                selected={draft.noteIds}
                readOnly={readOnly}
                onSelect={(noteIds) => change({ noteIds })}
              />
            )}
          </div>
        </details>
        {failed && (
          <p role="alert" className="text-sm text-destructive-foreground">
            {roles.error ?? gt`The handoff was not added. Try again.`}
          </p>
        )}
        <PastHandoffs
          team={team}
          roles={roles}
          threadRef={threadRef}
          onOpen={onClose}
          onReuse={(handoff, form) => {
            onDraft({
              targetRoleId: handoff.targetRoleId,
              summary: handoff.summary,
              commitSha: handoff.commitSha ?? "",
              receiptId: handoff.receiptId ?? "",
              noteIds: handoff.noteIds ?? [],
            });
            form?.querySelector("textarea")?.focus();
          }}
        />
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {gt`Cancel`}
        </Button>
        <Button type="submit" disabled={readOnly}>
          {gt`Add draft to chat`}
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

function HandoffNotes({
  threadRef,
  projectId,
  selected,
  readOnly,
  onSelect,
}: RoleHandoffsProps & {
  readonly selected: HandoffDraft["noteIds"];
  readonly readOnly: boolean;
  readonly onSelect: (noteIds: HandoffDraft["noteIds"]) => void;
}) {
  const gt = useGT();
  const { state } = useKnowledgePanel({ threadRef, projectId });
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const notes = state?.notes ?? [];
  const matches = notes
    .filter((note) => !selected.includes(note.id) && note.title.toLowerCase().includes(needle))
    .slice(0, 30);
  if (notes.length === 0 && selected.length === 0) return null;
  const titles = new Map(notes.map((note) => [note.id, note.title]));
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-medium">{gt`Project Knowledge notes`}</legend>
      <div className="mt-1.5 grid grid-cols-1 gap-1.5">
        <Input
          type="search"
          aria-label={gt`Find a note`}
          placeholder={gt`Find a note`}
          value={search}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="grid max-h-40 grid-cols-1 overflow-y-auto">
          {[...selected, ...matches.map((note) => note.id)].map((noteId) => {
            const checked = selected.includes(noteId);
            return (
              <label
                key={noteId}
                className="flex min-h-8 min-w-0 cursor-pointer items-center gap-2.5 text-sm pointer-coarse:min-h-10"
              >
                <Checkbox
                  checked={checked}
                  readOnly={readOnly}
                  disabled={!checked && selected.length >= HANDOFF_NOTE_LIMIT}
                  onCheckedChange={(next) =>
                    onSelect(
                      next
                        ? [...selected, noteId]
                        : selected.filter((selectedId) => selectedId !== noteId),
                    )
                  }
                />
                <span dir="auto" className="min-w-0 truncate">
                  {titles.get(noteId) ?? handoffNoteLabel(noteId)}
                </span>
              </label>
            );
          })}
        </div>
      </div>
    </fieldset>
  );
}

function PastHandoffs({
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
  readonly onReuse: (handoff: RoleHandoff, form: HTMLFormElement | null) => void;
}) {
  const gt = useGT();
  const past = pastHandoffs(team.handoffs, threadRef.threadId);
  if (past.length === 0) return null;
  return (
    <section aria-label={gt`Earlier handoffs`} className="border-t pt-3">
      <h3 className="text-sm font-medium">{gt`Earlier handoffs`}</h3>
      <ul role="list" className="mt-1.5 grid grid-cols-1 gap-2">
        {past.map((handoff) => {
          const name = roleName(team, handoff.targetRoleId);
          return (
            <li key={handoff.id} className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
              <span className="min-w-32 flex-1">
                <span className="block truncate font-medium" dir="auto">
                  @{name} ·{" "}
                  {handoff.status === "sent"
                    ? gt({ context: "handoff was delivered" })`Sent`
                    : gt({ context: "handoff was declined" })`Dismissed`}
                </span>
                <span className="block truncate text-muted-foreground" dir="auto">
                  {handoff.summary}
                </span>
              </span>
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label={gt`Use the handoff to @${{ role: name }} again`}
                onClick={({ currentTarget }) => onReuse(handoff, currentTarget.form)}
              >
                {gt`Use again`}
              </Button>
              <OpenRoleChat roles={roles} threadId={handoff.targetThreadId} onOpen={onOpen}>
                {gt`Open @${{ role: name }}`}
              </OpenRoleChat>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
