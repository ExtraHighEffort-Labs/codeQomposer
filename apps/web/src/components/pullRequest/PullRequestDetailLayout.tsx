import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  CodeXmlIcon,
  CompassIcon,
  HistoryIcon,
  LockIcon,
  PackageOpenIcon,
  PanelsTopLeftIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PullRequestMetaLine } from "./pullRequestPresentation";
import { PullRequestBridge } from "./PullRequestBridge";

const icons = new Map([
  ["summary", PanelsTopLeftIcon],
  ["timeline", HistoryIcon],
  ["code", CodeXmlIcon],
  ["guide", CompassIcon],
  ["checks", ShieldCheckIcon],
  ["artifacts", PackageOpenIcon],
]);

export function PullRequestPrivateMark({ className }: { className?: string }) {
  const gt = useGT();
  const label = gt`Private`;
  return (
    <SharedTooltipTrigger
      render={<LockIcon role="img" aria-label={label} className={cn("shrink-0", className)} />}
      label={label}
    />
  );
}

export function PullRequestPrivateBadge() {
  const gt = useGT();
  return (
    <Badge size="control" variant="outline">
      <span className="flex items-center gap-1 text-muted-foreground">
        <LockIcon className="size-3.5" />
        {gt`Private`}
      </span>
    </Badge>
  );
}

export function PullRequestDetailHeaderBody({
  title,
  status,
  stage,
  progress,
  author,
  updated,
  checkout,
  base,
  head,
  files,
  diffStat,
}: {
  title: ReactNode;
  status?: ReactNode;
  stage?: string;
  progress?: number;
  author?: ReactNode;
  updated?: ReactNode;
  checkout?: ReactNode;
  base: ReactNode;
  head: ReactNode;
  files: ReactNode;
  diffStat: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="cq-pr-hero">
      <div className="cq-pr-intro">
        <div className="cq-pr-title">{title}</div>
        <div className="cq-pr-branch">
          {status}
          <span className="cq-pr-refs">
            {base}
            <ArrowLeftIcon
              aria-label={gt({
                context:
                  "screen reader label for an arrow between the base branch, read before it, and the head branch, read after it",
              })`receives changes from`}
              className="size-3.5 shrink-0 opacity-60"
            />
            {head}
          </span>
          <span className="cq-pr-stats">
            {files}
            {diffStat}
          </span>
        </div>
        {author || updated || checkout ? (
          <PullRequestMetaLine className="min-w-0 text-xs text-muted-foreground">
            {author}
            {updated}
            {checkout}
          </PullRequestMetaLine>
        ) : null}
      </div>
      <PullRequestBridge stage={stage} progress={progress ?? 0} />
    </div>
  );
}

export function PullRequestDetailTitleRow({ className, ...props }: ComponentProps<"div">) {
  return (
    <div className={cn("flex min-h-7 min-w-0 items-center sm:min-h-6", className)} {...props} />
  );
}

export function PullRequestDetailTabBar<Tab extends string>({
  tabs,
  value,
  onValueChange,
  onTabIntent,
  counts,
  checksState,
  inert,
  children,
}: {
  tabs: ReadonlyArray<{ readonly value: Tab; readonly label: string }>;
  value: Tab;
  onValueChange?: (tab: Tab) => void;
  counts?: Readonly<Record<string, number>>;
  checksState?: string | null;
  onTabIntent?: (tab: Tab) => void;
  inert?: boolean;
  children?: ReactNode;
}) {
  const gt = useGT();
  // A pointer passing over a tab is not intent; it must rest like a list row does.
  const pointerIntent = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A rest timer still pending when the bar unmounts must not read for a closed panel.
  useEffect(() => () => clearTimeout(pointerIntent.current), []);
  return (
    <nav className="cq-pr-nav col-span-2" aria-label={gt`Pull request tabs`} inert={inert}>
      <ToggleGroup
        className="cq-pr-tabs"
        value={[value]}
        onValueChange={(next) => {
          const nextTab = tabs.find((item) => item.value === next[0])?.value;
          if (nextTab) onValueChange?.(nextTab);
        }}
      >
        {tabs.map((tab) => {
          const Icon = icons.get(tab.value);
          const count = counts?.[tab.value];
          return (
            <Toggle
              className="cq-pr-tab"
              aria-label={tab.label}
              key={tab.value}
              value={tab.value}
              onPointerEnter={
                onTabIntent
                  ? () => {
                      clearTimeout(pointerIntent.current);
                      pointerIntent.current = setTimeout(() => onTabIntent(tab.value), 150);
                    }
                  : undefined
              }
              onPointerLeave={onTabIntent ? () => clearTimeout(pointerIntent.current) : undefined}
              onFocus={onTabIntent ? () => onTabIntent(tab.value) : undefined}
            >
              {Icon ? <Icon aria-hidden size={15} /> : null}
              {tab.label}
              {count ? (
                <span aria-hidden className="cq-pr-count">
                  {count}
                </span>
              ) : null}
              {tab.value === "checks" && checksState ? (
                <span className="cq-pr-dot" aria-hidden data-tone={checksState} />
              ) : null}
            </Toggle>
          );
        })}
      </ToggleGroup>
      <div className="cq-pr-tab-actions">{children}</div>
    </nav>
  );
}

export function PullRequestChecksStatusLine({
  icon,
  label,
  className,
  ...props
}: Omit<ComponentProps<"span">, "children"> & { icon: ReactNode; label: ReactNode }) {
  return (
    <span
      className={cn(
        "ml-auto flex h-4 min-w-4 flex-1 flex-wrap content-start items-center justify-end gap-x-1.5 overflow-hidden text-xs",
        className,
      )}
      {...props}
    >
      {icon}
      <span className="whitespace-nowrap">{label}</span>
    </span>
  );
}
