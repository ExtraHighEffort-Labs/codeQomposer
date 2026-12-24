import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { type AnyRouter, useLocation, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { create } from "zustand";
import { dispatchCommandPalette, useCommandPaletteStore } from "../commandPaletteStore";
import { isThreadRoutePathname, resolveThreadRouteRef } from "../threadRoutes";
import { openThreadFindOnQuery, type PendingThreadFind } from "./chat/threadFindStore";

export type QuickTab = "all" | "projects" | "chats" | "messages" | "commands";
export interface QuickSearchState {
  readonly query: string;
  readonly tab: QuickTab;
  readonly machine: EnvironmentId | null;
  readonly selected: string;
  readonly scroll: number;
  readonly selection?: readonly [number, number];
  readonly newestFirst: boolean;
  readonly last?: { readonly title: string; readonly time: string; readonly message: boolean };
}

type SearchVisit = {
  readonly search: QuickSearchState;
  readonly source: string;
  readonly destination: string;
  readonly sourceIndex: number;
} & (
  | { readonly thread: ScopedThreadRef; readonly find?: PendingThreadFind }
  | { readonly thread: null }
);
const usePaletteVisit = create<SearchVisit | null>(() => null);

export function useSearchVisit() {
  const visit = usePaletteVisit();
  const key = useLocation({ select: (location) => location.state.__TSR_key ?? location.href });
  return visit?.thread && visit.destination === key ? visit : null;
}

export function historyKey(router: AnyRouter) {
  const location = router.history.location;
  return location.state.__TSR_key ?? location.href;
}

export function rememberSearch(visit: SearchVisit) {
  usePaletteVisit.setState(visit, true);
}

function restore(search: QuickSearchState) {
  dispatchCommandPalette({ _tag: "RestoreResults", search });
}

export function backToSearch(router: AnyRouter) {
  const visit = usePaletteVisit.getState();
  if (
    !visit ||
    useCommandPaletteStore.getState().open ||
    historyKey(router) !== visit.destination ||
    (visit.thread && !isThreadRoutePathname(router.state.location.pathname, visit.thread))
  )
    return false;
  if (visit.destination === visit.source) restore(visit.search);
  else router.history.back();
  return true;
}

export function messageLink(entryId: string, query: string, occurrence: number) {
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = new URLSearchParams({
    message: entryId,
    find: query,
    occurrence: String(occurrence),
  }).toString();
  return url.toString();
}

function readMessageLink(hash: string): PendingThreadFind | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const entryId = params.get("message");
  const query = params.get("find");
  const occurrence = Number(params.get("occurrence") ?? 0);
  return entryId &&
    entryId.length <= 1024 &&
    query?.trim() &&
    query.length <= 200 &&
    Number.isSafeInteger(occurrence) &&
    occurrence >= 0 &&
    occurrence < 1_000_000
    ? { query, start: { entryId, occurrence } }
    : null;
}

// Only the two history entries on either side of a search share its transient state.
// The query never goes in a route, storage or a server request for the destination.
export function useQuickPaletteHistory() {
  const router = useRouter();
  const hash = useLocation({ select: (location) => location.hash });
  const pathname = useLocation({ select: (location) => location.pathname });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens a shared message link when the router commits it
  useEffect(() => {
    if (!hash) return;
    const find = readMessageLink(hash);
    const ref = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    if (find && ref && isThreadRoutePathname(pathname, ref))
      openThreadFindOnQuery(scopedThreadKey(ref), find);
  }, [hash, pathname, router]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replays browser Back and Forward for the current visit, including native back buttons
  useEffect(() => {
    const unsubscribe = router.history.subscribe(({ action }) => {
      const visit = usePaletteVisit.getState();
      if (!visit) return;
      const key = historyKey(router);
      const index = router.history.location.state.__TSR_index;
      if ((action.type === "BACK" || action.type === "GO") && key === visit.source) {
        restore(visit.search);
      } else if (action.type === "FORWARD" && key === visit.destination) {
        dispatchCommandPalette({ _tag: "SetOpen", open: false });
        if (visit.thread && visit.find)
          openThreadFindOnQuery(scopedThreadKey(visit.thread), visit.find);
      } else if (key !== visit.destination && index <= visit.sourceIndex + 1) {
        usePaletteVisit.setState(null, true);
      }
    });
    return () => {
      unsubscribe();
      usePaletteVisit.setState(null, true);
    };
  }, [router]);
}
