import { memo, type ComponentProps, type ReactNode, type MouseEvent } from "react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { projectThreadTree } from "./projectActivity.logic";
import { useGT, plural, part, n } from "gt-react";
import {
  ArrowRightIcon,
  ArchiveIcon,
  ChevronDownIcon,
  Clock3Icon,
  EllipsisIcon,
  XIcon,
} from "lucide-react";
import type { AttentionItem } from "../../state/attention";
import { ListProblems, useListStatus } from "./SidebarAttentionBlock";
import { SidebarProjectFolderHeader, sidebarFolderRowId } from "./SidebarProjectFolderHeader";
import { PostcardEmpty } from "./PostcardEmpty";
import { SidebarStudioLink } from "../studio/SidebarStudioLink";

type Activity = "working" | "attention";

export function ProjectSelection({
  count,
  total,
  canArchive,
  canSnooze,
  onActions,
  onAll,
  onDone,
}: {
  count: number;
  total: number;
  canArchive: boolean;
  canSnooze: boolean;
  onAll: () => void;
  onDone: () => void;
  onActions: (event: MouseEvent<HTMLButtonElement>, quickAction?: "snooze" | "archive") => void;
}) {
  const gt = useGT();
  return (
    <div className="cq-postcard-selection" data-thread-selection-safe="">
      <button
        type="button"
        disabled={!total}
        onClick={onAll}
        aria-label={count && count === total ? gt`Clear selection` : gt`Select all`}
      >
        <strong aria-live="polite">{count ? gt`${{ count }} selected` : gt`Select all`}</strong>
      </button>
      <button
        type="button"
        onClick={(event) => onActions(event, "snooze")}
        aria-haspopup="dialog"
        disabled={!canSnooze}
        aria-label={gt`Snooze`}
      >
        <Clock3Icon size={16} aria-hidden />
        <span>{gt`Snooze`}</span>
      </button>
      <button
        type="button"
        onClick={(event) => onActions(event, "archive")}
        disabled={!canArchive}
        aria-label={gt`Archive`}
      >
        <ArchiveIcon size={16} aria-hidden />
        <span>{gt`Archive`}</span>
      </button>
      <button
        type="button"
        disabled={!count}
        onClick={(event) => onActions(event)}
        aria-label={gt`Actions for selection`}
        aria-haspopup="dialog"
      >
        <EllipsisIcon size={16} aria-hidden />
      </button>
      <button type="button" onClick={onDone} aria-label={gt`Done`}>
        <XIcon size={16} aria-hidden />
      </button>
    </div>
  );
}

type Family = ReturnType<typeof projectThreadTree> | null;
export type ProjectRowRenderer = (
  thread: EnvironmentThreadShell,
  family: Family,
  parent: string,
  eager: boolean,
  rowKey: string | null,
  routeKey: string | null,
) => ReactNode;
export const ProjectPostcard = memo(function ProjectPostcard({
  threads,
  family,
  rowKey,
  routeKey,
  deferredFrom,
  renderRow,
  requests,
  moreCount,
  showingAll,
  onToggleRecents,
  showStudio,
  teams,
  children,
  ...header
}: ComponentProps<typeof SidebarProjectFolderHeader> & {
  requests: readonly AttentionItem[] | undefined;
  threads: readonly EnvironmentThreadShell[];
  family: Family;
  rowKey: string | null;
  routeKey: string | null;
  deferredFrom: number;
  renderRow: ProjectRowRenderer;
  moreCount: number;
  showingAll: boolean;
  onToggleRecents: (key: string) => void;
  /** Lists the project's team chat where it has one, open or closed. */
  showStudio: boolean;
  teams: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const count = requests?.length ?? 0;
  const parent = sidebarFolderRowId(header.group.projectKey);
  const summary = !requests
    ? undefined
    : requests.every((request) => request.kind === "question")
      ? gt`${plural(
          { count },
          {
            one: part`${n} question`,
            other: part`${n} questions`,
          },
        )}`
      : requests.every((request) => request.kind === "approval")
        ? gt`${plural(
            { count },
            {
              one: part`${n} approval`,
              other: part`${n} approvals`,
            },
          )}`
        : gt`${plural(
            { count },
            {
              one: part`${n} request`,
              other: part`${n} requests`,
            },
          )}`;
  return (
    <li className="cq-postcard-panel" data-project-active={header.active || undefined}>
      <ul role="presentation">
        <SidebarProjectFolderHeader {...header} {...(summary ? { summary } : {})} />
        {showStudio && <SidebarStudioLink group={header.group} rowId={parent} />}
        {teams && (
          <li className="min-w-0 px-1.5 pt-1" data-thread-selection-safe="">
            {teams}
            {(children || threads.length > 0) && (
              <h2 className="px-2 pt-2 pb-0.5 text-xs font-semibold text-muted-foreground">{gt`Chats`}</h2>
            )}
          </li>
        )}
        {(children || threads.length > 0) && (
          <li>
            <ul className="cq-postcard-rows" role="presentation">
              {children}
              {threads.map((thread, index) =>
                renderRow(
                  thread,
                  family,
                  parent,
                  deferredFrom < 0 || index < deferredFrom,
                  rowKey,
                  routeKey,
                ),
              )}
              {moreCount > 0 && (
                <li data-thread-selection-safe="">
                  <button
                    type="button"
                    data-sidebar-row={`more:${header.group.projectKey}`}
                    data-sidebar-parent={parent}
                    aria-expanded={showingAll}
                    className="ms-5 flex min-h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground pointer-coarse:min-h-10"
                    onClick={() => onToggleRecents(header.group.projectKey)}
                  >
                    {showingAll ? gt`Show fewer` : gt`Show ${{ count: moreCount }} more`}
                    <ChevronDownIcon
                      className={showingAll ? "rotate-180" : undefined}
                      size={13}
                      aria-hidden
                    />
                  </button>
                </li>
              )}
            </ul>
          </li>
        )}
      </ul>
    </li>
  );
});

export function ProjectActivityStatus({
  filter,
  empty,
  environmentIds,
  ready,
  onAll,
}: {
  filter: Activity;
  empty: boolean;
  environmentIds: readonly string[];
  ready: boolean;
  onAll: () => void;
}) {
  const gt = useGT();
  const { checking, problems } = useListStatus(environmentIds);
  const checkingList = !ready || checking;
  const clear = !checkingList && !problems.length;
  if (!empty && clear) return null;
  return (
    <div className="cq-postcard-status" data-empty={empty || undefined}>
      {empty && clear && <PostcardEmpty kind={filter} />}
      <div role="status">
        {problems.length ? (
          <ListProblems problems={problems} />
        ) : checkingList ? (
          gt`Checking for updates…`
        ) : filter === "attention" ? (
          <>
            <strong>{gt`All caught up`}</strong>
            {gt`No questions or approvals are waiting.`}
          </>
        ) : (
          <>
            <strong>{gt`Nothing running`}</strong>
            {gt`Active threads will appear here.`}
          </>
        )}
      </div>
      {empty && (
        <button type="button" onClick={onAll}>
          {gt`Show all projects`} <ArrowRightIcon size={15} aria-hidden />
        </button>
      )}
    </div>
  );
}
