import type { DesignFinding } from "@t3tools/contracts";
import { plural, part, useGT } from "gt-react";
import { CircleCheckIcon, TriangleAlertIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { DesignTool } from "./DesignToolbar";

/** What the design checks found in the draft. */
export function DesignFindings({
  findings,
  onFix,
}: {
  readonly findings: readonly DesignFinding[];
  /** Null where this chat can't be asked to change the design. */
  readonly onFix: (() => void) | null;
}) {
  const gt = useGT();
  const count = findings.length;
  const severity = {
    error: { label: gt`Problem`, variant: "bad" },
    warning: { label: gt`Warning`, variant: "warning" },
    info: { label: gt({ context: "a minor design suggestion" })`Tip`, variant: "chip" },
  } as const;
  const label =
    count === 0
      ? gt`No design issues`
      : gt`${plural({ count }, { one: "1 design issue", other: part`${{ count }} design issues` })}`;
  return (
    <Popover>
      <PopoverTrigger
        render={<DesignTool size="compact" variant="ghost-muted" hint={label} aria-label={label} />}
      >
        {count === 0 ? (
          <CircleCheckIcon aria-hidden="true" className="text-success-foreground" />
        ) : (
          <TriangleAlertIcon aria-hidden="true" className="text-warning-foreground" />
        )}
        <span aria-hidden="true" className="tabular-nums">
          {count}
        </span>
      </PopoverTrigger>
      <PopoverPopup align="end" width="md">
        <PopoverTitle>{label}</PopoverTitle>
        {count === 0 ? (
          <p className="mt-1 text-muted-foreground text-sm">{gt`The draft passes every check.`}</p>
        ) : (
          <>
            <ul className="mt-2 flex flex-col gap-2.5">
              {findings.map((finding) => (
                <li
                  key={`${finding.rule}:${finding.designId ?? ""}:${finding.message}`}
                  className="flex flex-col items-start gap-1 text-sm"
                >
                  <Badge size="sm" variant={severity[finding.severity].variant}>
                    {severity[finding.severity].label}
                  </Badge>
                  <span className="wrap-anywhere">{finding.message}</span>
                </li>
              ))}
            </ul>
            {onFix ? (
              <div className="mt-3 flex justify-end">
                <PopoverClose render={<Button size="sm" onClick={onFix} />}>
                  {gt`Ask the agent to fix these`}
                </PopoverClose>
              </div>
            ) : null}
          </>
        )}
      </PopoverPopup>
    </Popover>
  );
}
