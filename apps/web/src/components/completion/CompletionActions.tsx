import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  type CompletedDesign,
  type CompletedFile,
  type CompletedPage,
  type CompletedWork,
  completionReviews,
  didFinishWork,
  isSwarmUnfinished,
  reviewRequest,
  reviewTeammates,
} from "@t3tools/client-runtime/state/completion-review";
import type {
  ProjectId,
  ProjectRole,
  RoleHandoff,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  MessageSquarePlusIcon,
  SendIcon,
} from "lucide-react";
import { type ReactNode, use, useRef, useState } from "react";

import { useProject, useThreadWorkspace } from "~/state/entities";
import { useFeatures } from "~/state/features";
import { knowledgeEnvironment } from "~/state/knowledge";
import { useEnvironmentQuery } from "~/state/query";
import { vcsEnvironment } from "~/state/vcs";
import { ApproveButton, GitApproveContext } from "../GitApprove";
import { GitApproveProvider } from "../GitApproveProvider";
import { useKnowledgePanel } from "../knowledge/useKnowledgePanel";
import type { RolesControl } from "../roles/RoleEditor";
import { RoleRecipient } from "../roles/RoleRecipientSelect";
import { useRoles } from "../roles/useRoles";
import { useTickets } from "../tickets/useTickets";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";

export interface CompletionActionsProps {
  /** The chat that did the work. */
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  /** When the work was asked for, as an ISO time. */
  readonly since: string;
  readonly files?: readonly CompletedFile[] | undefined;
  /** The design it was built from. */
  readonly design?: CompletedDesign | null | undefined;
  /** The page it left in Preview. */
  readonly version?: CompletedPage | null | undefined;
  readonly disabled?: boolean | undefined;
  /** Hides the row in a chat without a role. */
  readonly teamOnly?: boolean | undefined;
  /** Puts `text` in a composer for the person to finish. It must not send. */
  readonly onRequestChanges: ((text: string) => void) | null;
  /** Opens Changes. */
  readonly onReview?: (() => void) | null | undefined;
  readonly onOpenThread?: ((threadId: ThreadId) => void) | undefined;
  /** Shows the pull request that approving opened, where the chat's own panel is not on screen. */
  readonly onOpenPullRequest?: (() => void) | undefined;
}

/**
 * What a person can do with finished work: approve it, have a teammate check it, or ask for
 * changes. Nothing happens before a press.
 */
export function CompletionActions({
  threadRef,
  projectId,
  since,
  files = [],
  design = null,
  version = null,
  disabled = false,
  teamOnly = false,
  onRequestChanges,
  onReview = null,
  onOpenThread,
}: CompletionActionsProps) {
  const gt = useGT();
  const root = useRef<HTMLDivElement>(null);
  const { environmentId, threadId } = threadRef;
  const roles = useRoles({ environmentId, projectId, threadId });
  const { role, team } = roles;
  const { swarm } = useFeatures(environmentId);
  const { allowed, query, board } = useTickets(swarm ? { threadRef, projectId } : null);
  const work = { files, design, page: version };
  const checkingSwarm = swarm && allowed && !query.isSuccess && query.error === null;
  if (checkingSwarm || isSwarmUnfinished(board, since)) return null;
  if (!didFinishWork(role, work) || (teamOnly && !role)) return null;
  const reviewers = reviewTeammates(role, team?.roles ?? []);
  return (
    <div
      ref={root}
      role="group"
      tabIndex={-1}
      aria-label={gt`Finished work`}
      data-completion-actions=""
      className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:gap-3"
    >
      <ApproveButton showReason onReview={onReview} />
      {reviewers.length > 0 && roles.canOperate ? (
        <SendForReview
          // Another turn's work starts over, so no result of the last one is shown for it.
          key={since}
          {...{ threadRef, projectId, since, work, roles, reviewers, disabled, onOpenThread }}
          onDone={() => {
            const row = root.current;
            if (row?.contains(row.ownerDocument.activeElement)) row.focus({ preventScroll: true });
          }}
        />
      ) : null}
      {onRequestChanges ? (
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={disabled}
          onClick={() =>
            onRequestChanges(
              design && version?.version
                ? gt`Change this in Version ${{ version: version.version }}, built from D${{ number: design.number }}: `
                : version?.version
                  ? gt`Change this in Version ${{ version: version.version }}: `
                  : design
                    ? gt`Change this in the build of D${{ number: design.number }}: `
                    : gt`Change this in your last update: `,
            )
          }
        >
          <MessageSquarePlusIcon aria-hidden />
          {gt`Request changes`}
        </Button>
      ) : null}
    </div>
  );
}

function SendForReview({
  threadRef,
  projectId,
  since,
  work,
  roles: { team, busy, sendMessage, jump },
  reviewers,
  disabled,
  onOpenThread,
  onDone,
}: Pick<
  CompletionActionsProps,
  "threadRef" | "projectId" | "since" | "disabled" | "onOpenThread"
> & {
  readonly work: CompletedWork;
  readonly roles: RolesControl;
  readonly reviewers: readonly ProjectRole[];
  /** Moves focus off the button, which goes away or names the next teammate. */
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  // Two presses can land before a render.
  const inFlight = useRef(false);
  const [choice, setChoice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [delivered, setDelivered] = useState<readonly RoleHandoff[]>([]);
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const worktreePath = workspace?.worktreePath ?? null;
  const cwd = worktreePath ?? project?.workspaceRoot ?? null;
  const git = useEnvironmentQuery(
    cwd === null ? null : vcsEnvironment.status({ environmentId, input: { cwd } }),
  );
  const gitWorking = (use(GitApproveContext)?.progress ?? null) !== null;
  const notes = useDesignNotes(threadRef, projectId, work.design);

  const listed = completionReviews(team?.handoffs ?? [], threadId, since, reviewers);
  const reviews = [
    ...delivered,
    ...listed.filter(({ id }) => !delivered.some((handoff) => handoff.id === id)),
  ];
  const nameOf = (id: string) => reviewers.find((role) => role.id === id)?.name ?? id;
  // Sending saves the handoff just before it delivers it.
  const waiting = sending ? undefined : reviews.find(({ status }) => status === "pending");
  const sent = reviews.filter(({ status }) => status === "sent");
  const left = reviewers.filter(({ id }) => !sent.some((handoff) => handoff.targetRoleId === id));
  const target = left.find(({ id }) => id === choice) ?? left[0];
  const blocked =
    disabled === true ||
    sending ||
    busy ||
    gitWorking ||
    notes.loading ||
    (git.isPending && git.data === null);

  async function send(targetRoleId: string) {
    if (inFlight.current || blocked) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    let reason: string | null = null;
    const result = await sendMessage(
      reviewRequest({
        projectId,
        threadId,
        targetRoleId,
        work,
        git: git.data?.isRepo ? git.data : null,
        worktreePath,
        noteIds: notes.ids,
      }),
      {
        onError: (message) => {
          reason = message;
        },
      },
    ).catch(() => null);
    inFlight.current = false;
    setSending(false);
    if (result) {
      setDelivered((earlier) => [result, ...earlier]);
      onDone();
    } else setError(reason ?? gt`The work was not sent for review. Try again.`);
  }

  return (
    <>
      {target && !waiting ? (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1">
          <Button
            size="xs-multiline"
            variant="outline"
            // Stays focusable while it sends.
            aria-disabled={blocked || undefined}
            aria-busy={sending || undefined}
            onClick={(event) => {
              // After a send this button names the next teammate, so a double click must not reach it.
              if (event.detail <= 1) void send(target.id);
            }}
          >
            <SendIcon aria-hidden />
            <span dir="auto" className="min-w-0 wrap-anywhere">
              {sending ? gt`Sending…` : gt`Send to @${{ role: target.name }}`}
            </span>
          </Button>
          {left.length > 1 ? (
            <Menu>
              <MenuTrigger
                render={<Button size="icon-xs" variant="outline" />}
                aria-label={gt`Choose who reviews this`}
                disabled={blocked}
              >
                <ChevronDownIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuRadioGroup value={target.id} onValueChange={(id: string) => setChoice(id)}>
                  {left.map((role) => (
                    <MenuRadioItem key={role.id} value={role.id} closeOnClick>
                      <RoleRecipient role={role} />
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
          ) : null}
        </span>
      ) : null}
      <span role="status" className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
        {waiting ? (
          <Note>{gt`A message to @${{ role: nameOf(waiting.targetRoleId) }} waits for your answer`}</Note>
        ) : null}
        {sent.map(({ id, targetRoleId, targetThreadId }) => (
          <Note key={id}>
            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
            {gt`Sent to @${{ role: nameOf(targetRoleId) }}`}
            {targetThreadId ? (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() =>
                  onOpenThread ? onOpenThread(targetThreadId) : void jump(targetThreadId)
                }
              >
                {gt`Open chat`}
                <ArrowUpRightIcon aria-hidden />
              </Button>
            ) : null}
          </Note>
        ))}
      </span>
      {error ? (
        <p role="alert" className="basis-full text-xs text-destructive-foreground wrap-anywhere">
          {error}
        </p>
      ) : null}
    </>
  );
}

function Note({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground wrap-anywhere">
      {children}
    </span>
  );
}

/** The notes that may hold the design's copy. Project state lists only the first page of notes. */
function useDesignNotes(
  threadRef: ScopedThreadRef,
  projectId: ProjectId,
  design: CompletedDesign | null,
) {
  const { state, query } = useKnowledgePanel({ threadRef, projectId });
  const listed = state?.notes ?? [];
  const missing = design && state && !listed.some(({ id }) => id.endsWith(`-${design.id}.md`));
  const found = useEnvironmentQuery(
    missing
      ? knowledgeEnvironment.lookup({
          environmentId: threadRef.environmentId,
          // Another chat's copy can have its own number, but the design keeps its ID.
          input: { projectId, query: `design-${design.id}.md`, mode: "picker" },
        })
      : null,
  );
  return {
    ids: [...listed, ...(found.data?.matches ?? []).map(({ note }) => note)].map(({ id }) => id),
    loading:
      design !== null &&
      ((query.isPending && query.data === null) || (found.isPending && found.data === null)),
  };
}

/** The same actions in Team chat, which has no Git flow of its own to approve with. */
export function RoomCompletionActions({ onOpenPullRequest, ...props }: CompletionActionsProps) {
  const { threadRef, projectId } = props;
  const gt = useGT();
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(scopeProjectRef(threadRef.environmentId, projectId));
  return (
    <GitApproveProvider
      threadRef={threadRef}
      cwd={workspace?.worktreePath ?? project?.workspaceRoot ?? null}
      name={project?.title ?? gt`Project`}
      onPullRequestShown={() => onOpenPullRequest?.()}
    >
      <CompletionActions {...props} />
    </GitApproveProvider>
  );
}
