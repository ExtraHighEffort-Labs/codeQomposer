import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { noteReferenceLabel, referenceNotes } from "@t3tools/client-runtime/state/role-handoffs";
import type {
  EnvironmentId,
  HeadroomEntry,
  HeadroomSnapshot,
  KnowledgeNote,
  ThreadId,
  TicketRecord,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  BookOpenIcon,
  BrainIcon,
  CatIcon,
  FileTextIcon,
  PaletteIcon,
  PaperclipIcon,
  PinIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { formatBytes } from "~/lib/formatBytes";
import { useFeatures } from "~/state/features";
import { headroomEnvironment } from "~/state/headroom";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { ticketEnvironment } from "~/state/tickets";
import { useAtomCommand } from "~/state/use-atom-command";
import { useNoteOptions } from "../chat/KnowledgeComposer";
import { HeadroomRunNow } from "../headroom/HeadroomRunNow";
import { useTicketHeadroom } from "../headroom/useHeadroom";
import { openKnowledge } from "../knowledge/openKnowledge";
import { openDesignVersion } from "../preview/openDesign";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { CloseSwarm } from "../tickets/CloseSwarm";
import { type BoardProps, mergeState } from "../tickets/TicketsPanel.logic";
import { TicketStatus } from "../tickets/TicketSummary";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import type { StudioPropsData } from "./useStudioProps";
import "./StudioProps.css";

export { useStudioProps } from "./useStudioProps";

const NOTES_SHOWN = 5;
const MATCHES_SHOWN = 12;

type OpenThread = (threadId: ThreadId, surface?: "swarm" | "design" | "knowledge" | "diff") => void;

interface StudioPropPeekProps {
  readonly data: StudioPropsData;
  readonly selected: ":swarm" | ":knowledge" | ":cat";
  readonly onOpenThread: OpenThread;
  readonly onAttach: (note: KnowledgeNote) => void;
}

/** What is behind the corkboard, the bookshelf or the cat. The room draws the card around it. */
export function StudioPropPeek({ data, selected, onOpenThread, onAttach }: StudioPropPeekProps) {
  if (selected === ":swarm") return <SwarmPeek data={data} onOpenThread={onOpenThread} />;
  if (selected === ":knowledge") {
    return <KnowledgePeek data={data} onOpenThread={onOpenThread} onAttach={onAttach} />;
  }
  return <NoriPeek data={data} />;
}

function Peek({
  icon,
  title,
  detail,
  action,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly detail?: string | null | undefined;
  readonly action: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div data-studio-prop-peek="">
      <header>
        <span data-studio-prop-icon="" aria-hidden="true">
          {icon}
        </span>
        <div>
          <h3>{title}</h3>
          {detail ? <p dir="auto">{detail}</p> : null}
        </div>
        {action}
      </header>
      {children}
    </div>
  );
}

function SwarmPeek({ data, onOpenThread }: Pick<StudioPropPeekProps, "data" | "onOpenThread">) {
  const gt = useGT();
  const { enabled, allowed, loading, error, title, threadRef, board, progress } = data.swarm;
  const version = board?.spec?.version;
  const tickets = progress?.tickets ?? [];
  const verified = progress?.verified ?? 0;
  const mergeable = progress?.mergeable ?? 0;
  const closed = board?.closedAt !== undefined;
  const problem = !enabled
    ? gt`Swarm is turned off in Settings → Features.`
    : !allowed
      ? gt`This connection can’t read the project’s chats.`
      : (error ??
        (loading
          ? gt`Loading tasks…`
          : tickets.length === 0
            ? closed
              ? gt`This Swarm is closed.`
              : gt`No Swarm tasks in this project yet.`
            : null));
  return (
    <Peek
      icon={<PinIcon />}
      title={gt`Swarm board`}
      detail={[title, version && gt`Spec v${{ version }}`].filter(Boolean).join(" · ")}
      action={
        enabled &&
        allowed &&
        threadRef &&
        board && (
          <>
            <Button size="compact" onClick={() => onOpenThread(threadRef.threadId, "swarm")}>
              {gt`Open Swarm`}
            </Button>
            <CloseSwarm threadRef={threadRef} board={board} />
          </>
        )
      }
    >
      {problem ? (
        <p role="status">{problem}</p>
      ) : (
        <p>
          {gt`${{ verified }} of ${{ total: tickets.length }} tasks verified`}
          {mergeable > 0 && ` · ${gt`${{ count: mergeable }} ready to merge`}`}
          {closed
            ? ` · ${gt({ context: "status of a Swarm" })`Closed`}`
            : board?.paused && ` · ${gt({ context: "status of a Swarm" })`Paused`}`}
        </p>
      )}
      {!problem && threadRef && board && (
        <ul data-studio-prop-list="" aria-label={gt`Swarm tasks`}>
          {tickets.map((ticket) => (
            <TaskRow
              key={ticket.id}
              ticket={ticket}
              board={board}
              threadRef={threadRef}
              projectId={data.projectId}
              onOpenThread={onOpenThread}
            />
          ))}
        </ul>
      )}
    </Peek>
  );
}

type TaskProps = BoardProps & { readonly ticket: TicketRecord };

function TaskRow({ onOpenThread, ...task }: TaskProps & { readonly onOpenThread: OpenThread }) {
  const gt = useGT();
  const { ticket, board, threadRef } = task;
  const { childThreadId } = ticket;
  const wait = useTicketHeadroom(threadRef, ticket);
  return (
    <li>
      <button
        type="button"
        data-studio-prop-row=""
        aria-description={childThreadId ? gt`Opens the worker’s chat` : gt`Opens the Swarm board`}
        onClick={() =>
          childThreadId ? onOpenThread(childThreadId) : onOpenThread(threadRef.threadId, "swarm")
        }
      >
        <code>{ticket.id}</code>
        <span dir="auto">{ticket.title}</span>
      </button>
      <div data-studio-prop-meta="">
        <TicketStatus board={board} ticket={ticket} wait={wait} />
        <MergeButton {...task} />
      </div>
    </li>
  );
}

/** Sends the commits on screen, so the server refuses the merge once either has moved. */
function MergeButton({ ticket, board, threadRef }: TaskProps) {
  const gt = useGT();
  const resolve = useMessages();
  const { environmentId, threadId } = threadRef;
  const allowed = useAtomValue(ticketEnvironment.integrate.permissionAtom(environmentId));
  const integrate = useAtomCommand(ticketEnvironment.integrate, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const state = mergeState(board, ticket);
  if (!allowed || state?.type !== "ready") return null;
  const { expectedVersion, headSha, leadSha, checks } = state;

  async function merge() {
    if (busy) return;
    setBusy(true);
    const result = await integrate({
      environmentId,
      input: { threadId, ticketId: ticket.id, expectedVersion, headSha, leadSha },
    });
    setBusy(false);
    toastManager.add(
      result._tag === "Success"
        ? {
            type: "success",
            title: gt`${{ ticketId: ticket.id }} is in the lead's branch`,
            description: gt`The lead still has to check and verify it.`,
          }
        : { type: "error", title: formatEnvironmentQueryError(result.cause, resolve) },
    );
  }

  return (
    <Button
      size="compact"
      variant="outline"
      aria-disabled={busy || undefined}
      aria-description={gt`Checks passed on ${{ commit: headSha.slice(0, 7) }}: ${{ commands: checks.join(", ") }}`}
      onClick={() => void merge()}
    >
      <PullRequestGlyph.merged aria-hidden="true" />
      {busy ? gt`Merging…` : gt`Merge into lead`}
    </Button>
  );
}

function KnowledgePeek({
  data,
  onOpenThread,
  onAttach,
}: Pick<StudioPropPeekProps, "data" | "onOpenThread" | "onAttach">) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const { environmentId, projectId, roles, knowledge } = data;
  const { enabled, allowed, mapped, unavailable, error, shelf, threadId, canAttach } = knowledge;
  const found = useNoteOptions(
    shelf ? { environmentId, projectId } : null,
    shelf?.shared ?? [],
    [],
    search,
  );
  const searching = search.trim() !== "";
  const notes = searching
    ? referenceNotes(found).slice(0, MATCHES_SHOWN)
    : (shelf?.shared.slice(0, NOTES_SHOWN) ?? []);
  // A role's memory opens in that role's own chat, the only one that reads it.
  const memories = (searching ? [] : (shelf?.memories ?? [])).flatMap((note) => {
    const role = roles.find((candidate) => candidate.id === note.roleMemory);
    return role ? [{ note, role }] : [];
  });
  const problem = !enabled
    ? gt`Knowledge is turned off in Settings → Features.`
    : !allowed
      ? gt`This connection needs access to threads and files to read project notes.`
      : !mapped
        ? gt`Enable built-in notes or link a folder in Project Settings → Knowledge.`
        : (error ??
          (unavailable
            ? gt`Vault unavailable. Check the project’s mapped folders.`
            : !shelf
              ? gt`Opening vault…`
              : shelf.counts.total === 0
                ? gt`No notes in this project yet.`
                : null));

  function open(note: KnowledgeNote, chat: ThreadId) {
    onOpenThread(chat, "knowledge");
    openKnowledge(scopeThreadRef(environmentId, chat), note.id);
  }
  function openShared(note: KnowledgeNote) {
    if (note.design) {
      onOpenThread(note.design.threadId, "design");
      openDesignVersion(
        scopeThreadRef(environmentId, note.design.threadId),
        note.design.snapshotId,
      );
    } else if (threadId) open(note, threadId);
  }

  return (
    <Peek
      icon={<BookOpenIcon />}
      title={gt`Project knowledge`}
      detail={problem ? null : data.knowledgeLabel}
      action={
        enabled &&
        allowed &&
        mapped &&
        threadId && (
          <Button size="compact" onClick={() => onOpenThread(threadId, "knowledge")}>
            {gt`Open Knowledge`}
          </Button>
        )
      }
    >
      {problem || !shelf ? (
        <p role="status">{problem}</p>
      ) : (
        <>
          <ShelfCounts counts={shelf.counts} />
          <Input
            type="search"
            size="compact"
            aria-label={gt`Search project notes`}
            placeholder={gt`Search notes…`}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
          {notes.length > 0 ? (
            <ul data-studio-prop-list="" aria-label={gt`Project notes`}>
              {notes.map((note) => (
                <li key={note.id} data-studio-prop-note="">
                  <button
                    type="button"
                    data-studio-prop-row=""
                    disabled={!note.design && !threadId}
                    onClick={() => openShared(note)}
                  >
                    {note.design ? <PaletteIcon aria-hidden /> : <FileTextIcon aria-hidden />}
                    <span dir="auto">{noteReferenceLabel(note, notes)}</span>
                  </button>
                  {canAttach && (
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Attach ${{ title: note.title }}`}
                      onClick={() => onAttach(note)}
                    >
                      <PaperclipIcon aria-hidden />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            searching && <p role="status">{gt`No matching notes.`}</p>
          )}
          {memories.length > 0 && (
            <section>
              <h4>{gt`Role memory`}</h4>
              <ul data-studio-prop-list="">
                {memories.map(({ note, role }) => (
                  <li key={note.id}>
                    <button
                      type="button"
                      data-studio-prop-row=""
                      aria-description={gt`Only ${{ role: role.name }} reads this.`}
                      disabled={role.primaryThreadId === null}
                      onClick={() => role.primaryThreadId && open(note, role.primaryThreadId)}
                    >
                      <BrainIcon aria-hidden />
                      <span dir="auto">{role.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </Peek>
  );
}

function ShelfCounts({
  counts: { designs, specs, memories, notes },
}: {
  readonly counts: NonNullable<StudioPropsData["knowledge"]["shelf"]>["counts"];
}) {
  const gt = useGT();
  const parts = [
    designs > 0 &&
      gt`${plural({ count: designs }, { one: part`${{ count: designs }} design`, other: part`${{ count: designs }} designs` })}`,
    specs > 0 &&
      gt`${plural({ count: specs }, { one: part`${{ count: specs }} spec`, other: part`${{ count: specs }} specs` })}`,
    memories > 0 &&
      gt`${plural({ count: memories }, { one: part`${{ count: memories }} role memory`, other: part`${{ count: memories }} role memories` })}`,
    notes > 0 &&
      gt`${plural({ count: notes }, { one: part`${{ count: notes }} project note`, other: part`${{ count: notes }} project notes` })}`,
  ];
  return <p>{parts.filter(Boolean).join(" · ")}</p>;
}

/** What waits in several chats and how many heavy jobs run, or null until each chat has answered. */
const headroomAtom = Atom.family((key: string) => {
  const [environmentId, ...threadIds] = JSON.parse(key) as [EnvironmentId, ...ThreadId[]];
  return Atom.make((get): HeadroomSnapshot | null => {
    let activeHeavyJobs: number | undefined;
    const entries = new Map<string, HeadroomEntry>();
    let answered = true;
    for (const threadId of threadIds) {
      const result = get(headroomEnvironment.state({ environmentId, input: { threadId } }));
      if (AsyncResult.isSuccess(result)) {
        activeHeavyJobs = result.value.activeHeavyJobs;
        for (const entry of result.value.entries) entries.set(entry.id, entry);
      } else answered = false;
    }
    if (!answered) return null;
    return {
      entries: [...entries.values()],
      ...(activeHeavyJobs !== undefined && { activeHeavyJobs }),
    };
  }).pipe(Atom.withLabel("web-studio:headroom"));
});

function NoriPeek({ data }: Pick<StudioPropPeekProps, "data">) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, roles, posts, swarm, memory } = data;
  const { allowed, connected, failed, sample, low, watch } = memory;
  const { swarm: hasSettings } = useFeatures(environmentId);
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.headroom === true,
  );
  const threadIds = new Set([
    ...roles.flatMap((role) => role.primaryThreadId ?? []),
    ...posts.map((post) => post.threadId),
    ...(swarm.threadRef ? [swarm.threadRef.threadId] : []),
  ]);
  const watched = supported && allowed ? [...threadIds].sort() : [];
  const headroom = useAtomValue(headroomAtom(JSON.stringify([environmentId, ...watched])));
  const waits = headroom?.entries;
  const running = headroom?.activeHeavyJobs;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- memory is sampled repeatedly only while this card is on screen
  useEffect(() => {
    watch(true);
    return () => watch(false);
  }, [watch]);

  const available = sample && formatBytes(sample.availableMemoryBytes);
  const total = sample && sample.totalMemoryBytes > 0 && formatBytes(sample.totalMemoryBytes);
  return (
    <Peek
      icon={<CatIcon />}
      title={gt({ context: "name of the studio cat, who shows free memory" })`Nori · Headroom`}
      detail={total ? gt`${{ total }} of memory on this machine` : null}
      action={
        supported &&
        hasSettings && (
          <Button
            size="compact"
            onClick={() =>
              void navigate({
                to: "/settings/instructions",
                search: { machine: environmentId },
                hash: "resource-management",
              })
            }
          >
            {gt`Resource settings`}
          </Button>
        )
      }
    >
      {available ? (
        <p data-studio-prop-figure="">{gt`${{ available }} available`}</p>
      ) : (
        <p role="status">
          {!allowed
            ? gt`This connection can’t read the machine’s memory.`
            : !connected || failed
              ? gt`Memory is unavailable right now.`
              : gt`Reading memory…`}
        </p>
      )}
      {available && low && <p data-studio-prop-warning="">{gt`Memory is running low.`}</p>}
      {running !== undefined && (
        <p>
          {running === 0
            ? gt`No heavy jobs running.`
            : gt`${plural(
                { count: running },
                {
                  one: part`${{ count: running }} heavy job running`,
                  other: part`${{ count: running }} heavy jobs running`,
                },
              )}`}
        </p>
      )}
      {watched.length > 0 && waits && (
        <p>
          {waits.length === 0
            ? gt`Nothing on this team waits for resources.`
            : gt`${plural(
                { count: waits.length },
                {
                  one: part`${{ count: waits.length }} job waits for resources`,
                  other: part`${{ count: waits.length }} jobs wait for resources`,
                },
              )}`}
        </p>
      )}
      {waits && waits.length > 0 && (
        <ul data-studio-prop-list="" aria-label={gt`Waiting for resources`}>
          {waits.map((entry) => (
            <li key={entry.id}>
              <span data-studio-prop-wait="">
                <strong>
                  {[
                    entry.ticketId,
                    entry.kind === "heavy"
                      ? gt({ context: "kind of queued work" })`Heavy job`
                      : gt({ context: "kind of queued work" })`Agent`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </strong>
                <span dir="auto">{entry.reason}</span>
              </span>
              <div data-studio-prop-meta="">
                <HeadroomRunNow environmentId={environmentId} entry={entry} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Peek>
  );
}
