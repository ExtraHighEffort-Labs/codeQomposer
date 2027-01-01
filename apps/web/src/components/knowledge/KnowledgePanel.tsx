import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { knowledgeLinkNotes } from "@t3tools/client-runtime/state/knowledge";
import {
  archivedMemoryRole,
  isShareableNote,
  readableRoleMemory,
} from "@t3tools/client-runtime/state/role-cards";
import { isSwarmNote } from "@t3tools/client-runtime/state/swarm-knowledge";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  isKnowledgeDesignNoteId,
  KNOWLEDGE_INTERNAL_ROOT_ID,
  KNOWLEDGE_MAX_NOTE_BYTES,
} from "@t3tools/contracts";
import type {
  KnowledgeDocument,
  KnowledgeNote,
  KnowledgeProject,
  KnowledgeReceiptInfo,
  KnowledgeState,
  ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BookOpenIcon,
  BrainIcon,
  ChevronRightIcon,
  FileTextIcon,
  OrbitIcon,
  PaletteIcon,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  UserRoundIcon,
} from "lucide-react";
import { Fragment, lazy, Suspense, useId, useRef, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { knowledgeEnvironment } from "~/state/knowledge";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { attachKnowledgeNote } from "../chat/KnowledgeComposer";
import { KnowledgeProjectSettings } from "../settings/KnowledgeSettings";
import { openDesignVersion } from "../preview/openDesign";
import { useRoles } from "../roles/useRoles";
import { openTickets } from "../tickets/openTickets";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { KnowledgeEditor } from "./KnowledgeEditor";
import { KnowledgeReceiptList } from "./KnowledgeReceiptList";
import { KnowledgeSaveNotices } from "./KnowledgeSaveNotices";
import { openKnowledge, useKnowledgeNoteId } from "./openKnowledge";
import { type KnowledgeTarget, useKnowledgePanel, writableNote } from "./useKnowledgePanel";

export { SaveToKnowledge } from "./KnowledgeEditor";

const KnowledgeMarkdown = lazy(async () => ({
  default: (await import("./KnowledgeMarkdown")).KnowledgeMarkdown,
}));

export function KnowledgeReceipts(target: KnowledgeTarget) {
  const { state } = useKnowledgePanel(target);
  if (!state) return null;
  const key = JSON.stringify([scopedThreadKey(target.threadRef), target.projectId]);
  const pending = state.receipts.filter(({ status }) => status === "pending");
  return (
    <Fragment key={key}>
      <KnowledgeSaveNotices {...target} receipts={state.receipts} />
      <PendingReviews {...target} receipts={pending} />
    </Fragment>
  );
}

/** Pending changes in full, or one row that opens them where a phone keyboard leaves no room. */
function PendingReviews({
  receipts,
  ...target
}: KnowledgeTarget & { readonly receipts: readonly KnowledgeReceiptInfo[] }) {
  const gt = useGT();
  const short = useMediaQuery("(max-height: 32rem)");
  const [reviewing, setReviewing] = useState(false);
  const rowRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [first] = receipts;
  // The next proposal must not reopen a review that has finished.
  if (reviewing && !first) setReviewing(false);
  return (
    <>
      {first &&
        (short ? (
          <div data-pending-reviews="" className="grid min-w-0 grid-cols-1">
            <Button
              ref={rowRef}
              size="compact"
              variant="warning-outline"
              aria-haspopup="dialog"
              onClick={() => setReviewing(true)}
            >
              <FileTextIcon aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-start" dir="auto">
                {receipts.length === 1
                  ? gt`Review ${{ title: first.title }}`
                  : gt`Review ${{ count: receipts.length }} note changes`}
              </span>
              <ChevronRightIcon aria-hidden="true" className="rtl:rotate-180" />
            </Button>
          </div>
        ) : (
          <div
            ref={listRef}
            tabIndex={-1}
            className="max-h-[min(32dvh,20rem)] min-w-0 overflow-y-auto overscroll-contain outline-none"
          >
            <KnowledgeReceiptList {...target} receipts={receipts} />
          </div>
        ))}
      {/* Opening this closes the keyboard, which can make the page tall again. The review stays open. */}
      <Dialog open={reviewing && first !== undefined} onOpenChange={setReviewing}>
        <DialogPopup finalFocus={() => rowRef.current ?? listRef.current}>
          <DialogHeader>
            <DialogTitle>{gt`Review note changes`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <KnowledgeReceiptList {...target} receipts={receipts} />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function KnowledgePanel(target: KnowledgeTarget) {
  return (
    <ProjectKnowledge
      key={JSON.stringify([scopedThreadKey(target.threadRef), target.projectId])}
      {...target}
    />
  );
}

function ProjectKnowledge(target: KnowledgeTarget) {
  const gt = useGT();
  const { threadRef, projectId } = target;
  const { canRead, settings, project, query, state, capture } = useKnowledgePanel(target, {
    includeLinkTargets: true,
  });
  const [saving, setSaving] = useState(false);
  // Null until first opened. Closing only hides the form, so unsaved changes stay in it.
  const [showSettings, setShowSettings] = useState<boolean | null>(null);
  const settingsId = useId();
  const vault = settings?.knowledgeRoots?.find((root) => root.id === capture?.rootId);
  return (
    <section
      className="@container h-full min-h-0 min-w-0 overflow-y-auto overscroll-contain text-sm"
      aria-label={gt`Knowledge`}
    >
      <div className="grid grid-cols-1 gap-3 p-3 @lg:p-4">
        <header className="flex items-center gap-2">
          <BookOpenIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          <h2 className="me-auto font-semibold">{gt`Knowledge`}</h2>
          {canRead && settings && (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Knowledge settings`}
              aria-expanded={showSettings === true}
              aria-controls={showSettings === null ? undefined : settingsId}
              onClick={() => setShowSettings(!showSettings)}
            >
              <SettingsIcon aria-hidden="true" />
            </Button>
          )}
        </header>
        {canRead && settings && showSettings !== null && (
          <div id={settingsId} hidden={!showSettings}>
            <div className="grid grid-cols-1 gap-3 rounded-lg border p-3">
              {state && (
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <span className="size-1.5 rounded-full bg-success" />
                    {gt`Connected`}
                  </span>
                  <span
                    className="tabular-nums"
                    aria-description={gt`Estimated tokens in the project map`}
                  >
                    {gt`Map ~${{ tokens: state.mapTokens }} tokens`}
                  </span>
                </p>
              )}
              <KnowledgeProjectSettings
                environmentId={threadRef.environmentId}
                projectId={projectId}
              />
            </div>
          </div>
        )}
        {!canRead ? (
          <p>{gt`This connection needs access to threads and files to read project notes.`}</p>
        ) : !settings ? (
          <p role="status">{gt`Loading project settings…`}</p>
        ) : !project ? (
          <div className="rounded-lg border border-dashed p-4 text-muted-foreground">
            {gt`Enable built-in notes or link a folder in Project Settings → Knowledge.`}
          </div>
        ) : query.error ? (
          <div role="alert">
            {query.error}{" "}
            <Button variant="outline" size="xs" onClick={query.refresh}>{gt`Try again`}</Button>
          </div>
        ) : !state ? (
          <p role="status">
            {query.data
              ? gt`Vault unavailable. Check the project’s mapped folders.`
              : gt`Opening vault…`}
          </p>
        ) : saving ? null : (
          <KnowledgeBrowser
            {...target}
            project={project}
            settings={settings}
            state={state}
            onCapture={capture ? () => setSaving(true) : null}
          />
        )}
        {saving && canRead && (
          <KnowledgeEditor
            {...target}
            policy={state?.policy ?? "strict"}
            captureScopeKey={capture?.scopeKey}
            destination={
              capture
                ? capture.rootId === KNOWLEDGE_INTERNAL_ROOT_ID
                  ? gt`Project notes`
                  : [vault?.name ?? gt`Linked vault`, capture.folder === "." ? "" : capture.folder]
                      .filter(Boolean)
                      .join("/")
                : ""
            }
            onClose={() => setSaving(false)}
          />
        )}
        {query.isSuccess &&
          query.data?.warnings.map((warning) => (
            <p key={warning} role="status" className="text-xs text-muted-foreground wrap-anywhere">
              {warning}
            </p>
          ))}
      </div>
    </section>
  );
}

const isDesignNote = ({ id }: KnowledgeNote) => isKnowledgeDesignNoteId(id);
/** Copies the server keeps of something made elsewhere in the app. */
const isCopy = (note: KnowledgeNote) => isSwarmNote(note) || isDesignNote(note);

function RoleNoteBadge({
  note,
  roleNames,
}: {
  readonly note: KnowledgeNote;
  readonly roleNames: ReadonlyMap<string, string>;
}) {
  const gt = useGT();
  const { roleMemory, roleGuidance } = note;
  if (roleMemory === undefined && !roleGuidance) return null;
  return (
    <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <Badge size="sm" variant={roleMemory === undefined ? "chip-line" : "info"}>
        {roleMemory === undefined
          ? gt`Role instructions`
          : gt({ context: "badge, a role's saved working memory" })`Memory`}
      </Badge>
      {roleMemory !== undefined && (
        <bdi className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
          {roleNames.get(roleMemory) ?? roleMemory}
        </bdi>
      )}
    </span>
  );
}

function NoteList({
  notes,
  roleNames,
  label,
  current,
  detail,
  pins,
  canPin,
  pinning,
  onOpen,
  onTogglePin,
}: {
  readonly notes: readonly KnowledgeNote[];
  readonly roleNames: ReadonlyMap<string, string>;
  readonly label: string;
  readonly current: string | undefined;
  readonly detail: (note: KnowledgeNote) => string;
  readonly pins: readonly string[];
  readonly canPin: boolean;
  readonly pinning: boolean;
  readonly onOpen: (id: string) => void;
  readonly onTogglePin: (note: KnowledgeNote) => void;
}) {
  const gt = useGT();
  return (
    <ul
      className="max-h-52 divide-y overflow-y-auto rounded-lg border @2xl:max-h-96"
      aria-label={label}
    >
      {notes.map((note) => {
        const pinned = pins.includes(note.id);
        // Role memories share their folder and file ending, so a cut-off one can't be told apart.
        const lines = note.roleMemory === undefined ? "truncate" : "wrap-anywhere";
        const NoteIcon =
          note.roleMemory !== undefined
            ? BrainIcon
            : note.roleGuidance
              ? UserRoundIcon
              : FileTextIcon;
        return (
          <li
            key={note.id}
            className="flex min-w-0 items-center gap-1 pe-1.5 has-aria-current:bg-accent"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-start hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              onClick={() => onOpen(note.id)}
              aria-current={current === note.id ? "true" : undefined}
              aria-description={note.summary || detail(note)}
            >
              <NoteIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0">
                <span className={cn("block text-sm font-medium", lines)} dir="auto">
                  {note.title}
                </span>
                <span className={cn("block text-xs text-muted-foreground", lines)} dir="ltr">
                  {detail(note)}
                </span>
                <RoleNoteBadge note={note} roleNames={roleNames} />
              </span>
            </button>
            {(pinned || (canPin && isShareableNote(note))) && (
              <Button
                size="icon-sm"
                variant={pinned ? "ghost" : "ghost-muted"}
                aria-label={
                  pinned
                    ? gt`Unpin ${{ title: note.title }}`
                    : gt`Always read ${{ title: note.title }}`
                }
                aria-pressed={pinned}
                disabled={!canPin || pinning}
                onClick={() => onTogglePin(note)}
              >
                <PinIcon aria-hidden="true" className={pinned ? "fill-current" : undefined} />
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface BrowserProps extends KnowledgeTarget {
  readonly state: KnowledgeState;
  readonly project: KnowledgeProject;
  readonly settings: ServerSettings;
  readonly onCapture: (() => void) | null;
}

function KnowledgeBrowser({ state, project, settings, onCapture, ...target }: BrowserProps) {
  const { threadRef, projectId } = target;
  const { environmentId } = threadRef;
  const gt = useGT();
  const navigate = useNavigate();
  const selected = useKnowledgeNoteId(threadRef);
  const { team } = useRoles({ environmentId, projectId });
  const roleNames = new Map(team?.roles.map((role) => [role.id as string, role.name]));
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [editor, setEditor] = useState<KnowledgeDocument | null>(null);
  const [pinning, setPinning] = useState(false);
  const [pinError, setPinError] = useState(false);
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const canPin = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canAttach = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWrite =
    useAtomValue(knowledgeEnvironment.write.permissionAtom(environmentId)) && !target.draft;
  const notePath = (id: string) => {
    const [rootId, ...parts] = id.split("/");
    const vault = settings.knowledgeRoots?.find((root) => root.id === rootId);
    return [
      rootId === KNOWLEDGE_INTERNAL_ROOT_ID ? gt`Project notes` : (vault?.name ?? gt`Linked vault`),
      ...parts,
    ]
      .filter(Boolean)
      .join("/");
  };
  const search = useEnvironmentQuery(
    submitted
      ? knowledgeEnvironment.lookup({ environmentId, input: { projectId, query: submitted } })
      : null,
  );
  const term = query.trim().toLowerCase();
  const notes = state.notes.filter(
    (note) =>
      !term ||
      [note.title, note.id, note.summary].some((value) => value.toLowerCase().includes(term)),
  );
  if (search.isSuccess && search.data) {
    for (const { note } of search.data.matches) {
      if (!notes.some((item) => item.id === note.id)) notes.push(note);
    }
  }
  const projectNotes = notes.filter((note) => !isCopy(note));
  const swarmDocs = notes
    .filter(isSwarmNote)
    .toSorted((left, right) => right.modifiedAt - left.modifiedAt);
  const designs = notes
    .filter(isDesignNote)
    .toSorted((left, right) => right.modifiedAt - left.modifiedAt);
  const current = selected ?? (state.notes.find((note) => !isCopy(note)) ?? state.notes[0])?.id;
  const document = useEnvironmentQuery(
    current && !editor
      ? knowledgeEnvironment.read({ environmentId, input: { projectId, noteId: current } })
      : null,
  );

  async function togglePin(note: KnowledgeNote) {
    if (!canPin || pinning) return;
    const pinned = project.pins.includes(note.id);
    if (!pinned && !isShareableNote(note)) return;
    const pins = pinned ? project.pins.filter((id) => id !== note.id) : [...project.pins, note.id];
    const current = settings.projectSettingsOverrides[projectId]?.knowledge;
    setPinning(true);
    setPinError(false);
    const result = await update({
      environmentId,
      input: {
        patch: {
          knowledgeRootsBase: settings.knowledgeRoots ?? [],
          projectSettingsBase: { [projectId]: current ? { knowledge: current } : {} },
          projectSettingsOverrides: { [projectId]: { knowledge: { ...project, pins } } },
        },
      },
    });
    setPinning(false);
    setPinError(
      result._tag === "Failure" ||
        result.value.projectSettingsOverrides[projectId]?.knowledge?.pins.includes(note.id) !==
          !pinned,
    );
  }

  function openSwarm(threadId: ThreadId) {
    const swarm = scopeThreadRef(environmentId, threadId);
    openTickets(swarm, "spec");
    if (threadId === threadRef.threadId) return;
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(swarm) });
  }

  function openDesign({ threadId, snapshotId }: NonNullable<KnowledgeNote["design"]>) {
    const chat = scopeThreadRef(environmentId, threadId);
    openDesignVersion(chat, snapshotId);
    if (threadId === threadRef.threadId) return;
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(chat) });
  }

  const active = document.isSuccess && document.data?.note.id === current ? document.data : null;
  const swarmThreadId = active?.note.swarmThreadId;
  const design = active?.note.design;
  const retired = (note: KnowledgeNote) => archivedMemoryRole(team, note) !== undefined;
  const editable =
    active !== null &&
    canWrite &&
    writableNote(project.mappings, active.note) &&
    !retired(active.note);
  const tooLong =
    active !== null &&
    new TextEncoder().encode(active.content).byteLength > KNOWLEDGE_MAX_NOTE_BYTES;
  const list = {
    current,
    roleNames,
    pins: project.pins,
    canPin,
    pinning,
    onOpen: (id: string) => openKnowledge(threadRef, id),
    onTogglePin: (note: KnowledgeNote) => void togglePin(note),
  };
  return (
    <>
      {editor && canWrite ? (
        <KnowledgeEditor
          {...target}
          original={editor}
          readOnly={retired(editor.note)}
          policy={state.policy}
          captureScopeKey={state.captureTarget?.scopeKey}
          destination={notePath(editor.note.id)}
          onClose={() => setEditor(null)}
        />
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-3 @2xl:grid-cols-[minmax(13rem,2fr)_minmax(0,3fr)]">
          <div className="min-w-0 space-y-2">
            <form
              role="search"
              className="flex flex-wrap items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                setSubmitted(query.trim());
              }}
            >
              <div className="min-w-0 flex-1 basis-28">
                <Input
                  aria-label={gt`Search project notes`}
                  placeholder={gt`Search notes…`}
                  size="compact"
                  type="search"
                  value={query}
                  maxLength={8000}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setSubmitted("");
                  }}
                />
              </div>
              <Button
                size="icon-sm"
                variant="ghost"
                type="submit"
                disabled={!term}
                aria-label={gt`Search note contents`}
              >
                <SearchIcon aria-hidden="true" />
              </Button>
              {canWrite && onCapture && (
                <Button size="compact" variant="outline" onClick={onCapture}>
                  <PlusIcon aria-hidden="true" />
                  {gt`New note`}
                </Button>
              )}
            </form>
            {state.receipts.length > 0 && (
              <details
                className="space-y-2"
                open={state.receipts.some(
                  ({ status, noteId }) => status === "pending" || noteId === selected,
                )}
              >
                <summary className="cursor-pointer rounded-md px-1 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-ring">
                  {gt`Changes in this chat (${{ count: state.receipts.length }})`}
                </summary>
                <KnowledgeReceiptList {...target} receipts={state.receipts} noteId={selected} />
              </details>
            )}
            {search.error && <p role="alert">{search.error}</p>}
            {search.isPending && <p role="status">{gt`Searching…`}</p>}
            {projectNotes.length ? (
              <NoteList
                {...list}
                notes={projectNotes}
                label={gt`Project notes`}
                detail={(note) => notePath(note.id)}
              />
            ) : term && (swarmDocs.length || designs.length) ? null : (
              <p className="py-2 text-xs text-muted-foreground">
                {term ? gt`No matching notes.` : gt`No Markdown notes in the mapped folders yet.`}
              </p>
            )}
            {designs.length > 0 && (
              <details
                className="space-y-2"
                open={!!term || designs.some((note) => note.id === current)}
              >
                <summary className="cursor-pointer rounded-md px-1 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-ring">
                  {gt`Designs (${{ count: designs.length }})`}
                </summary>
                <NoteList
                  {...list}
                  notes={designs}
                  label={gt`Designs`}
                  detail={(note) => (note.design?.approved ? gt`Approved` : gt`Saved version`)}
                />
              </details>
            )}
            {swarmDocs.length > 0 && (
              <details
                className="space-y-2"
                open={!!term || swarmDocs.some((note) => note.id === current)}
              >
                <summary className="cursor-pointer rounded-md px-1 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-ring">
                  {gt`Swarm docs (${{ count: swarmDocs.length }})`}
                </summary>
                <NoteList
                  {...list}
                  notes={swarmDocs}
                  label={gt`Swarm docs`}
                  detail={(note) =>
                    note.swarmSpecVersion === undefined
                      ? notePath(note.id)
                      : gt`Spec v${{ version: note.swarmSpecVersion }}`
                  }
                />
              </details>
            )}
            {pinError && (
              <p role="alert">{gt`Couldn’t change pins. Check project access and the 32-note limit.`}</p>
            )}
          </div>
          {document.error ? (
            <div role="alert">
              {document.error}{" "}
              <Button
                variant="outline"
                size="xs"
                onClick={document.refresh}
              >{gt`Try again`}</Button>
            </div>
          ) : active ? (
            <article key={active.note.id} className="min-w-0 space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                <h3 className="min-w-0 flex-1 basis-28 font-medium wrap-anywhere" dir="auto">
                  {active.note.title}
                </h3>
                <RoleNoteBadge note={active.note} roleNames={roleNames} />
                {(isCopy(active.note) || active.note.roleGuidance || retired(active.note)) && (
                  <span className="text-xs text-muted-foreground">{gt`Read-only`}</span>
                )}
                {swarmThreadId && (
                  <Button size="xs" variant="outline" onClick={() => openSwarm(swarmThreadId)}>
                    <OrbitIcon aria-hidden="true" />
                    {gt`Open in Swarm`}
                  </Button>
                )}
                {design && (
                  <Button size="xs" variant="outline" onClick={() => openDesign(design)}>
                    <PaletteIcon aria-hidden="true" />
                    {gt`Open design`}
                  </Button>
                )}
                {active.note.roleMemory !== undefined && (
                  <span className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
                    {gt`Only ${{ role: roleNames.get(active.note.roleMemory) ?? active.note.roleMemory }} reads this.`}
                  </span>
                )}
                {canAttach && isShareableNote(active.note) && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const added = attachKnowledgeNote(threadRef, projectId, active.note.id);
                      toastManager.add({
                        type: added ? "success" : "info",
                        title: added
                          ? gt`Note attached to the composer`
                          : gt`This note can’t be attached right now.`,
                      });
                    }}
                  >
                    <PaperclipIcon aria-hidden="true" />
                    {gt`Attach`}
                  </Button>
                )}
                {editable &&
                  (tooLong ? (
                    <span className="text-xs text-muted-foreground">
                      {gt`Too long to edit here`}
                    </span>
                  ) : (
                    <Button size="xs" variant="outline" onClick={() => setEditor(active)}>
                      <PencilIcon aria-hidden="true" />
                      {gt`Edit`}
                    </Button>
                  ))}
              </div>
              <Suspense fallback={<p role="status">{gt`Reading note…`}</p>}>
                <KnowledgeMarkdown
                  content={
                    active.note.roleMemory === undefined
                      ? active.content
                      : readableRoleMemory(active.content)
                  }
                  title={active.note.title}
                  notes={knowledgeLinkNotes(state)}
                  onOpen={(id) => openKnowledge(threadRef, id)}
                />
              </Suspense>
            </article>
          ) : current ? (
            <p role="status">{gt`Reading note…`}</p>
          ) : null}
        </div>
      )}
    </>
  );
}
