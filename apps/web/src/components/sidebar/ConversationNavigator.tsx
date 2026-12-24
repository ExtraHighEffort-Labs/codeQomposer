import {
  scopedThreadKey,
  scopeThreadRef,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { useNavigate, useParams } from "@tanstack/react-router";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  groupProjectIdsByEnvironment,
  threadSearchMatchKey,
} from "@t3tools/client-runtime/state/thread-search";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ArchiveRestoreIcon,
  CheckIcon,
  CornerDownLeftIcon,
  InboxIcon,
  MessageSquareIcon,
  PlusIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode, type RefObject } from "react";

import { openAddProject } from "../AddProjectToMachineDialog";
import { openCommandPalette } from "../../commandPaletteBus";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useStableCallback } from "../../hooks/useStableCallback";
import { NavigatorIndex } from "./NavigatorIndex";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useThreadActions } from "../../hooks/useThreadActions";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { searchWords } from "@t3tools/shared/searchRanking";
import { normalizeSearchText } from "../../lib/utils";
import { projectKeyToPath, type SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../../state/environments";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { resolveThreadRouteRef, buildThreadRouteParams } from "../../threadRoutes";
import { useDelegatedUnderParent, useQuietThreadShells } from "../../state/entities";
import { useThreadSearch } from "../../state/queries";
import { ProjectFavicon } from "../ProjectFavicon";
import { RelativeTime } from "../RelativeTime";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { findForMessageMatch, openThreadFindOnQuery } from "../chat/threadFindStore";
import { openWorkTarget } from "../project/openWorkTarget";
import { Command, CommandInput, CommandItem, CommandList } from "../ui/command";
import { conversationNavigator } from "./conversationNavigatorState";
import { useSidebar } from "../ui/sidebar";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { toastManager } from "../ui/toast";
import {
  ListProblems,
  useAttentionItems,
  useItemText,
  useListStatus,
} from "./SidebarAttentionBlock";

type Section = "all" | "attention" | "archived";
const PAGE_SIZE = 40;

export function ConversationNavigator({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog handle={conversationNavigator} onOpenChange={onOpenChange}>
      {({ payload }) => (
        <DialogPopup
          className="max-w-[61rem]"
          initialFocus={input}
          bottomStickOnMobile={false}
          data-conversation-navigator=""
          finalFocus={() => {
            if (!payload) return true;
            if (payload.isConnected && !payload.closest("[inert]")) return payload;
            // Crossing the phone breakpoint replaces the rail and its button.
            return (
              document.querySelector<HTMLElement>("[data-conversations-trigger]:not([inert] *)") ??
              true
            );
          }}
        >
          <NavigatorContent input={input} />
        </DialogPopup>
      )}
    </Dialog>
  );
}

function NavigatorContent({ input }: { input: RefObject<HTMLInputElement | null> }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { setOpenMobile } = useSidebar();
  const threads = useQuietThreadShells();
  const connected = useConnectedEnvironmentIds();
  const groups = useSidebarProjectGroups();
  const projects = pickableProjectGroups(groups);
  const projectNames = new Map(
    groups.flatMap((group) =>
      group.memberProjectRefs.map(
        (ref) => [ref.environmentId + ":" + ref.projectId, group.displayName] as const,
      ),
    ),
  );
  const environments = new Map(
    useEnvironmentIdentities().map((env) => [env.environmentId, env.label]),
  );
  const current = resolveThreadRouteRef(useParams({ strict: false }));
  const currentKey = current ? scopedThreadKey(current) : null;
  const { unarchiveThread } = useThreadActions();
  const handleNewThread = useNewThreadHandler();
  const [scope, setScope] = useState<string | null>(null);
  const selected = projects.find((project) => project.projectKey === scope);
  const members = selected
    ? new Set(selected.memberProjectRefs.map((ref) => ref.environmentId + ":" + ref.projectId))
    : null;
  const includes = (env: EnvironmentId, projectId: string) =>
    members === null || members.has(env + ":" + projectId);
  const close = () => {
    conversationNavigator.close();
    setOpenMobile(false);
  };
  const openThread = (ref: ScopedThreadRef) => {
    close();
    useThreadSelectionStore.getState().clearSelection();
    return navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };
  const openProject = (project: SidebarProjectSnapshot) => {
    close();
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey: projectKeyToPath(project.projectKey) },
    });
  };
  const [query, setQuery] = useState("");
  const [section, setSection] = useState<Section>("all");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [restoring, setRestoring] = useState<string | null>(null);
  const delegated = useDelegatedUnderParent();
  const attention = useAttentionItems(threads).filter((item) =>
    includes(item.thread.environmentId, item.thread.projectId),
  );
  const waiting = new Set(
    attention.map((item) =>
      scopedThreadKey(scopeThreadRef(item.thread.environmentId, item.thread.id)),
    ),
  );
  const describe = useItemText();
  const scopedIds = selected
    ? [...new Set(selected.memberProjectRefs.map((ref) => ref.environmentId))]
    : [...environments.keys()];
  const { checking, problems } = useListStatus(scopedIds);
  const archive = useArchivedThreadSnapshots(section === "archived" ? scopedIds : []);
  const search = useThreadSearch(
    selected ? connected.filter((id) => scopedIds.includes(id)) : connected,
    section === "all" ? query : "",
    selected
      ? { projectIdsByEnvironment: groupProjectIdsByEnvironment(selected.memberProjectRefs) }
      : {},
  );
  const words = searchWords(query);
  const matches = (label: string) => {
    const text = normalizeSearchText(label);
    return words.every((word) => text.includes(word));
  };
  const projectLabel = (
    thread: { environmentId: EnvironmentId; projectId: string },
    fallback?: string,
  ) => {
    const name = projectNames.get(thread.environmentId + ":" + thread.projectId) ?? fallback;
    const environment = environments.size > 1 ? environments.get(thread.environmentId) : null;
    return [name, environment].filter(Boolean).join(" · ");
  };
  const restore = useStableCallback(async (ref: ScopedThreadRef) => {
    if (restoring) return;
    setRestoring(scopedThreadKey(ref));
    const result = await unarchiveThread(ref).finally(() => setRestoring(null));
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        toastManager.add({ type: "error", title: gt`Could not restore conversation` });
      return;
    }
    if (input.current?.isConnected && conversationNavigator.isOpen) {
      void openThread(ref);
    }
  });
  const rows: ReactNode[] = [];
  let count = 0;
  const add = (render: () => ReactNode) => {
    if (count < limit) rows.push(render());
    count += 1;
  };
  const row = (
    key: string,
    icon: ReactNode,
    title: string,
    detail: string,
    trailing: ReactNode,
    onClick: () => void,
  ) => (
    <CommandItem key={key} value={key} onClick={onClick} disabled={restoring !== null}>
      <span className="cq-nav-result" aria-current={key === currentKey ? "page" : undefined}>
        <span className="cq-nav-symbol">{icon}</span>
        <span className="cq-nav-text">
          <b>{title || gt`Untitled thread`}</b>
          <span>{detail}</span>
        </span>
        {key === currentKey ? <CheckIcon aria-hidden /> : trailing}
      </span>
    </CommandItem>
  );
  if (!selected && section === "all" && query.trim()) {
    for (const project of projects) {
      if (!matches(project.displayName)) continue;
      add(() =>
        row(
          "project:" + project.projectKey,
          <ProjectFavicon project={project} className="size-5" />,
          project.displayName,
          project.workspaceRoot,
          null,
          () => openProject(project),
        ),
      );
    }
  }
  if (section === "all") {
    const byKey = new Map(search.matches.map((match) => [threadSearchMatchKey(match), match]));
    const visible = filterVisibleThreadListThreads(threads, {
      scopedProjectKeys: members,
      delegatedUnderParent: delegated,
    });
    for (const thread of visible.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
      const ref = scopeThreadRef(thread.environmentId, thread.id);
      const project = projectLabel(thread);
      const match = matches(thread.title + " " + project)
        ? null
        : byKey.get(threadSearchMatchKey(ref));
      if (match === undefined) continue;
      const key = scopedThreadKey(ref);
      add(() =>
        row(
          key,
          waiting.has(key) ? <InboxIcon aria-hidden /> : <MessageSquareIcon aria-hidden />,
          thread.title,
          match ? project + " · " + match.snippet : project,
          waiting.has(key) ? (
            <span className="cq-nav-waiting">{gt`Needs you`}</span>
          ) : isThreadWorking(thread) ? (
            gt`Working`
          ) : (
            <RelativeTime timestamp={thread.updatedAt} />
          ),
          () => {
            void openWorkTarget(thread, openThread);
            if (match) openThreadFindOnQuery(key, findForMessageMatch(match, search.query));
          },
        ),
      );
    }
  } else if (section === "attention") {
    for (const item of attention) {
      const project = projectLabel(item.thread);
      const { reason, icon } = describe(item);
      if (!matches(item.thread.title + " " + reason + " " + project)) continue;
      add(() =>
        row(item.key, icon, item.thread.title, project + " · " + reason, null, () => {
          void openWorkTarget(item.thread, openThread);
        }),
      );
    }
  } else if (section === "archived") {
    const archived = archive.snapshots.flatMap(({ environmentId, snapshot }) => {
      const archivedProjects = new Map(
        snapshot.projects.map((project) => [project.id, project.title]),
      );
      return snapshot.threads.map((thread) => ({
        thread,
        environmentId,
        project: projectLabel(
          { environmentId, projectId: thread.projectId },
          archivedProjects.get(thread.projectId),
        ),
      }));
    });
    for (const { thread, environmentId, project } of archived.toSorted(
      (a, b) =>
        (b.thread.archivedAt ?? b.thread.createdAt).epochMilliseconds -
        (a.thread.archivedAt ?? a.thread.createdAt).epochMilliseconds,
    )) {
      if (!includes(environmentId, thread.projectId) || !matches(thread.title + " " + project))
        continue;
      const ref = scopeThreadRef(environmentId, thread.id);
      add(() =>
        row(
          scopedThreadKey(ref),
          <ArchiveRestoreIcon aria-hidden />,
          thread.title,
          project,
          restoring === scopedThreadKey(ref)
            ? gt`Working`
            : gt({ context: "verb, brings an archived conversation back" })`Restore`,
          () => void restore(ref),
        ),
      );
    }
  }

  const tabs: [Section, string][] = [
    ["all", gt`All`],
    ["attention", gt`Needs you`],
    ["archived", gt`Archived`],
  ];
  const newLabel = selected
    ? gt`New thread in ${{ project: selected.displayName }}`
    : gt`New conversation`;
  const status =
    section === "archived" && archive.error ? (
      <div role="alert">
        {gt`Some archived conversations could not be loaded. ${{ reason: archive.error }}`}
        <Button variant="ghost" size="sm" onClick={archive.refresh}>
          {gt`Try again`}
        </Button>
      </div>
    ) : section === "attention" && problems.length ? (
      <ListProblems problems={problems} />
    ) : section === "attention" && checking ? (
      gt`Connecting…`
    ) : section === "archived" && archive.isLoading ? (
      <T>Loading archived conversations</T>
    ) : section === "all" && search.failed ? (
      gt`Couldn't search thread messages`
    ) : section === "all" && search.isPending && !count ? (
      gt`Loading…`
    ) : count ? null : query.trim() ? (
      gt`No results found.`
    ) : section === "attention" ? (
      gt`Nothing needs you right now.`
    ) : section === "archived" ? (
      gt`No archived conversations`
    ) : selected ? (
      gt`No conversations in ${{ project: selected.displayName }} yet`
    ) : (
      gt`No conversations yet`
    );
  const searchLabel = gt`Search threads or projects...`;
  return (
    <div className="cq-conversation-nav">
      <NavigatorIndex
        projects={projects}
        selected={selected}
        onSelect={(key) => {
          setScope(key);
          setLimit(PAGE_SIZE);
          input.current?.focus({ preventScroll: true });
        }}
        onOverview={openProject}
        onAdd={() => {
          close();
          openAddProject();
        }}
      />
      <div className="cq-index-work">
        <div className="cq-index-title">
          <DialogTitle>{gt`Conversations`}</DialogTitle>
          <button
            type="button"
            className="cq-index-new"
            aria-label={newLabel}
            onClick={() => {
              close();
              if (selected)
                void handleNewThread(scopeProjectRef(selected.environmentId, selected.id));
              else openCommandPalette({ open: "new-thread-in" });
            }}
          >
            <PlusIcon aria-hidden />
            <span>{gt`New thread`}</span>
          </button>
        </div>
        <Command
          mode="none"
          value={query}
          onValueChange={(value) => {
            setLimit(PAGE_SIZE);
            setQuery(value);
          }}
          aria-label={searchLabel}
        >
          <div className="cq-nav-query">
            <CommandInput ref={input} placeholder={searchLabel} aria-label={searchLabel} />
            <span className="cq-nav-keys" aria-hidden>
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              <Kbd>
                <CornerDownLeftIcon />
              </Kbd>
            </span>
          </div>
          <div className="cq-nav-tabs">
            <div>
              {tabs.map(([id, label]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={section === id}
                  onClick={() => {
                    setSection(id);
                    setLimit(PAGE_SIZE);
                    input.current?.focus();
                  }}
                >
                  {label}
                  {id === "attention" && attention.length > 0 && <b>{attention.length}</b>}
                </button>
              ))}
            </div>
          </div>
          {status && (
            <div className="cq-nav-status" role="status" data-empty={count === 0 ? "" : undefined}>
              {count === 0 && <InboxIcon aria-hidden />}
              {status}
            </div>
          )}
          <CommandList key={JSON.stringify([section, scope])} className="max-h-full">
            {rows}
            {count > limit && (
              <CommandItem value="more" onClick={() => setLimit(limit + PAGE_SIZE)}>
                {gt`Show more`}
              </CommandItem>
            )}
          </CommandList>
        </Command>
      </div>
    </div>
  );
}
