import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { isAtomCommandInterrupted, settlePromise } from "@t3tools/client-runtime/state/runtime";
import {
  makeArchivedThreadsEnvironmentKey,
  totalArchivedThreads,
} from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useGT, plural, part } from "gt-react";
import { ArchiveIcon, ArrowRightIcon, ChevronDownIcon, EllipsisIcon } from "lucide-react";
import { useRef, useState, type MouseEvent } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActions } from "../../hooks/useThreadActions";
import {
  useArchivedThreadCounts,
  useArchivedThreadSnapshots,
} from "../../lib/archivedThreadsState";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useAnyEnvironmentHiding, useServerConfigs } from "../../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../../state/environments";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { RelativeTime } from "../RelativeTime";
import { Dialog, DialogPopup } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { useConversationActions } from "./ConversationActions";
import { archiveDrawerCount, archivedConversationRows } from "./ConversationArchive.logic";
import { ConversationFacts } from "./ConversationDetails";
import { ProjectSymbol } from "./ProjectSymbol";

const PAGE_SIZE = 20;

export function useConversationArchive({
  expanded,
  scopedProjectKeys,
  query,
  projectGroups,
  excludedEnvironmentIds,
}: {
  expanded: boolean;
  scopedProjectKeys: ReadonlySet<string> | null;
  query: string;
  projectGroups: readonly SidebarProjectSnapshot[];
  excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
}) {
  const environments = useEnvironmentIdentities();
  const enabledIds = new Set(
    enabledEnvironmentIds(useAtomValue(environmentCatalog.catalogValueAtom)),
  );
  const selected = scopedProjectKeys
    ? new Set(
        projectGroups.flatMap((group) =>
          group.memberProjectRefs
            .filter((ref) => scopedProjectKeys.has(`${ref.environmentId}:${ref.projectId}`))
            .map((ref) => ref.environmentId),
        ),
      )
    : null;
  const ids = environments
    .map((entry) => entry.environmentId)
    .filter(
      (id) =>
        enabledIds.has(id) && !excludedEnvironmentIds.has(id) && (!selected || selected.has(id)),
    );
  const scope = makeArchivedThreadsEnvironmentKey(ids);
  // The rows load only after opening or searching, then the shared cache stays warm.
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const searching = query.trim().length > 0;
  const requested = expanded || searching;
  if (requested && loadedScope !== scope) setLoadedScope(scope);
  const enabled = requested || scope === loadedScope;
  const { snapshots, error, isLoading, refresh } = useArchivedThreadSnapshots(enabled ? ids : []);
  const rows = snapshots.length
    ? archivedConversationRows({
        snapshots,
        scopedProjectKeys,
        projectNames: new Map(
          projectGroups.flatMap((group) =>
            group.memberProjectRefs.map(
              (ref) => [`${ref.environmentId}:${ref.projectId}`, group.displayName] as const,
            ),
          ),
        ),
        environments: new Map(environments.map((entry) => [entry.environmentId, entry.label])),
        query,
      })
    : [];
  const connected = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  const hiding = useAnyEnvironmentHiding();
  const online = ids.every((id) => connected.includes(id));
  // The server's counts include threads a tag filter hides.
  const countable =
    online &&
    !hiding &&
    ids.every((id) => configs.get(id)?.environment.capabilities.archivedThreadCounts === true);
  const counts = useArchivedThreadCounts(countable ? ids : []);
  const total = countable
    ? totalArchivedThreads({ environmentIds: ids, counts, scopedProjectKeys })
    : null;
  return {
    rows,
    error,
    isLoading,
    refresh,
    count: archiveDrawerCount({
      online,
      requested,
      complete: !error && snapshots.length === ids.length,
      listed: rows.length,
      total,
    }),
    loaded: enabled,
    multipleEnvironments: ids.length > 1,
  };
}

type Archive = ReturnType<typeof useConversationArchive>;
type ArchiveRow = Archive["rows"][number];
type ArchiveAction = "restore" | "delete";

function ArchiveSymbol({ row, size = 19 }: { row: ArchiveRow; size?: number }) {
  return row.project ? (
    <ProjectSymbol project={row.project} size={size} />
  ) : (
    <ArchiveIcon aria-hidden size={size} />
  );
}

function ArchivedConversationDetails({
  row,
  busy,
  restore,
}: {
  row: ArchiveRow;
  busy: boolean;
  restore: () => void;
}) {
  const gt = useGT();
  const { thread, ref, project } = row;
  const canOperate = useEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope);
  return (
    <DialogPopup bottomStickOnMobile={false} className="max-w-[25.625rem]">
      <div className="cq-conversation-details">
        <ConversationFacts
          thread={thread}
          project={project ?? null}
          environmentId={ref.environmentId}
          subtitle={[row.name, row.environment].filter(Boolean).join(" · ")}
          icon={<ArchiveSymbol row={row} size={28} />}
        >
          <dt>{gt`Archived`}</dt>
          <dd>
            <RelativeTime timestamp={DateTime.formatIso(row.date)} />
          </dd>
        </ConversationFacts>
        {!canOperate && <p role="status">{gt`This connection cannot change threads.`}</p>}
        <button type="button" disabled={busy || !canOperate} onClick={restore}>
          {busy ? gt`Working` : gt`Restore conversation`}
          <ArrowRightIcon size={15} aria-hidden />
        </button>
      </div>
    </DialogPopup>
  );
}

export function ConversationArchive({
  archive,
  onRestore,
}: {
  archive: Archive;
  onRestore: (ref: ScopedThreadRef) => void | Promise<unknown>;
}) {
  const gt = useGT();
  const router = useRouter();
  const { showActions, actionsDialog } = useConversationActions();
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const [selected, setSelected] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [pending, setPending] = useState<string | null>(null);
  const busy = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const inspected = selected ? archive.rows.find((row) => row.key === selected) : null;
  const act = useStableCallback(async (key: string, action: ArchiveAction) => {
    // An open menu can outlive its row, permission or project scope.
    const row = archive.rows.find((item) => item.key === key);
    if (!root.current || busy.current || !row) return;
    if (!readEnvironmentScope(row.ref.environmentId, AuthOrchestrationOperateScope)) {
      toastManager.add({ type: "error", title: gt`This connection cannot change threads.` });
      return;
    }
    const href = router.state.location.href;
    busy.current = true;
    setPending(key);
    const updateArchive = async () => {
      const outcome = await settlePromise(async () =>
        action === "restore"
          ? unarchiveThread(row.ref)
          : confirmAndDeleteThread(row.ref, row.thread.title || gt`Untitled thread`),
      );
      const result = outcome._tag === "Failure" ? outcome : outcome.value;
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          toastManager.add({
            type: "error",
            title:
              action === "restore"
                ? gt`Could not restore conversation`
                : gt`Could not delete conversation`,
          });
        }
        return;
      }
      if (action === "restore" && root.current && router.state.location.href === href) {
        setSelected(null);
        const navigation = await settlePromise(async () => onRestore(row.ref));
        if (navigation._tag === "Failure" && !isAtomCommandInterrupted(navigation)) {
          toastManager.add({
            type: "error",
            title: gt`Conversation restored, but navigation failed`,
          });
        }
      }
    };
    return updateArchive().finally(() => {
      busy.current = false;
      setPending(null);
    });
  });
  const menu = async (event: MouseEvent<HTMLElement>, row: ArchiveRow) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy.current) return;
    const disabled = !readEnvironmentScope(row.ref.environmentId, AuthOrchestrationOperateScope);
    const trigger = event.currentTarget.getBoundingClientRect();
    const position =
      event.type === "click"
        ? { x: trigger.right, y: trigger.top }
        : { x: event.clientX, y: event.clientY };
    const clicked = await showActions(
      [
        { id: "restore", label: gt`Restore conversation`, disabled },
        { id: "thread-details", label: gt`Thread details` },
        {
          id: "delete",
          label: gt({ context: "verb, deletes a thread" })`Delete`,
          destructive: true,
          disabled,
          separatorBefore: true,
        },
      ],
      position,
      {
        kind: "thread",
        title: row.thread.title || gt`Untitled thread`,
        subtitle: [row.name, row.environment].filter(Boolean).join(" · "),
        icon: <ArchiveSymbol row={row} size={28} />,
      },
    );
    if (clicked === "thread-details") setSelected(row.key);
    else if (clicked === "restore" || clicked === "delete") void act(row.key, clicked);
  };
  const remaining = archive.rows.length - limit;
  return (
    <div ref={root} className="cq-archive">
      {archive.error && (
        <div role="alert" className="cq-archive-status">
          {gt`Could not load archived conversations`}
          <button type="button" onClick={archive.refresh}>
            {gt`Try again`}
          </button>
        </div>
      )}
      {!archive.error && !archive.rows.length && (
        <p role="status" className="cq-archive-status">
          {archive.isLoading ? gt`Loading archived conversations` : gt`No archived conversations`}
        </p>
      )}
      <ul>
        {archive.rows.slice(0, limit).map((row) => {
          const rowId = "archive:" + row.key;
          const title = row.thread.title || gt`Untitled thread`;
          const timestamp = DateTime.formatIso(row.date);
          const label = archive.multipleEnvironments
            ? [row.name, row.environment].filter(Boolean).join(" · ")
            : row.name || row.environment;
          return (
            <li
              key={row.key}
              className="cq-thread-item relative list-none"
              data-drawer=""
              onContextMenu={(event) => void menu(event, row)}
            >
              <button
                type="button"
                className="cq-thread-row flex w-full min-w-0 items-center text-start"
                data-sidebar-row={rowId}
                data-sidebar-parent="shelf:archive"
                aria-haspopup="dialog"
                onClick={() => setSelected(row.key)}
              >
                <span className="cq-thread-marker">
                  <ArchiveSymbol row={row} />
                </span>
                <span className="cq-thread-copy flex min-w-0 flex-1 flex-col">
                  <span className="cq-thread-title truncate">{title}</span>
                  <span className="cq-thread-subtitle truncate">{label}</span>
                </span>
                <time className="cq-thread-end" dateTime={timestamp}>
                  {pending === row.key ? gt`Working` : <RelativeTime timestamp={timestamp} />}
                </time>
              </button>
              <div className="cq-thread-tools">
                <button
                  type="button"
                  className="cq-thread-more"
                  data-sidebar-action-for={rowId}
                  aria-label={gt`Actions for ${{ title }}`}
                  aria-haspopup="dialog"
                  disabled={pending !== null}
                  onClick={(event) => void menu(event, row)}
                >
                  <EllipsisIcon size={17} aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {remaining > 0 && (
        <button
          type="button"
          data-sidebar-row="archive:more"
          data-sidebar-parent="shelf:archive"
          className="cq-archive-more"
          onClick={() => setLimit((count) => count + PAGE_SIZE)}
        >
          <ChevronDownIcon aria-hidden size={15} />
          {gt`${plural(
            { count: Math.min(remaining, PAGE_SIZE) },
            {
              one: part`Show ${{ count: Math.min(remaining, PAGE_SIZE) }} more`,
              other: part`Show ${{ count: Math.min(remaining, PAGE_SIZE) }} more`,
            },
          )}`}
        </button>
      )}
      {actionsDialog}
      <Dialog
        open={!!inspected}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        {inspected && (
          <ArchivedConversationDetails
            row={inspected}
            busy={pending !== null}
            restore={() => void act(inspected.key, "restore")}
          />
        )}
      </Dialog>
    </div>
  );
}
