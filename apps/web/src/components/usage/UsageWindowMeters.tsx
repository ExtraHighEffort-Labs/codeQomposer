import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { remainingPercent, usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { useClientSettings } from "../../hooks/useSettings";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { isFiveHourWindow } from "./UsageAccounts.logic";

export function UsageWindowMeters({
  windows,
  now,
  timestampFormat,
}: {
  windows: readonly ServerProviderUsageWindow[];
  now: number;
  timestampFormat?: "locale" | "12-hour" | "24-hour";
}) {
  const gt = useGT();
  const m = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  return (
    <div data-cq-allowance="">
      {windows.map((window) => {
        const left = remainingPercent(window);
        const displayed = usageLimitDisplayPercent(left, showUsed);
        const label = isFiveHourWindow(window) ? gt`5 hours` : window.label;
        const reset =
          window.resetsAt && timestampFormat
            ? gt`Resets ${{ time: formatUpcomingTimestamp(window.resetsAt, timestampFormat, now) }}`
            : formatResetsIn(window, now, m);
        return (
          <div key={window.id} data-low={left <= 20 || undefined}>
            <span>{label}</span>
            <strong>
              {showUsed ? gt`${{ used: displayed }}% used` : gt`${{ percent: left }}% left`}
            </strong>
            <meter min={0} max={100} value={displayed} aria-label={label} />
            <small>{reset ?? gt`Reset time not reported`}</small>
          </div>
        );
      })}
    </div>
  );
}
