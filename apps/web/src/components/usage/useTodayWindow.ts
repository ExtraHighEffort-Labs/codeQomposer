import { makeWindow } from "@t3tools/shared/usageFormat";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";

/** Today's usage window, the same until the day or time zone changes so its readers share a request. */
export function useTodayWindow(enabled = true) {
  const today = makeWindow(1, new Date(Date.parse(useNowMinute(enabled) + ":00Z")), "day");
  const [kept, setKept] = useState(today);
  if (today.sinceDay !== kept.sinceDay || today.timeZone !== kept.timeZone) setKept(today);
  return kept;
}
