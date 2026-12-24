import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

export function TimelineSystemDivider(props: {
  readonly label: string;
  readonly detail?: ReactNode | null;
  readonly tone?: "neutral" | "danger";
  readonly icon?: LucideIcon;
  readonly wrapDetail?: boolean;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}) {
  const Icon = props.icon;
  const textDetail = typeof props.detail === "string";
  const content = (
    <>
      <b>
        {Icon ? <Icon aria-hidden /> : null}
        {props.label}
      </b>
      {props.detail ? (
        <span
          className={cn(
            "min-w-0",
            props.wrapDetail ? "wrap-anywhere" : "inline-flex items-center",
            textDetail && (props.wrapDetail ? "whitespace-pre-wrap" : "max-w-80 truncate"),
          )}
        >
          {textDetail ? "· " : null}
          {props.detail}
        </span>
      ) : null}
    </>
  );

  return (
    <div className="mh-divider" data-tone={props.tone === "danger" ? "danger" : undefined}>
      {props.onAction ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={props.actionLabel}
              onClick={props.onAction}
              className="mh-divider-content"
            />
          }
          label={props.actionLabel}
        >
          {content}
        </SharedTooltipTrigger>
      ) : (
        <span className="mh-divider-content">{content}</span>
      )}
    </div>
  );
}
