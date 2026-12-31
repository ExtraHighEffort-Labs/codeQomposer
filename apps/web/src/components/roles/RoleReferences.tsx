import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  HANDOFF_NOTE_LIMIT,
  isArtifactNote,
  noteReferenceLabel,
  referenceNotes,
} from "@t3tools/client-runtime/state/role-handoffs";
import {
  AuthFilesystemReadScope,
  isTicketSettled,
  type KnowledgeNote,
  type KnowledgeNoteId,
  type ProjectId,
  type RoleHandoff,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  FileTextIcon,
  GitCommitHorizontalIcon,
  LinkIcon,
  PaletteIcon,
  ReceiptTextIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useProject, useThreadWorkspace } from "~/state/entities";
import { useFeatures } from "~/state/features";
import { knowledgeEnvironment } from "~/state/knowledge";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { useEnvironmentScope } from "~/state/session";
import { useNoteOptions } from "../chat/KnowledgeComposer";
import { openKnowledge } from "../knowledge/openKnowledge";
import { useKnowledgePanel } from "../knowledge/useKnowledgePanel";
import { useProjectSwarms, useTickets } from "../tickets/useTickets";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

type NoteReference = Pick<KnowledgeNote, "id" | "title">;

interface References {
  readonly commitSha?: string | undefined;
  readonly receiptId?: string | undefined;
  readonly receiptLeadTitle?: string | undefined;
  readonly designSnapshotId?: RoleHandoff["designSnapshotId"] | undefined;
  readonly notes: readonly NoteReference[];
}

interface ProjectChat {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
}

export type RemovedReference = "work" | "design" | { readonly noteId: KnowledgeNoteId };

/** Titles of the notes a message links. The host sends them only with a delivered message. */
export function useNoteReferences(
  { threadRef, projectId }: ProjectChat,
  noteIds: readonly KnowledgeNoteId[],
): readonly NoteReference[] {
  const { environmentId } = threadRef;
  const { state } = useKnowledgePanel({ threadRef, projectId });
  // Project state lists only the first page of notes.
  const missing = noteIds.filter((id) => !state?.notes.some((note) => note.id === id));
  const extra = useEnvironmentQuery(
    state?.connected && missing.length > 0
      ? knowledgeEnvironment.lookup({
          environmentId,
          input: { projectId, query: "", selection: { include: missing, exclude: [] } },
        })
      : null,
  ).data;
  const known = [...(state?.notes ?? []), ...(extra?.matches ?? []).map(({ note }) => note)];
  return noteIds.map((id) => ({
    id,
    title: known.find((note) => note.id === id)?.title ?? "",
  }));
}

/** What a message links. Notes open in Knowledge where the reader can use it. */
export function RoleReferences({
  references: { commitSha, receiptId, receiptLeadTitle, designSnapshotId, notes },
  threadRef,
  onRemove,
}: {
  readonly references: References;
  readonly threadRef: ScopedThreadRef | null;
  readonly onRemove?: ((reference: RemovedReference) => void) | undefined;
}) {
  const gt = useGT();
  if (!commitSha && !receiptId && !designSnapshotId && notes.length === 0) return null;
  const design = designSnapshotId
    ? notes.find((note) => note.id.endsWith(`/design-${designSnapshotId}.md`))
    : undefined;
  const buildLabel = design?.title
    ? gt`Build ${{ design: noteReferenceLabel(design, notes) }}`
    : gt`Build saved design`;
  const remove = (label: string, reference: RemovedReference) =>
    onRemove && (
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Remove ${{ title: label }}`}
        onClick={() => onRemove(reference)}
      >
        <XIcon aria-hidden />
      </Button>
    );
  return (
    <ul role="list" aria-label={gt`References`} className="flex min-w-0 flex-wrap gap-1.5">
      {notes.map((note) => {
        const label = noteReferenceLabel(note, notes);
        return (
          <li key={note.id} className="flex min-w-0 max-w-full items-center">
            {threadRef ? (
              <OpenNoteBadge note={note} label={label} threadRef={threadRef} />
            ) : (
              <Badge variant="chip-line" size="chip" title={note.title || note.id}>
                <NoteName note={note} label={label} />
              </Badge>
            )}
            {remove(note.title || label, { noteId: note.id })}
          </li>
        );
      })}
      {designSnapshotId && (
        <li className="flex min-w-0 items-center">
          <Badge variant="chip-line" size="chip">
            <PaletteIcon aria-hidden />
            {buildLabel}
          </Badge>
          {remove(buildLabel, "design")}
        </li>
      )}
      {receiptId ? (
        <li className="flex min-w-0 items-center">
          <Badge variant="chip-line" size="chip" title={commitSha ?? receiptId}>
            <ReceiptTextIcon aria-hidden />
            <span className="sr-only">{gt`Verified Swarm task`}</span>
            <code dir="ltr" className="min-w-0 max-w-48 truncate">
              {receiptLeadTitle ? `${receiptLeadTitle} · ${receiptId}` : receiptId}
            </code>
          </Badge>
          {remove(receiptId, "work")}
        </li>
      ) : (
        commitSha && (
          <li className="flex min-w-0 items-center">
            <Badge variant="chip-line" size="chip" title={commitSha}>
              <GitCommitHorizontalIcon aria-hidden />
              <span className="sr-only">{gt`Commit`}</span>
              <code dir="ltr">{commitSha.slice(0, 10)}</code>
            </Badge>
            {remove(commitSha.slice(0, 10), "work")}
          </li>
        )
      )}
    </ul>
  );
}

function NoteName({ note, label }: { readonly note: NoteReference; readonly label: string }) {
  return (
    <>
      <FileTextIcon aria-hidden />
      <span dir="auto" className="min-w-0 max-w-56 truncate">
        {isArtifactNote(note) ? `[[${label}]]` : label}
      </span>
    </>
  );
}

function OpenNoteBadge({
  note,
  label,
  threadRef,
}: {
  readonly note: NoteReference;
  readonly label: string;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const { knowledge } = useFeatures(threadRef.environmentId);
  return (
    <Badge
      variant="chip-line"
      size="chip"
      title={note.title || note.id}
      {...(knowledge && {
        render: (
          <button
            type="button"
            aria-label={gt`Open note ${{ note: note.title || label }}`}
            onClick={() => openKnowledge(threadRef, note.id)}
          />
        ),
      })}
    >
      <NoteName note={note} label={label} />
    </Badge>
  );
}

/** Notes that match `search`, or none while it is null. Role files are never offered. */
export function useReferenceOptions(
  { threadRef, projectId }: ProjectChat,
  selected: readonly KnowledgeNoteId[],
  search: string | null,
) {
  const { environmentId } = threadRef;
  const { knowledge } = useFeatures(environmentId);
  const { state } = useKnowledgePanel({ threadRef, projectId });
  const notes = state?.notes ?? [];
  const available = knowledge && state !== null;
  const options = useNoteOptions(
    available ? { environmentId, projectId } : null,
    referenceNotes(notes.filter((note) => !selected.includes(note.id))),
    notes.filter((note) => selected.includes(note.id)),
    available && selected.length < HANDOFF_NOTE_LIMIT ? search : null,
  );
  return referenceNotes(options).slice(0, 30);
}

const optionRow =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs hover:bg-accent focus-visible:bg-accent pointer-coarse:min-h-11";

function OptionGroup({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div role="group" aria-label={label}>
      <p aria-hidden className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
        {label}
      </p>
      {children}
    </div>
  );
}

/** Searches Knowledge, this chat's verified tasks and the branch's commits in one list. */
export function RoleReferencePicker({
  threadRef,
  projectId,
  selected,
  disabled,
  onNote,
  onTask,
  onCommit,
}: ProjectChat & {
  readonly selected: readonly KnowledgeNoteId[];
  readonly disabled: boolean;
  readonly onNote: (note: KnowledgeNote) => void;
  readonly onTask: (task: { readonly receiptId: string; readonly receiptLeadId: ThreadId }) => void;
  readonly onCommit: (sha: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        render={<Button type="button" size="xs" variant="ghost-muted" />}
      >
        <LinkIcon aria-hidden />
        {gt`Reference`}
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="start"
        width="md"
        padding="compact"
        aria-label={gt`Add a reference`}
      >
        {open && (
          <ReferenceSearch
            threadRef={threadRef}
            projectId={projectId}
            selected={selected}
            onNote={(note) => {
              setOpen(false);
              onNote(note);
            }}
            onTask={(task) => {
              setOpen(false);
              onTask(task);
            }}
            onCommit={(sha) => {
              setOpen(false);
              onCommit(sha);
            }}
          />
        )}
      </PopoverPopup>
    </Popover>
  );
}

function ReferenceSearch({
  threadRef,
  projectId,
  selected,
  onNote,
  onTask,
  onCommit,
}: Omit<Parameters<typeof RoleReferencePicker>[0], "disabled">) {
  const gt = useGT();
  const { environmentId } = threadRef;
  const [search, setSearch] = useState("");
  const { swarm } = useFeatures(environmentId);
  const notes = useReferenceOptions({ threadRef, projectId }, selected, search);
  const { board: own } = useTickets(swarm ? { threadRef, projectId } : null);
  const { swarms } = useProjectSwarms(swarm ? environmentId : null, projectId);
  const sharedLead = swarms?.boards.find(
    (entry) =>
      entry.threadId === swarms.current && entry.available && entry.threadId !== threadRef.threadId,
  );
  const { board: shared } = useTickets(
    sharedLead
      ? { threadRef: scopeThreadRef(environmentId, sharedLead.threadId), projectId }
      : null,
  );
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const cwd = workspace?.worktreePath ?? project?.workspaceRoot;
  const commitQuery = useEnvironmentQuery(
    canReadFiles && cwd ? reviewEnvironment.branchCommits({ environmentId, input: { cwd } }) : null,
  );
  const needle = search.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);
  const tasks = [shared, own].flatMap((board) => {
    if (!board?.spec) return [];
    const { version } = board.spec;
    const lead = board === shared ? sharedLead?.title : null;
    return board.tickets
      .filter(
        (ticket) =>
          ticket.verification &&
          isTicketSettled(version, ticket) &&
          matches(`${ticket.id} ${ticket.title} ${lead ?? ""}`),
      )
      .map(({ id, title }) => ({
        receiptId: id,
        receiptLeadId: board.threadId,
        title: lead ? `${lead} · ${title}` : title,
      }));
  });
  const commits = (commitQuery.data?.commits ?? [])
    .filter(({ sha, subject }) => matches(`${sha} ${subject}`))
    // The host links SHA-1 commits only.
    .filter(({ sha }) => sha.length === 40)
    .slice(0, 8);
  const [firstNote, firstTask, firstCommit] = [notes[0], tasks[0], commits[0]];
  const pickFirst = () => {
    if (firstNote) onNote(firstNote);
    else if (firstTask) onTask(firstTask);
    else if (firstCommit) onCommit(firstCommit.sha);
  };
  return (
    <>
      <Input
        size="compact"
        autoFocus
        aria-label={gt`Search references`}
        placeholder={gt`Search specs, designs and notes…`}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          pickFirst();
        }}
      />
      <div className="mt-1 max-h-64 overflow-y-auto">
        {!firstNote && !firstTask && !firstCommit && (
          <p role="status" className="p-2 text-xs text-secondary-label">
            {commitQuery.isPending ? gt`Loading…` : gt`Nothing to reference matches`}
          </p>
        )}
        {firstNote && (
          <OptionGroup label={gt`Knowledge`}>
            {notes.map((note) => (
              <button
                key={note.id}
                type="button"
                className={optionRow}
                onClick={() => onNote(note)}
              >
                <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-secondary-label" />
                <span dir="auto" className="min-w-0 truncate">
                  {note.title}
                </span>
              </button>
            ))}
          </OptionGroup>
        )}
        {firstTask && (
          <OptionGroup label={gt`Verified tasks`}>
            {tasks.map((task) => (
              <button
                key={`${task.receiptLeadId}:${task.receiptId}`}
                type="button"
                className={optionRow}
                onClick={() => onTask(task)}
              >
                <ReceiptTextIcon aria-hidden className="size-3.5 shrink-0 text-secondary-label" />
                <code dir="ltr" className="shrink-0 text-secondary-label">
                  {task.receiptId}
                </code>
                <span dir="auto" className="min-w-0 truncate">
                  {task.title}
                </span>
              </button>
            ))}
          </OptionGroup>
        )}
        {firstCommit && (
          <OptionGroup label={gt`Commits on this branch`}>
            {commits.map(({ sha, subject }) => (
              <button key={sha} type="button" className={optionRow} onClick={() => onCommit(sha)}>
                <GitCommitHorizontalIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-secondary-label"
                />
                <code dir="ltr" className="shrink-0 text-secondary-label">
                  {sha.slice(0, 7)}
                </code>
                <span dir="auto" className="min-w-0 truncate">
                  {subject}
                </span>
              </button>
            ))}
          </OptionGroup>
        )}
      </div>
    </>
  );
}
