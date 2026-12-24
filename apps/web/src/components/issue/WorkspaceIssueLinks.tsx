import { threadIssueKeyOf, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useRightPanelStore } from "~/rightPanelStore";
import { useServerConfigs, useThreadShell } from "~/state/entities";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { IssueGlyph } from "./issuePresentation";

export function WorkspaceIssueLinks({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const issues = useThreadShell(threadRef)?.issues;
  const canOpen = useServerConfigs().get(threadRef.environmentId)?.environment.capabilities.issues;
  if (!issues?.length) return null;

  return (
    <div className="flex min-w-0 max-w-40 items-center gap-1 overflow-x-auto">
      {issues.map((issue) => {
        const label = gt`Issue ${{ key: issue.displayKey }}: ${{ title: issue.title }}`;
        return (
          <Tooltip key={threadIssueKeyOf(issue)}>
            <TooltipTrigger
              render={
                <a
                  href={issue.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`${issue.scope} · ${label}`}
                  className="inline-flex h-6 max-w-full shrink-0 items-center gap-1 rounded-lg border border-border bg-background/60 px-2 text-xs font-medium text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (
                      !canOpen ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    )
                      return;
                    event.preventDefault();
                    useRightPanelStore.getState().openIssue(threadRef, issue);
                  }}
                />
              }
            >
              <IssueGlyph.issue aria-hidden className="size-3 shrink-0 text-success-foreground" />
              <span className="truncate">{issue.displayKey}</span>
            </TooltipTrigger>
            <TooltipPopup>
              {issue.scope} · {label}
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}
