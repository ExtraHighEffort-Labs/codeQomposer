import type { AttentionItem } from "../../state/attention";

export type InboxReminders = Readonly<Record<string, string>>;

// The attention list key groups requests by thread. A later request or attempt must still surface.
export function inboxItemKey({ thread, kind }: AttentionItem) {
  const scope = [thread.environmentId, thread.id, kind];
  if (kind === "failed" || kind === "limited") {
    return JSON.stringify([...scope, thread.latestRun?.runId ?? thread.updatedAt]);
  }
  const request = thread.source.pendingRuntimeRequest;
  const matches =
    request &&
    (kind === "approval"
      ? request.kind !== "user_input"
      : kind === "question" && request.kind === "user_input");
  return JSON.stringify([...scope, matches ? request.id : thread.updatedAt]);
}

export function activeReminder(reminders: InboxReminders, key: string, now: number) {
  const until = reminders[key];
  return until && Date.parse(until) > now ? until : null;
}

export function updateReminders(
  reminders: InboxReminders,
  key: string,
  until: string | null,
  now: number,
): InboxReminders {
  const entries = Object.entries(reminders).filter(
    ([id, value]) => id !== key && Date.parse(value) > now,
  );
  if (until && Date.parse(until) > now) entries.push([key, until]);
  return Object.fromEntries(entries);
}

export type ReminderTime = "quarter" | "hour" | "morning";
export function reminderTime(when: ReminderTime, now: Date) {
  const target = new Date(now);
  if (when === "morning") {
    target.setDate(target.getDate() + 1);
    target.setHours(9, 0, 0, 0);
  } else {
    target.setTime(target.getTime() + (when === "quarter" ? 15 : 60) * 60_000);
  }
  return target.toISOString();
}
