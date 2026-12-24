import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useSnoozeWakeClock } from "../Sidebar.logic";
import { activeReminder, updateReminders, type InboxReminders } from "./InboxReminders.logic";

const stored = Schema.Record(Schema.String, Schema.String);
const empty: InboxReminders = {};

export function useInboxReminders() {
  const [reminders, setReminders] = useLocalStorage("cq:inbox:reminders:v1", empty, stored);
  const values = Object.values(reminders);
  const now = useSnoozeWakeClock(values.map((snoozedUntil) => ({ snoozedUntil })));
  return {
    now,
    hasReminders: values.length > 0,
    until: (key: string) => activeReminder(reminders, key, now),
    set: (key: string, until: string | null) => {
      const at = Date.now();
      setReminders((previous) => updateReminders(previous, key, until, at));
    },
  };
}
