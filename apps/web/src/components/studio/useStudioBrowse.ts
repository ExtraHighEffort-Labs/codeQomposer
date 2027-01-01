import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { versionPage } from "@t3tools/client-runtime/state/preview-version-selectors";
import {
  browsedChats,
  browsedDesigns,
  browsedPullRequests,
  newestPages,
} from "@t3tools/client-runtime/state/studio-browse";
import type {
  EnvironmentId,
  ProjectId,
  ProjectRole,
  RoleTeam,
  StudioPost,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import { previewStateAtom, setActivePreviewTab } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { designEnvironment } from "~/state/design";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { useFeatures } from "~/state/features";
import { previewVersionEnvironment } from "~/state/previewVersions";
import { openDesignVersion } from "../preview/openDesign";
import { indexPreviewVersions } from "../preview/previewVersionIndex";
import { livePage } from "../preview/saveLivePage.logic";
import { previewSessionSyncAtom } from "../preview/usePreviewSession";

export type BrowseKind = "design" | "preview" | "pull-request";

export interface BrowseItem {
  readonly key: string;
  readonly threadId: ThreadId;
  readonly tag: string;
  readonly title: string;
  /** An address reads left to right in every language. */
  readonly address: boolean;
  /** Whose chat it is in. */
  readonly from: string;
  /** Selects it in its chat's own panel. The Room then shows that panel. */
  readonly select: () => void;
}
/** The project's older chats, whose pages are read only when asked for. */
export interface EarlierChats {
  readonly count: number;
  readonly state: "unread" | "loading" | "read";
  readonly read: () => void;
}
export type StudioBrowseItems = Readonly<Record<BrowseKind, readonly BrowseItem[]>> & {
  /** Null when the project has no more chats than are read at once. */
  readonly earlier: EarlierChats | null;
};

interface Chats {
  readonly environmentId: EnvironmentId;
  readonly threads: readonly ThreadId[];
}

// One atom reads every chat, since a component cannot call a hook per chat.
const designsAtom = Atom.family((key: string) => {
  const { environmentId, threads } = JSON.parse(key) as Chats;
  return Atom.make((get) =>
    threads.flatMap((threadId) => {
      const state = get(designEnvironment.state({ environmentId, input: { threadId } }));
      return Option.match(AsyncResult.value(state), {
        onNone: () => [],
        onSome: ({ snapshots }) => [{ threadId, snapshots }],
      });
    }),
  ).pipe(Atom.withLabel("studio-browse:designs"));
});

const pagesAtom = Atom.family((key: string) => {
  const { environmentId, threads } = JSON.parse(key) as Chats;
  return Atom.make((get) =>
    threads.map((threadId) => {
      const threadKey = scopedThreadKey(scopeThreadRef(environmentId, threadId));
      get(previewSessionSyncAtom(threadKey));
      const list = get(previewVersionEnvironment.list({ environmentId, input: { threadId } }));
      return {
        threadId,
        loading: list._tag === "Initial",
        versions: Option.getOrNull(AsyncResult.value(list))?.versions ?? [],
        state: get(previewStateAtom(threadKey)),
      };
    }),
  ).pipe(Atom.withLabel("studio-browse:pages"));
});

/** The project's saved designs, pages and pull requests, each newest first. */
export function useStudioBrowse({
  environmentId,
  projectId,
  shells,
  team,
  posts,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly shells: readonly EnvironmentThreadShell[];
  readonly team: RoleTeam | null;
  readonly posts: readonly StudioPost[];
}): StudioBrowseItems {
  const gt = useGT();
  const features = useFeatures(environmentId);
  const base = useEnvironmentHttpBaseUrl(environmentId);
  const [readAll, setReadAll] = useState<ProjectId | null>(null);
  const { first, earlier } = browsedChats(shells, team, posts);
  const all = readAll === projectId;
  // An archived chat has no shell to say whether it holds a design. Few chats do, so none waits.
  const plain = new Set(shells.flatMap(({ id, design }) => (design ? [] : id)));
  const chats = useAtomValue(
    designsAtom(
      JSON.stringify({
        environmentId,
        threads: features.design ? [...first, ...earlier].filter((id) => !plain.has(id)) : [],
      } satisfies Chats),
    ),
  );
  const pages = useAtomValue(
    pagesAtom(
      JSON.stringify({
        environmentId,
        threads: all ? [...first, ...earlier] : first,
      } satisfies Chats),
    ),
  );

  const scoped = (threadId: ThreadId) => scopeThreadRef(environmentId, threadId);
  const roleOf = (threadId: ThreadId): ProjectRole | undefined => {
    const roleId = team?.bindings.find((binding) => binding.threadId === threadId)?.roleId;
    return team?.roles.find((role) => role.primaryThreadId === threadId || role.id === roleId);
  };
  const from = (threadId: ThreadId) =>
    roleOf(threadId)?.name ?? shells.find(({ id }) => id === threadId)?.title ?? "";

  const designs = features.design
    ? browsedDesigns(chats, posts).map(({ threadId, id, number, name }): BrowseItem => ({
        key: `${threadId}:${id}`,
        threadId,
        tag: `D${number}`,
        title: name ?? gt`Design D${{ number }}`,
        address: false,
        from: from(threadId),
        select: () => openDesignVersion(scoped(threadId), id),
      }))
    : [];

  const assetOrigin = base === null ? null : (URL.parse(base)?.origin ?? null);
  const live: BrowseItem[] = [];
  const saved: { readonly at: number; readonly item: BrowseItem }[] = [];
  for (const { threadId, versions, state } of pages) {
    const { liveTabs } = indexPreviewVersions(versions, state, assetOrigin);
    const openTab = (tabId: string) => () => {
      setActivePreviewTab(scoped(threadId), tabId);
      useRightPanelStore.getState().openBrowser(scoped(threadId), tabId);
    };
    // Never the whole address: its query can hold a secret.
    const address = (page: Parameters<typeof versionPage>[0]) => {
      const { origin, path } = versionPage(page);
      return (origin ?? "") + path;
    };
    const common = { threadId, address: true, from: from(threadId) };
    for (const tab of Object.keys(state.sessions)) {
      const open = liveTabs.has(tab) ? null : livePage(state, tab);
      if (!open) continue;
      live.push({
        ...common,
        key: `${threadId}:tab:${open.tabId}`,
        tag: gt({ context: "a page that is open and running" })`Live`,
        title: address(open),
        select: openTab(open.tabId),
      });
    }
    for (const version of newestPages(versions)) {
      const { id, tabId } = version;
      saved.push({
        at: Date.parse(version.createdAt),
        item: {
          ...common,
          key: `${threadId}:${id}`,
          tag: gt`V${{ number: version.version }}`,
          title: address(version),
          select:
            liveTabs.get(tabId)?.id === id
              ? openTab(tabId)
              : () =>
                  useRightPanelStore
                    .getState()
                    .openSnapshot(
                      scoped(threadId),
                      { versionId: id, version: version.version },
                      false,
                    ),
        },
      });
    }
  }

  return {
    earlier:
      earlier.length === 0
        ? null
        : {
            count: earlier.length,
            state: !all ? "unread" : pages.some(({ loading }) => loading) ? "loading" : "read",
            read: () => setReadAll(projectId),
          },
    design: designs,
    preview: [...live, ...saved.sort((a, b) => b.at - a.at).map(({ item }) => item)],
    "pull-request": browsedPullRequests(shells).map(({ key, threadId, link }): BrowseItem => ({
      key,
      threadId,
      tag: `#${link.number}`,
      title: link.snapshot?.title ?? link.repository,
      address: false,
      from: from(threadId),
      select: () =>
        useRightPanelStore.getState().openPullRequest(scoped(threadId), { ...link, projectId }),
    })),
  };
}
