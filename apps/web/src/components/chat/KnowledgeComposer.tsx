import { useAtomValue } from "@effect/atom-react";
import {
  hasKnowledgeMapping,
  type EnvironmentId,
  type KnowledgeNote,
  type ProjectId,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BookOpenIcon, BookPlusIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useState } from "react";

import {
  composerTargetKey,
  type ComposerKnowledge,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { knowledgeEnvironment } from "../../state/knowledge";
import { serverEnvironment } from "../../state/server";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { openKnowledge } from "../knowledge/openKnowledge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useComposerMenuProps } from "./composerEventScope";
import { MobileComposerTile } from "./MobileComposerSheet";
import {
  changeKnowledge,
  composerNotes,
  filterKnowledgeNotes,
  scopedKnowledge,
} from "@t3tools/client-runtime/state/knowledge";
import { isShareableNote } from "@t3tools/client-runtime/state/role-cards";

const activeComposers = new Map<string, (noteId: string) => boolean>();

function panelKey(thread: ScopedThreadRef, projectId: ProjectId) {
  return JSON.stringify([thread.environmentId, thread.threadId, projectId]);
}

export function attachKnowledgeNote(thread: ScopedThreadRef, projectId: ProjectId, noteId: string) {
  return activeComposers.get(panelKey(thread, projectId))?.(noteId) ?? false;
}

export function useNoteOptions(
  project: ScopedProjectRef | null,
  remaining: readonly KnowledgeNote[],
  attached: readonly KnowledgeNote[],
  search: string | null,
) {
  const query = project && search ? search.trim().slice(0, 2048) : "";
  const debounced = useDebouncedValue(query, 180);
  const lookup = useEnvironmentQuery(
    project && query && debounced === query
      ? knowledgeEnvironment.lookup({
          environmentId: project.environmentId,
          input: { projectId: project.projectId, query, mode: "picker" },
        })
      : null,
  ).data;
  if (search === null) return [];
  const local = filterKnowledgeNotes(remaining, query);
  if (!lookup) return local;
  const known = new Set([...local, ...attached].map((note) => note.id));
  return [
    ...local,
    ...lookup.matches.flatMap(({ note }) =>
      known.has(note.id) || !isShareableNote(note) ? [] : [note],
    ),
  ];
}

export function useComposerKnowledge(input: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  thread: ScopedThreadRef;
  target: ComposerThreadTarget;
  draft: ComposerKnowledge | undefined;
  /** Off hides Knowledge and sends no selection. The draft keeps its notes. */
  enabled?: boolean | undefined;
  /** The open `@` mention's text, or null when none is open. */
  query: string | null;
  cancelHeldSend: () => void;
}) {
  const { environmentId, projectId, target, enabled = true } = input;
  const mapped = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => !!config && !!projectId && hasKnowledgeMapping(config.settings, projectId),
  );
  const project = enabled && mapped && projectId ? { environmentId, projectId } : null;
  const state = useEnvironmentQuery(
    project
      ? knowledgeEnvironment.state({ environmentId, input: { projectId: project.projectId } })
      : null,
  ).data;
  const choices = project ? scopedKnowledge(input.draft, project) : undefined;
  // Project state only lists the first page. Resolve a panel pick outside that page by ID.
  const missing = choices?.include.filter((id) => !state?.notes.some((note) => note.id === id));
  const extra = useEnvironmentQuery(
    project && state?.connected && missing?.length
      ? knowledgeEnvironment.lookup({
          environmentId,
          input: {
            projectId: project.projectId,
            query: "",
            selection: { include: missing, exclude: [] },
          },
        })
      : null,
  );
  const visible = !!state?.connected && state.notes.length > 0;
  const { attached, remaining, selection } = composerNotes(
    (extra.data
      ? [
          ...(state?.notes ?? []),
          ...extra.data.matches.flatMap(({ note }) => (missing?.includes(note.id) ? [note] : [])),
        ]
      : (state?.notes ?? [])
    ).filter(isShareableNote),
    choices,
  );
  const selected = visible && !extra.isPending ? selection : choices;
  const knowledge =
    project && selected && (selected.include.length || selected.exclude.length)
      ? { ...project, selection: selected }
      : undefined;
  const key = JSON.stringify([environmentId, projectId, composerTargetKey(target)]);
  const canAdd = attached.length < 64;
  const options = useNoteOptions(
    project,
    remaining,
    attached,
    visible && canAdd && input.query !== null ? input.query.replace(/^note(?::|$)/i, "") : null,
  );
  const items = options.slice(0, input.query ? 4 : 2).map((note) => ({
    id: `knowledge:${key}:${note.id}`,
    type: "knowledge" as const,
    noteId: note.id,
    label: note.title,
    description: note.id.slice(note.id.indexOf("/") + 1),
  }));
  const change = (id: string, attach: boolean) => {
    if (!project || !visible || (attach && !canAdd)) return false;
    input.cancelHeldSend();
    const store = useComposerDraftStore.getState();
    const current = scopedKnowledge(store.getComposerDraft(target)?.knowledge, project);
    const next = changeKnowledge(current, id, attach);
    if (next.include.length > 64 || next.exclude.length > 128) return false;
    store.setKnowledge(target, { ...project, selection: next });
    return true;
  };
  const panel =
    visible && projectId && input.thread.environmentId === environmentId
      ? panelKey(input.thread, projectId)
      : null;
  const attach = useStableCallback(
    (id: string) => attached.some((note) => note.id === id) || change(id, true),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the panel follows the mounted composer, including queued edits
  useLayoutEffect(() => {
    if (!panel) return;
    activeComposers.set(panel, attach);
    return () => {
      if (activeComposers.get(panel) === attach) activeComposers.delete(panel);
    };
  }, [panel, attach]);
  return { key, project, visible, attached, remaining, knowledge, items, change, canAdd };
}

type ComposerKnowledgeModel = ReturnType<typeof useComposerKnowledge>;

/** The notes the user attached. Takes no space without any. */
export function KnowledgeComposer({
  thread,
  model,
}: {
  thread: ScopedThreadRef;
  model: ComposerKnowledgeModel;
}) {
  const gt = useGT();
  if (model.attached.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={gt`Knowledge for this message`}
      className="flex min-w-0 flex-wrap items-center gap-1.5 pb-1.5"
    >
      {model.attached.map(({ id, title }) => (
        <span
          key={id}
          className="inline-flex min-w-0 max-w-full items-center overflow-hidden rounded-full border border-border/60 bg-muted/50 text-xs"
        >
          <button
            type="button"
            aria-label={gt`Open ${{ title }} in Knowledge`}
            onClick={() => openKnowledge(thread, id)}
            className="flex h-6 min-w-0 items-center gap-1.5 rounded-s-full ps-2 pe-1 hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <BookOpenIcon aria-hidden className="size-3 shrink-0 text-secondary-label" />
            <span dir="auto" className="max-w-44 truncate">
              {title}
            </span>
          </button>
          <button
            type="button"
            aria-label={gt`Remove ${{ title }}`}
            onClick={() => model.change(id, false)}
            className="grid size-6 shrink-0 place-items-center rounded-full text-secondary-label hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <XIcon aria-hidden className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

/** The footer's note picker. Renders nothing until the project has notes. */
export function KnowledgeNoteButton({
  model,
  tile = false,
  onPicked,
}: {
  model: ComposerKnowledgeModel;
  /** Names itself, as the phone composer's options sheet does. */
  tile?: boolean;
  onPicked?: (() => void) | undefined;
}) {
  const gt = useGT();
  const floatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const options = useNoteOptions(
    model.project,
    model.remaining,
    model.attached,
    open ? search : null,
  );
  if (!model.visible) return null;
  const pick = (id: string) => {
    if (!model.change(id, true)) return;
    setOpen(false);
    setSearch("");
    onPicked?.();
  };
  const disabled = !model.canAdd || model.remaining.length === 0;
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setSearch("");
      }}
    >
      {tile ? (
        <PopoverTrigger
          disabled={disabled}
          render={<MobileComposerTile icon={BookPlusIcon} label={gt`Reference a note`} />}
        />
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={<Button type="button" size="icon-sm" variant="ghost-muted" />}
                disabled={disabled}
                aria-label={gt`Reference a note`}
              />
            }
          >
            <BookPlusIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>{gt`Reference a note`}</TooltipPopup>
        </Tooltip>
      )}
      <PopoverPopup
        {...floatingLayerProps}
        side="top"
        align="start"
        width="md"
        padding="compact"
        aria-label={gt`Reference a note`}
      >
        <Input
          size="compact"
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            const first = options[0];
            if (first) pick(first.id);
          }}
          aria-label={gt`Search knowledge notes`}
          placeholder={gt`Search notes…`}
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
        />
        <div className="mt-1 max-h-52 overflow-y-auto">
          {options.length === 0 && (
            <p className="p-2 text-xs text-secondary-label">{gt`No matching notes`}</p>
          )}
          {options.map(({ id, title }) => (
            <button
              key={id}
              type="button"
              className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs hover:bg-accent focus-visible:bg-accent"
              onClick={() => pick(id)}
            >
              <BookOpenIcon aria-hidden className="size-3.5 shrink-0 text-secondary-label" />
              <span className="min-w-0">
                <span dir="auto" className="block truncate font-medium">
                  {title}
                </span>
                <span dir="ltr" className="block truncate text-secondary-label">
                  {id.slice(id.indexOf("/") + 1)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
