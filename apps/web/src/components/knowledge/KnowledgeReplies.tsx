import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  hasKnowledgeMapping,
  knowledgeRoleMemoryNoteId,
  knowledgeRoleNoteId,
  type EnvironmentId,
  type KnowledgeCitationRecord,
  type KnowledgeState,
  type KnowledgeTurnReceipt,
  type ProjectId,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  knowledgeLinkNotes,
  knowledgeReceiptPages,
  sourceExcerpt,
} from "@t3tools/client-runtime/state/knowledge";
import { isCitableNote } from "@t3tools/client-runtime/state/role-cards";
import { noteIndex, resolveNoteLink } from "@t3tools/shared/knowledgeLinks";
import { part, plural, useGT } from "gt-react";
import { BookOpenIcon, ChevronDownIcon } from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";

import type { TimelineEntry } from "~/session-logic";
import { useQuietThreadShellSelector } from "~/state/entities";
import { useFeatures } from "~/state/features";
import { knowledgeEnvironment } from "~/state/knowledge";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { DesignTimelineContext } from "../design/designStudio";
import { openRole } from "../roles/openRole";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openKnowledge } from "./openKnowledge";

interface NoteLinks {
  readonly threadRef: ScopedThreadRef;
  readonly index: ReadonlyMap<string, string | null>;
}
interface Receipts {
  readonly projectId: ProjectId;
  readonly older: ReadonlyMap<RunId, readonly RunId[]>;
  readonly threadRef: ScopedThreadRef;
  readonly byRun: ReadonlyMap<RunId, KnowledgeTurnReceipt>;
}

// Kept apart so a receipt does not render every reply, nor a note edit every Sources line.
const RepliesEnabledContext = createContext(false);
const NoteLinksContext = createContext<NoteLinks | null>(null);
const UnresolvedAsLabelContext = createContext(false);
const ReceiptsContext = createContext<Receipts | null>(null);

function replyPages(entries: ReadonlyArray<TimelineEntry>) {
  const ids = new Set<RunId>();
  let replied = false;
  let hasLinks = false;
  for (const entry of entries) {
    if (entry.kind !== "message" || entry.message.role !== "assistant") continue;
    replied = true;
    hasLinks ||= entry.message.text.includes("[[");
    if (entry.message.runId !== null) ids.add(entry.message.runId);
  }
  return replied ? { ...knowledgeReceiptPages(ids), hasLinks } : null;
}

const pathOf = (noteId: string) => noteId.slice(noteId.indexOf("/") + 1);

/** Recent replies and all inline links share one subscription. */
export function KnowledgeRepliesProvider({
  environmentId,
  threadRef,
  entries,
  unresolvedAsLabel = false,
  children,
}: {
  readonly environmentId: EnvironmentId;
  /** Null where the reader has no vault of their own, as on a guest page. */
  readonly threadRef: ScopedThreadRef | null;
  readonly entries: ReadonlyArray<TimelineEntry>;
  /** Shows a link that names no note as its label, not as it was written. */
  readonly unresolvedAsLabel?: boolean;
  readonly children: ReactNode;
}) {
  const { knowledge, roles } = useFeatures(environmentId);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canReadThread = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const projectId = useQuietThreadShellSelector(threadRef, (shell) => shell?.projectId ?? null);
  const target =
    knowledge &&
    threadRef &&
    projectId &&
    canReadFiles &&
    canReadThread &&
    settings &&
    (roles || hasKnowledgeMapping(settings, projectId))
      ? { projectId, threadId: threadRef.threadId }
      : null;
  const pages = target ? replyPages(entries) : null;
  const runIds = pages?.latest ?? null;
  const query = useEnvironmentQuery(
    target && runIds
      ? knowledgeEnvironment.state({
          environmentId,
          input: {
            ...target,
            ...(runIds.length > 0 ? { receiptRunIds: runIds } : {}),
            ...(pages?.hasLinks && { includeLinkTargets: true }),
          },
        })
      : null,
  );

  // Each new run asks for a new list of receipts. The last answer stays up until the next arrives,
  // or every link would turn back into brackets for a moment.
  const scope = target ? JSON.stringify([environmentId, target]) : null;
  const [held, setHeld] = useState<{ scope: string; state: KnowledgeState } | null>(null);
  const answer = runIds && query.isSuccess ? query.data : null;
  if (scope && answer && (held?.state !== answer || held.scope !== scope)) {
    setHeld({ scope, state: answer });
  }
  const waiting = runIds !== null && query.data === null && query.error === null;
  const latest = answer ?? (waiting && held?.scope === scope ? held.state : null);
  const state = latest?.connected ? latest : null;

  const notes = state && pages?.hasLinks ? knowledgeLinkNotes(state).filter(isCitableNote) : null;
  const designs = use(DesignTimelineContext)?.snapshots;
  const turnReceipts = latest?.turnReceipts;
  const links =
    threadRef && notes ? { threadRef, index: noteIndex(notes, threadRef.threadId, designs) } : null;
  const receipts =
    threadRef && projectId && pages && turnReceipts
      ? {
          threadRef,
          projectId,
          older: pages.older,
          byRun: new Map(turnReceipts.map((receipt) => [receipt.runId, receipt])),
        }
      : null;
  return (
    <RepliesEnabledContext value={target !== null}>
      <NoteLinksContext value={links}>
        <UnresolvedAsLabelContext value={unresolvedAsLabel}>
          <ReceiptsContext value={receipts}>{children}</ReceiptsContext>
        </UnresolvedAsLabelContext>
      </NoteLinksContext>
    </RepliesEnabledContext>
  );
}

/** Whether replies here should look for note links at all. */
export function useKnowledgeReplies(): boolean {
  return use(RepliesEnabledContext);
}

/** A `[[note]]` in a reply: a chip when it names exactly one project note, else the text as written. */
export function KnowledgeNoteLink({
  target,
  label,
  source,
  unsettled,
  children,
}: {
  readonly target: string;
  readonly label: string;
  /** The link as written, which copying the reply keeps. */
  readonly source: string;
  /** Text still arriving could turn the link into something else. */
  readonly unsettled: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const links = use(NoteLinksContext);
  const unresolvedAsLabel = use(UnresolvedAsLabelContext);
  const noteId = links && !unsettled ? resolveNoteLink(links.index, target) : undefined;
  if (!links || !noteId) return <>{unresolvedAsLabel ? label : children}</>;
  return (
    <SharedTooltipTrigger
      label={pathOf(noteId)}
      render={
        <ContextChip
          render={<button type="button" />}
          aria-label={gt`Open note ${{ label }}`}
          data-note-link=""
          data-markdown-copy={source}
          onClick={() => openKnowledge(links.threadRef, noteId)}
        >
          <BookOpenIcon aria-hidden="true" />
          <ContextChipLabel dir="auto">{label}</ContextChipLabel>
        </ContextChip>
      }
    />
  );
}

/** The notes the server recorded for a run. Nothing shows without a record, never a guess. */
export function KnowledgeSources({ runId }: { readonly runId: RunId | null }) {
  const receipts = use(ReceiptsContext);
  if (!receipts || runId === null) return null;
  const page = receipts.older.get(runId);
  if (page) return <EarlierSources receipts={receipts} ids={page} runId={runId} />;
  const receipt = receipts.byRun.get(runId);
  return receipt?.notes.length ? (
    <SourceList threadRef={receipts.threadRef} receipt={receipt} />
  ) : null;
}

function EarlierSources({
  receipts,
  ids,
  runId,
}: {
  readonly receipts: Receipts;
  readonly ids: readonly RunId[];
  readonly runId: RunId;
}) {
  const { threadRef, projectId } = receipts;
  const query = useEnvironmentQuery(
    knowledgeEnvironment.state({
      environmentId: threadRef.environmentId,
      input: { projectId, threadId: threadRef.threadId, receiptRunIds: ids },
    }),
  );
  const receipt = query.isSuccess
    ? query.data?.turnReceipts?.find((turn) => turn.runId === runId)
    : undefined;
  return receipt?.notes.length ? <SourceList threadRef={threadRef} receipt={receipt} /> : null;
}

function SourceList({
  threadRef,
  receipt,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly receipt: KnowledgeTurnReceipt;
}) {
  const gt = useGT();
  const via: Record<KnowledgeCitationRecord["via"], string> = {
    pinned: gt`Pinned`,
    auto: gt`Suggested`,
    explicit: gt`Referenced`,
    tool: gt({ context: "past tense: the agent read this note" })`Read`,
  };
  // A note can be suggested and then read, so its records share one entry.
  const byNote = new Map<string, KnowledgeCitationRecord[]>();
  for (const record of receipt.notes) {
    const same = byNote.get(record.noteId);
    if (same) same.push(record);
    else byNote.set(record.noteId, [record]);
  }
  const count = byNote.size;
  return (
    <div className="-mx-1.5 mt-1 flex">
      <Popover>
        <PopoverTrigger render={<Button type="button" size="xs" variant="ghost-muted" />}>
          <span className="inline-flex items-center gap-1 motion-press-label">
            {gt`${plural(
              { count },
              {
                one: part`Sources · ${{ count }} note`,
                other: part`Sources · ${{ count }} notes`,
              },
            )}`}
            <ChevronDownIcon
              aria-hidden="true"
              className="motion-chevron in-data-popup-open:rotate-180"
            />
          </span>
        </PopoverTrigger>
        <PopoverPopup side="top" align="start" width="md" padding="compact">
          <PopoverTitle className="sr-only">{gt`Sources`}</PopoverTitle>
          <ul role="list" className="-mx-1.5 space-y-0.5">
            {[...byNote].map(([noteId, same]) => {
              const record = same.at(-1)!;
              const snippet = sourceExcerpt(
                record.title,
                same.findLast((entry) => entry.snippet)?.snippet ?? "",
              );
              return (
                <li key={noteId}>
                  <PopoverClose
                    render={
                      <button
                        type="button"
                        className="flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-md px-1.5 py-1.5 text-start motion-press hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                      />
                    }
                    onClick={() => {
                      if (
                        receipt.roleId &&
                        (noteId === knowledgeRoleNoteId(receipt.roleId) ||
                          noteId === knowledgeRoleMemoryNoteId(receipt.roleId)) &&
                        openRole(threadRef)
                      )
                        return;
                      openKnowledge(threadRef, noteId);
                    }}
                  >
                    <span className="flex w-full min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium" dir="auto">
                        {record.title}
                      </span>
                      {[...new Set(same.map((entry) => entry.via))].map((kind) => (
                        <Badge key={kind} variant="chip" size="sm">
                          {via[kind]}
                        </Badge>
                      ))}
                    </span>
                    {snippet && (
                      <span
                        className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere"
                        dir="auto"
                      >
                        {snippet}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {gt`Revision ${{ revision: record.revision.slice(0, 8) }}`}
                    </span>
                  </PopoverClose>
                </li>
              );
            })}
          </ul>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
