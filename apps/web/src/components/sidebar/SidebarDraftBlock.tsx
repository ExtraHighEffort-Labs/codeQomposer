import { discardComposerDraft } from "../../lib/discardComposerDraft";
import type { ContextMenuSource, EnvironmentId } from "@t3tools/contracts";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { useGT, useMessages, plural, part } from "gt-react";
import { EllipsisIcon, XIcon } from "lucide-react";
import {
  memo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ThreadId } from "@t3tools/contracts";
import { useShallow } from "zustand/react/shallow";
import { terminalContextDisplayLabels } from "~/lib/terminalContext";
import { cn } from "~/lib/utils";
import { markdownProseDirection, textDirection } from "~/textDirection";
import { useTerminalLabelsByThreadKey } from "~/state/terminalSessions";
import { draftPromptLine } from "../chat/DraftConversations.logic";
import { resolveSidebarRowAccessibility, setFileDragActive } from "../Sidebar.logic";
import { PostcardRowStatus } from "./PostcardRowStatus";
import { ProjectSymbol } from "./ProjectSymbol";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { usePendingKeyOwners } from "../chat/pendingKeys";
import { makeWorkspaceFileDropHandlers } from "../chat/workspaceFileDrop";
import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  type ComposerThreadDraftState,
  type DraftSessionState,
} from "../../composerDraftStore";
import { JumpHintBadge } from "./SidebarThreadRow";

const EMPTY_ENVIRONMENT_IDS: ReadonlyArray<EnvironmentId> = [];
const EMPTY_WANTED_THREAD_KEYS: ReadonlySet<string> = new Set();
const EMPTY_PROJECTS: ReadonlyArray<EnvironmentProject> = [];

/** Terminal labels for draft threads; an unsent draft stays listed while it has a terminal. */
export function useDraftTerminalLabels(): ReadonlyMap<string, string> {
  const draftRefsKey = useComposerDraftStore((store) => {
    const refs: Array<[EnvironmentId, ThreadId]> = [];
    for (const session of Object.values(store.draftThreadsByThreadKey)) {
      if (session.promotedTo == null) refs.push([session.environmentId, session.threadId]);
    }
    if (refs.length === 0) return "";
    refs.sort((left, right) =>
      left[0] === right[0] ? left[1].localeCompare(right[1]) : left[0].localeCompare(right[0]),
    );
    return JSON.stringify(refs);
  });
  const { environmentIds, wantedThreadKeys } = (() => {
    if (draftRefsKey === "") {
      return {
        environmentIds: EMPTY_ENVIRONMENT_IDS,
        wantedThreadKeys: EMPTY_WANTED_THREAD_KEYS,
      };
    }
    const refs = JSON.parse(draftRefsKey) as Array<[EnvironmentId, ThreadId]>;
    const envIds = new Set<EnvironmentId>();
    const threadKeys = new Set<string>();
    for (const [environmentId, threadId] of refs) {
      envIds.add(environmentId);
      threadKeys.add(`${environmentId}:${threadId}`);
    }
    return {
      environmentIds: [...envIds],
      wantedThreadKeys: threadKeys,
    };
  })();
  return useTerminalLabelsByThreadKey(environmentIds, wantedThreadKeys);
}

function draftTerminalLabel(
  session: DraftSessionState,
  terminalLabels: ReadonlyMap<string, string>,
): string | null {
  return terminalLabels.get(`${session.environmentId}:${session.threadId}`) ?? null;
}

const SidebarDraftRow = memo(function SidebarDraftRow(props: {
  draftId: DraftId;
  preview: string;
  project: EnvironmentProject | null;
  projectIconFallbacks: ReadonlyArray<EnvironmentProject>;
  projectDisplayName: string | null;
  isActive: boolean;
  jumpLabel: string | null;

  onNavigate: (draftId: DraftId) => void;
  onDiscard: (draftId: DraftId) => void;
  onContextMenu: (
    draftId: DraftId,
    position: { x: number; y: number },
    source: ContextMenuSource,
    custom?: boolean,
  ) => void;
  onFileDrop: (draftId: DraftId, files: File[]) => void;
}) {
  const { draftId, onContextMenu, onDiscard, onFileDrop, onNavigate, preview } = props;
  const gt = useGT();
  const rowId = `draft:${draftId}`;
  const accessibility = resolveSidebarRowAccessibility({
    title: preview,
    statusLabel: gt`Unsent draft`,
    projectDisplayName: props.projectDisplayName,
    isActive: props.isActive,
  });
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      onContextMenu(draftId, { x: rect.left, y: rect.bottom }, "keyboard");
    }
  };
  const handleContextMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    onContextMenu(draftId, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const fileDropHandlers = makeWorkspaceFileDropHandlers({
    setDragActive: (active) => setFileDragActive(setIsFileDragOver, active),
    addFiles: (files) => onFileDrop(draftId, files),
    addFolders: () => {},
  });
  return (
    <li className="cq-thread-item relative list-none" data-draft-row="" {...fileDropHandlers}>
      <button
        type="button"
        data-sidebar-row={rowId}
        aria-label={accessibility.label}
        aria-current={accessibility.current}
        data-testid="sidebar-draft-row"
        className={cn(
          "cq-thread-row flex w-full min-w-0 cursor-pointer items-center text-start",
          props.isActive &&
            "forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-solid",
          isFileDragOver && "ring-1 ring-primary/70 ring-inset",
        )}
        onClick={() => onNavigate(draftId)}
        onContextMenu={handleContextMenu}
        onKeyDown={handleKeyDown}
      >
        <span
          className="cq-thread-title min-w-0 flex-1 truncate"
          dir={markdownProseDirection(preview)}
        >
          {preview}
        </span>
        {props.projectDisplayName && (
          <span className="cq-thread-subtitle flex min-w-0 items-center gap-1.5">
            {props.project && (
              <ProjectSymbol
                project={props.project}
                fallbackProjects={props.projectIconFallbacks}
                size={14}
              />
            )}
            <span className="truncate" dir={textDirection(props.projectDisplayName)}>
              {props.projectDisplayName}
            </span>
          </span>
        )}
        <span className="cq-thread-end" data-important={props.jumpLabel ? true : undefined}>
          {props.jumpLabel ? (
            <JumpHintBadge label={props.jumpLabel} />
          ) : (
            <PostcardRowStatus tag="draft" label={gt`Draft`} />
          )}
        </span>
      </button>
      {props.jumpLabel === null && (
        <div className="cq-thread-tools">
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt`Discard draft`}
                data-sidebar-action-for={rowId}
                onClick={() => onDiscard(draftId)}
              />
            }
            label={gt`Discard draft`}
          >
            <XIcon aria-hidden size={14} />
          </SharedTooltipTrigger>
          <button
            type="button"
            className="cq-thread-more"
            data-sidebar-action-for={rowId}
            aria-label={gt`Actions for ${{ title: preview }}`}
            aria-haspopup="dialog"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onContextMenu(
                draftId,
                { x: rect.right, y: rect.top },
                contextMenuSourceOf(event),
                true,
              );
            }}
          >
            <EllipsisIcon aria-hidden size={17} />
          </button>
        </div>
      )}
    </li>
  );
});

function draftPreview(
  composer: ComposerThreadDraftState,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
) {
  const promptPreview = draftPromptLine(
    composer,
    terminalContextDisplayLabels(composer.terminalContexts, m),
  );
  if (promptPreview.length > 0) return promptPreview;
  // images mirrors persistedAttachments once rehydration finishes; before
  // that only the persisted list is populated, hence max not sum.
  const attachmentCount =
    Math.max(composer.images.length, composer.persistedAttachments.length) +
    composer.files.length +
    composer.terminalContexts.length +
    composer.previewAnnotations.length +
    composer.reviewComments.length;
  return attachmentCount === 0
    ? null
    : gt`${plural(
        { count: attachmentCount },
        {
          one: part`${{ count: attachmentCount }} attachment`,
          other: part`${{ count: attachmentCount }} attachments`,
        },
      )}`;
}

function listedDraftComposer(draftId: string | null): ComposerThreadDraftState | null {
  if (draftId === null) return null;
  const store = useComposerDraftStore.getState();
  const session = store.draftThreadsByThreadKey[draftId];
  const composer = store.draftsByThreadKey[draftId];
  return session && session.promotedTo == null && composer && composerDraftHasUserContent(composer)
    ? composer
    : null;
}

/**
 * Unsent drafts, newest first, with the project of each. The open draft is always listed and
 * keeps the content it had on arrival, so its row and jump number stay put.
 */
export function useSidebarDrafts(
  scopedProjectKeys: ReadonlySet<string> | null,
  routeDraftId: string | null,
  terminalLabels: ReadonlyMap<string, string>,
  excludedEnvironmentIds?: ReadonlySet<string>,
): {
  draftIds: readonly DraftId[];
  draftProjectKeys: readonly string[];
  routeDraftComposer: ComposerThreadDraftState | null;
} {
  const [frozenRoute, setFrozenRoute] = useState<{
    routeDraftId: string | null;
    composer: ComposerThreadDraftState | null;
  }>({ routeDraftId: null, composer: null });
  if (frozenRoute.routeDraftId !== routeDraftId) {
    setFrozenRoute({ routeDraftId, composer: listedDraftComposer(routeDraftId) });
  }
  const routeDraftComposer =
    frozenRoute.routeDraftId === routeDraftId ? frozenRoute.composer : null;
  const pendingOwners = usePendingKeyOwners();
  const draftIds = useComposerDraftStore(
    useShallow((store) => {
      const listed: [string, DraftSessionState][] = [];
      for (const [draftKey, session] of Object.entries(store.draftThreadsByThreadKey)) {
        if (session.promotedTo != null || excludedEnvironmentIds?.has(session.environmentId))
          continue;
        if (
          scopedProjectKeys !== null &&
          !scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)
        ) {
          continue;
        }
        const isListed =
          draftKey === routeDraftId ||
          pendingOwners.has(draftKey) ||
          draftTerminalLabel(session, terminalLabels) !== null ||
          composerDraftHasUserContent(store.draftsByThreadKey[draftKey]);
        if (isListed) listed.push([draftKey, session]);
      }
      listed.sort(([, left], [, right]) => right.createdAt.localeCompare(left.createdAt));
      return listed.map(([draftKey]) => DraftId.make(draftKey));
    }),
  );
  const draftProjectKeys = useComposerDraftStore(
    useShallow((store) =>
      draftIds.map((draftId) => {
        const session = store.draftThreadsByThreadKey[draftId];
        return session ? `${session.environmentId}:${session.projectId}` : "";
      }),
    ),
  );
  return { draftIds, draftProjectKeys, routeDraftComposer };
}

/** The listed drafts the query matches, with what each row says about them. */
export function useDraftMatches(props: {
  draftIds: readonly DraftId[];
  routeDraftComposer: ComposerThreadDraftState | null;
  terminalLabels: ReadonlyMap<string, string>;
  projectByKey: ReadonlyMap<string, EnvironmentProject>;
  projectDisplayNameByKey: ReadonlyMap<string, string>;
  routeDraftId: string | null;
  query?: string;
}) {
  const pendingOwners = usePendingKeyOwners();
  const gt = useGT();
  const m = useMessages();
  const draftThreadsByThreadKey = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const draftsByThreadKey = useComposerDraftStore(
    useShallow((store) =>
      Object.fromEntries(
        // The open draft shows its frozen composer, so its keystrokes need no render here.
        props.draftIds.flatMap((draftId) =>
          draftId === props.routeDraftId && props.routeDraftComposer !== null
            ? []
            : [[draftId, store.draftsByThreadKey[draftId]] as const],
        ),
      ),
    ),
  );
  const query = foldSearchQuery(props.query ?? "");
  return props.draftIds.flatMap((draftId) => {
    const session = draftThreadsByThreadKey[draftId];
    if (!session) return [];
    const composer =
      draftId === props.routeDraftId ? props.routeDraftComposer : draftsByThreadKey[draftId];
    const projectKey = `${session.environmentId}:${session.projectId}`;
    const project = props.projectByKey.get(projectKey) ?? null;
    const projectDisplayName =
      props.projectDisplayNameByKey.get(projectKey) ?? project?.title ?? null;
    const preview =
      (composer && draftPreview(composer, gt, m)) ??
      draftTerminalLabel(session, props.terminalLabels) ??
      (pendingOwners.has(draftId) ? gt`API key` : gt`New conversation`);
    if (
      query &&
      !foldSearchQuery(preview).includes(query) &&
      !foldSearchQuery(projectDisplayName ?? "").includes(query)
    ) {
      return [];
    }
    return [{ draftId, projectKey, project, projectDisplayName, preview }];
  });
}

export const SidebarDraftBlock = memo(function SidebarDraftBlock(
  props: Parameters<typeof useDraftMatches>[0] & {
    jumpLabelByDraftId: ReadonlyMap<DraftId, string> | null;
    projectIconFallbacksByKey?: ReadonlyMap<string, ReadonlyArray<EnvironmentProject>>;
    onNavigateToDraft: (draftId: DraftId) => void;
    onDraftContextMenu: (
      draftId: DraftId,
      position: { x: number; y: number },
      source: ContextMenuSource,
      custom?: boolean,
    ) => void;
    onFileDropDraft: (draftId: DraftId, files: File[]) => void;
  },
) {
  const matches = useDraftMatches(props);
  if (matches.length === 0) return null;
  return (
    <>
      {matches.map(({ projectKey, ...match }) => (
        <SidebarDraftRow
          key={match.draftId}
          {...match}
          projectIconFallbacks={props.projectIconFallbacksByKey?.get(projectKey) ?? EMPTY_PROJECTS}
          isActive={match.draftId === props.routeDraftId}
          jumpLabel={props.jumpLabelByDraftId?.get(match.draftId) ?? null}
          onNavigate={props.onNavigateToDraft}
          onDiscard={discardComposerDraft}
          onContextMenu={props.onDraftContextMenu}
          onFileDrop={props.onFileDropDraft}
        />
      ))}
      <li
        aria-hidden
        data-testid="sidebar-draft-divider"
        className="mx-2.5 my-1.5 h-px list-none bg-sidebar-border/60"
      />
    </>
  );
});
