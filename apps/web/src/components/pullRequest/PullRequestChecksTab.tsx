import type { PullRequestDetailView, ScopedThreadRef } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { HammerIcon, RefreshCwIcon } from "lucide-react";
import { useOpenLink } from "~/browser/useOpenLink";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { pullRequestFindingKey, type PullRequestFinding } from "./pullRequestDetail.logic";
import { PullRequestCheckStatusIcon, pullRequestCheckStatusLabel } from "./pullRequestPresentation";

export function PullRequestChecksTab({
  detail,
  threadRef,
  checksStale,
  summary,
  onRefreshChecks,
  pendingFinding,
  onFixFinding,
  fixCheckLabel,
  scrollerRef,
  refreshing,
}: {
  detail: PullRequestDetailView;
  threadRef: ScopedThreadRef | null;
  checksStale: boolean;
  summary: string | null;
  onRefreshChecks: () => void;
  pendingFinding: string | null;
  onFixFinding?: (finding: PullRequestFinding) => void;
  fixCheckLabel: string;
  scrollerRef: (node: HTMLDivElement | null) => void;
  refreshing: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const openLink = useOpenLink(threadRef);
  const openCheck = (url: string) => {
    void openLink(url).catch((error: unknown) => {
      console.error(error);
      toastManager.add({ type: "error", title: resolve(msg("Unable to open check details")) });
    });
  };

  return (
    <div
      ref={scrollerRef}
      className="cq-pr-scroll cq-pr-checks"
      data-pull-request-summary-section="checks"
    >
      <section>
        <header>
          <div>
            <h2>{gt({ context: "CI checks section" })`Checks`}</h2>
            {!checksStale && detail.checks.length ? <p>{summary}</p> : null}
          </div>
          {!checksStale ? (
            <Button size="sm" variant="outline" onClick={onRefreshChecks} disabled={refreshing}>
              <RefreshCwIcon aria-hidden size={14} />
              {gt({ context: "verb, button" })`Refresh`}
            </Button>
          ) : null}
        </header>
        {checksStale ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              <T>Check details are out of date.</T>
            </span>
            <Button size="xs" variant="ghost" onClick={onRefreshChecks}>
              <T context="verb, button">Refresh</T>
            </Button>
          </div>
        ) : detail.checks.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No checks reported.</T>
          </p>
        ) : (
          detail.checks.map(
            (
              check,
              index,
            ) => /* oxlint-disable react/no-array-index-key -- Check names and URLs can repeat; these status rows have no local state. */ {
                const finding = { kind: "check", check } as const;
                const failing = check.status === "failure" || check.status === "cancelled";
                return (
                  <div key={`${index}:${check.name}:${check.url ?? ""}`} className="cq-pr-check">
                    <button
                      type="button"
                      disabled={!check.url}
                      onClick={() => check.url && openCheck(check.url)}
                      className={cn(
                        "flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-2 text-left text-xs leading-5 [&>svg]:mt-0.5",
                        check.url ? "cursor-pointer" : "cursor-default",
                      )}
                    >
                      <PullRequestCheckStatusIcon status={check.status} />
                      <span className="min-w-0 flex-1 wrap-anywhere">
                        {check.name}
                        {check.description && check.description !== check.name ? (
                          <small>{check.description}</small>
                        ) : null}
                      </span>
                      <span className="cq-pr-result" data-status={check.status}>
                        {pullRequestCheckStatusLabel(check, resolve)}
                      </span>
                    </button>
                    {onFixFinding && failing ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="shrink-0"
                        disabled={pendingFinding !== null && pendingFinding !== undefined}
                        onClick={() => onFixFinding(finding)}
                      >
                        <HammerIcon className="size-3" />
                        {pendingFinding === pullRequestFindingKey(finding)
                          ? gt`Preparing...`
                          : fixCheckLabel}
                      </Button>
                    ) : null}
                  </div>
                );
              } /* oxlint-enable react/no-array-index-key */,
          )
        )}
      </section>
    </div>
  );
}
