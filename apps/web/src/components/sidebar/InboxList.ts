import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { providerAccountLabel } from "@t3tools/client-runtime/state/provider-instance-display";
import { PROVIDER_DISPLAY_NAMES, ProviderDriverKind } from "@t3tools/contracts";
import { attentionRequests, type AttentionItem } from "../../state/attention";
import { useProjectModelChoices } from "../chat/useProjectModelChoices";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { searchWords } from "@t3tools/shared/searchRanking";
import { normalizeSearchText } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { useInboxDecisionLog } from "./InboxDecisions";
import { useInboxHistory, type InboxHistoryRow } from "./InboxHistory";
import { decisionKey } from "./InboxHistory.logic";
import type { InboxReelRow } from "./InboxReel";
import { useInboxReminders } from "./InboxReminders";
import { inboxItemKey } from "./InboxReminders.logic";
import type { InboxPosition } from "./InboxReturn";
import { groupPostcard } from "./Postcard.logic";
import { useAttentionItems, useAttentionSentence, useListStatus } from "./SidebarAttentionBlock";

export function useInboxAgent({ thread }: AttentionItem) {
  const gt = useGT();
  const m = useMessages();
  const { entries } = useProjectModelChoices(thread.environmentId, thread.projectId);
  const { instanceId } = thread.modelSelection;
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  const agent = entry
    ? providerAccountLabel(entry, entries, m).name
    : (PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make(instanceId)] ?? gt`Agent`);
  return { agent, entry };
}

export function useInboxList(state: InboxPosition) {
  const gt = useGT();
  const m = useMessages();
  const format = useClientSettings((s) => s.timestampFormat);
  const groups = useSidebarProjectGroups();
  const names = new Map(
    groups.flatMap((group) =>
      group.memberProjectRefs.map(
        (ref) => [ref.environmentId + ":" + ref.projectId, group] as const,
      ),
    ),
  );
  const hosts = new Map(useEnvironmentIdentities().map((env) => [env.environmentId, env.label]));
  const threads = useQuietThreadShells();
  const ids = [...new Set(threads.map((thread) => thread.environmentId))];
  const { problems, checking } = useListStatus(ids);
  const items = attentionRequests(useAttentionItems(threads));
  const describe = useAttentionSentence();
  const reminders = useInboxReminders();
  const history = useInboxHistory(threads);
  const decisions = new Map(useInboxDecisionLog().map((row) => [row.key, row.state]));
  const pending = items.map((item) => {
    const key = inboxItemKey(item);
    const { thread, kind } = item;
    const request = thread.source.pendingRuntimeRequest;
    const requestId =
      request &&
      ((kind === "question" && request.kind === "user_input") ||
        (kind === "approval" && request.kind !== "user_input"))
        ? request.id
        : undefined;
    const id = requestId && decisionKey(scopeThreadRef(thread.environmentId, thread.id), requestId);
    return {
      key,
      requestId,
      decision: id && decisions.get(id),
      item,
      until: reminders.until(key),
      timestamp: requestId && request ? DateTime.formatIso(request.createdAt) : thread.updatedAt,
      history: null as InboxHistoryRow | null,
    };
  });
  const snoozed = pending.filter((row) => row.until);
  const counts = {
    inbox: items.length - snoozed.length,
    snoozed: snoozed.length,
    history: history.length,
  };
  const source =
    state.view === "history"
      ? history.map((row) => ({
          key: row.item.key,
          requestId: undefined,
          decision: undefined,
          item: row.item,
          until: null,
          timestamp: row.timestamp,
          history: row,
        }))
      : state.view === "snoozed"
        ? snoozed
        : pending.filter((row) => !row.until);
  const projects = new Map<string, string>();
  const machines = new Map<string, string>();
  const conversations = new Map<string, string>();
  const firstChat = new Map<string, { id: string; label: string }>();
  const terms = searchWords(state.query);
  const rows = source.flatMap((row) => {
    const { item, until } = row;
    const { thread, kind } = item;
    const group = names.get(thread.environmentId + ":" + thread.projectId);
    const project = group?.displayName ?? thread.projectId;
    const projectKey =
      group?.projectKey ?? JSON.stringify([thread.environmentId, thread.projectId]);
    const machine = hosts.get(thread.environmentId) ?? thread.environmentId;
    const conversation = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    projects.set(projectKey, project);
    if (state.scope && projectKey !== state.scope) return [];
    machines.set(thread.environmentId, machine);
    if (state.machine && thread.environmentId !== state.machine) return [];
    if (!conversations.has(conversation)) {
      const other = firstChat.get(thread.title);
      const label = [thread.title, project, machine].join(" · ");
      if (other) conversations.set(other.id, other.label);
      else firstChat.set(thread.title, { id: conversation, label });
      conversations.set(conversation, other ? label : thread.title);
    }
    if (state.conversation && conversation !== state.conversation) return [];
    const category = kind === "limited" || kind === "failed" ? "stopped" : kind;
    if (state.filter !== "all" && state.filter !== category) return [];
    const reason = row.history?.reason ?? describe(item).reason;
    const summary = until
      ? formatUpcomingTimestamp(until, format, reminders.now, undefined, m)
      : row.decision === "sending"
        ? gt`Sending…`
        : row.decision === "sent"
          ? gt`Sent`
          : row.decision === "failed"
            ? gt`Try again`
            : reason;
    const haystack = normalizeSearchText(
      [project, machine, thread.title, thread.branch, reason, summary].join(" "),
    );
    if (!terms.every((term) => haystack.includes(term))) return [];
    const reel = {
      key: row.key,
      project,
      projectKey,
      machine,
      title: thread.title,
      kind,
      summary,
      timestamp: row.timestamp,
      history: !!row.history,
      snoozed: !!until,
      ...(row.requestId &&
      !thread.source.pendingRuntimeRequest?.userOnly &&
      row.decision !== "sent" &&
      row.decision !== "sending"
        ? { draftKey: userInputDraftKey(thread.environmentId, thread.id, row.requestId) }
        : {}),
    } satisfies InboxReelRow;
    return [
      {
        ...row,
        artwork: group ? groupPostcard(group) : null,
        project,
        machine,
        projectKey,
        reason,
        summary,
        reel,
        stopped: category === "stopped",
      },
    ];
  });
  rows.sort((a, b) =>
    a.until && b.until
      ? (state.oldest ? -1 : 1) * a.until.localeCompare(b.until)
      : (state.oldest ? 1 : -1) * (Date.parse(a.timestamp) - Date.parse(b.timestamp)),
  );
  const picked = rows.findIndex((row) => row.key === state.selected);
  const position = picked !== -1 ? picked : Math.max(0, Math.min(state.index, rows.length - 1));
  return {
    rows,
    position,
    active: rows[position],
    counts,
    history,
    reminders,
    projects,
    machines,
    conversations,
    decisions,
    pending,
    threads,
    problems,
    checking,
  };
}
