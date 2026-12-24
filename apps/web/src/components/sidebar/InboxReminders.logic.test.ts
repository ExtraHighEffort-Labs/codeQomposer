import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import type { AttentionItem } from "../../state/attention";
import {
  activeReminder,
  inboxItemKey,
  reminderTime,
  updateReminders,
} from "./InboxReminders.logic";

function question(id: string, env = "office"): AttentionItem {
  const thread = makeThreadFixture({
    environmentId: EnvironmentId.make(env),
    id: ThreadId.make("shared"),
    title: "Shared",
  });
  return {
    key: "shared",
    kind: "question",
    thread: {
      ...thread,
      source: {
        ...thread.source,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make(id),
          kind: "user_input",
          createdAt: thread.source.updatedAt,
          blocking: true,
        },
      },
    },
  };
}

it("snoozes just this request, independently of a thread key shared across updates and environments", () => {
  const first = question("original");
  const key = inboxItemKey(first);
  expect(
    inboxItemKey({ ...first, thread: { ...first.thread, updatedAt: "2026-10-05T07:00:00Z" } }),
  ).toBe(key);
  expect(inboxItemKey(question("replacement"))).not.toBe(key);
  expect(inboxItemKey(question("original", "remote"))).not.toBe(key);
});

it("wakes at the deadline, prunes invalid reminders and returns a request early without disturbing its neighbors", () => {
  const now = new Date("2026-10-05T06:00:00Z");
  const until = reminderTime("quarter", now);
  const later = reminderTime("hour", now);
  expect(until).toBe("2026-10-05T06:15:00.000Z");
  expect(later).toBe("2026-10-05T07:00:00.000Z");
  const reminders = updateReminders(
    { other: later, bad: "invalid", old: now.toISOString() },
    "first",
    until,
    now.getTime(),
  );
  expect(reminders).toEqual({ first: until, other: later });
  expect(activeReminder(reminders, "first", Date.parse(until) - 1)).toBe(until);
  expect(activeReminder(reminders, "first", Date.parse(until))).toBeNull();
  expect(updateReminders(reminders, "first", null, now.getTime())).toEqual({ other: later });
});

it("uses 9 AM on the next local calendar day even across midnight and daylight saving changes", () => {
  for (const date of [
    new Date(2026, 2, 7, 23, 55),
    new Date(2026, 9, 31, 9, 15),
    new Date(2026, 11, 31, 18, 35),
  ]) {
    const tomorrow = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 9);
    expect(reminderTime("morning", date)).toBe(tomorrow.toISOString());
  }
});
