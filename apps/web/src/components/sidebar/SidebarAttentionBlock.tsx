import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT, plural, part, n } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useInboxReminders } from "./InboxReminders";
import { inboxItemKey } from "./InboxReminders.logic";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import { awaitingFirstConnection, type AttentionItem } from "../../state/attention";
import { useEnvironments } from "../../state/environments";
import { useUiStateStore } from "../../uiStateStore";
import { PlanStateGlyph, type PlanState } from "../chat/PlanStateGlyph";
import { openWorkTarget } from "../project/openWorkTarget";
import { sidebarAttention } from "./projectActivity.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const SHOWN = 5;

const useAttentionBlock = create<{ collapsed: boolean; toggle(): void }>()(
  persist(
    (set) => ({
      collapsed: false,
      toggle: () => set((state) => ({ collapsed: !state.collapsed })),
    }),
    {
      name: "codeqomposer:attention-block:v1",
      storage: createJSONStorage(() => {
        const storage = resolveStorage(
          typeof window !== "undefined" ? window.localStorage : undefined,
        );
        return {
          ...storage,
          getItem: (key: string) =>
            storage.getItem(key) ?? storage.getItem("myharness:attention-block:v1"),
        };
      }),
      partialize: ({ collapsed }) => ({ collapsed }),
    },
  ),
);

function openAttentionItem(
  item: AttentionItem,
  navigateToThread: (ref: ScopedThreadRef) => unknown,
) {
  void openWorkTarget(item.thread, navigateToThread);
}

const UNREACHABLE = new Set(["offline", "reconnecting", "error", "unsupported"]);

export function useListStatus(environmentIds: ReadonlyArray<string>): {
  checking: boolean;
  problems: ReadonlyArray<string>;
} {
  const gt = useGT();
  const { isReady, environments } = useEnvironments();
  const known = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const offline: string[] = [];
  let checking = false;
  for (const environmentId of environmentIds) {
    const environment = known.get(environmentId as EnvironmentId);
    if (environment && UNREACHABLE.has(environment.connection.phase)) {
      offline.push(environment.label);
      continue;
    }
    if (awaitingFirstConnection(isReady, environment?.connection.phase)) checking = true;
  }
  const problems: string[] = [];
  if (offline.length > 0) {
    problems.push(
      offline.length === 1
        ? gt`${{ server: offline[0]! }} is offline. Its items may be out of date.`
        : gt`${{ count: offline.length }} servers are offline. Their items may be out of date.`,
    );
  }
  return { checking, problems };
}

export function ListProblems({ problems }: { problems: ReadonlyArray<string> }) {
  return problems.map((problem) => (
    <span key={problem} className="block">
      {problem}
    </span>
  ));
}

/** The part of an attention item its sentence is written from. */
export interface AttentionSubject {
  readonly kind: AttentionItem["kind"];
}

export function useAttentionSentence() {
  const gt = useGT();
  return (item: AttentionSubject): { state: PlanState; tone: string; reason: string } => {
    switch (item.kind) {
      case "approval":
        return { state: "needsReview", tone: "you", reason: gt`Waiting for your approval` };
      case "question":
        return { state: "needsReview", tone: "you", reason: gt`Waiting for your answer` };
      case "request":
        return { state: "needsReview", tone: "you", reason: gt`A guest message waits for you` };
      case "failed":
        return { state: "failed", tone: "stopped", reason: gt`Stopped with an error` };
      case "limited":
        return { state: "paused", tone: "stopped", reason: gt`Stopped at a usage limit` };
    }
  };
}

export function useItemText() {
  const sentence = useAttentionSentence();
  return (item: AttentionItem): { icon: ReactNode; tone: string; reason: string } => {
    const { state, tone, reason } = sentence(item);
    return { icon: <PlanStateGlyph state={state} />, tone, reason };
  };
}

/** Everything that waits for you, over every project the sidebar lists. */
export function useAttentionItems(threads: ReadonlyArray<EnvironmentThreadShell>) {
  return useUiStateStore(
    useShallow((state) => sidebarAttention(threads, state.threadLastVisitedAtById)),
  );
}

export function usePendingDecisionCount(threads: readonly EnvironmentThreadShell[]) {
  const items = sidebarAttention(threads);
  const reminders = useInboxReminders();
  return pendingDecisions(items, reminders.until).count;
}

export function pendingDecisions(
  items: readonly AttentionItem[],
  until: (key: string) => string | null,
) {
  const pending = new Set<string>();
  const decisions: AttentionItem[] = [];
  let count = 0;
  for (const item of items) {
    if (item.kind === "failed" || item.kind === "limited") continue;
    const before = count;
    for (const request of item.requests ?? [item]) {
      const key = inboxItemKey(request);
      if (pending.has(key) || until(key)) continue;
      pending.add(key);
      count += request.kind === "request" ? (request.thread.pendingGuestMessageCount ?? 0) : 1;
    }
    if (count > before) decisions.push(item);
  }
  return { count, items: decisions };
}

const HEADING_ID = "sidebar-attention-heading";

/**
 * At the top of the sidebar, above the project folders: everything in every project that waits for
 * you, each opening the exact conversation it is about.
 */
export function SidebarAttentionBlock(props: {
  threads: ReadonlyArray<EnvironmentThreadShell>;
  projectDisplayNameByKey: ReadonlyMap<string, string>;
  activeThreadKey: string | null;
  onNavigateToThread: (ref: ScopedThreadRef) => unknown;
}) {
  const gt = useGT();
  const sentence = useAttentionSentence();
  const items = useAttentionItems(props.threads);
  const collapsed = useAttentionBlock((state) => state.collapsed);
  const [showAll, setShowAll] = useState(false);
  const environmentIds = [
    ...new Set(props.threads.map((thread) => thread.environmentId)),
  ].toSorted();
  const { checking, problems } = useListStatus(environmentIds);
  const stale = problems.length > 0;
  const shown = showAll ? items : items.slice(0, SHOWN);
  if (items.length === 0) {
    // Someone with no conversations yet has nothing to be told about.
    if (props.threads.length === 0) return null;
    return (
      <li className="mh-attention list-none" data-empty>
        <p className="mh-attention-quiet" role="status" data-stale={stale ? "" : undefined}>
          {stale ? (
            <ListProblems problems={problems} />
          ) : checking ? (
            gt`Checking what needs you…`
          ) : (
            gt`Nothing needs you right now.`
          )}
        </p>
      </li>
    );
  }
  return (
    <li className="mh-attention list-none" aria-labelledby={HEADING_ID}>
      <button
        type="button"
        className="mh-attention-head"
        data-sidebar-row="attention"
        aria-expanded={!collapsed}
        aria-label={gt`Needs you: ${plural(
          { count: items.length },
          {
            one: part`${n} item`,
            other: part`${n} items`,
          },
        )}`}
        onClick={() => useAttentionBlock.getState().toggle()}
      >
        <span id={HEADING_ID}>{gt`Needs you`}</span>
        <ChevronDownIcon aria-hidden data-collapsed={collapsed || undefined} />
        <span className="mh-attention-count">{items.length}</span>
      </button>
      {stale || checking ? (
        <p className="mh-attention-status" role="status" data-stale={stale ? "" : undefined}>
          {stale ? <ListProblems problems={problems} /> : gt`Connecting…`}
        </p>
      ) : null}
      {collapsed ? null : (
        <ul className="mh-attention-list" aria-labelledby={HEADING_ID}>
          {shown.map((item) => {
            const { state, tone, reason } = sentence(item);
            const threadKey = scopedThreadKey(
              scopeThreadRef(item.thread.environmentId, item.thread.id),
            );
            const project =
              props.projectDisplayNameByKey.get(
                `${item.thread.environmentId}:${item.thread.projectId}`,
              ) ?? null;
            return (
              <li key={item.key}>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        className="mh-attention-row"
                        data-sidebar-row={`attention:${item.key}`}
                        data-sidebar-parent="attention"
                        data-tone={tone}
                        data-kind={item.kind}
                        aria-current={threadKey === props.activeThreadKey ? "page" : undefined}
                        aria-label={
                          project
                            ? gt`${{ reason }}. ${{ thread: item.thread.title }}, in ${{ project }}`
                            : gt`${{ reason }}. ${{ thread: item.thread.title }}`
                        }
                        onClick={() => openAttentionItem(item, props.onNavigateToThread)}
                      />
                    }
                  >
                    <span className="mh-attention-glyph" aria-hidden>
                      <PlanStateGlyph state={state} />
                    </span>
                    <span className="mh-attention-text">
                      <span className="mh-attention-reason">{reason}</span>
                      <span className="mh-attention-where">
                        <span className="mh-attention-thread">{item.thread.title}</span>
                        {project ? <span className="mh-attention-project">{project}</span> : null}
                      </span>
                    </span>
                  </TooltipTrigger>
                  <TooltipPopup side="right">
                    <span className="block">{reason}</span>
                    <span className="block">{item.thread.title}</span>
                    {project ? (
                      <span className="block text-muted-foreground">{project}</span>
                    ) : null}
                  </TooltipPopup>
                </Tooltip>
              </li>
            );
          })}
          {items.length > SHOWN ? (
            <li>
              <button
                type="button"
                className="mh-attention-more"
                data-sidebar-row="attention:more"
                data-sidebar-parent="attention"
                onClick={() => setShowAll((value) => !value)}
              >
                {showAll ? gt`Show fewer` : gt`Show ${{ count: items.length - SHOWN }} more`}
              </button>
            </li>
          ) : null}
        </ul>
      )}
    </li>
  );
}
