import type { PullRequestStack } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { resolvePullRequestState } from "./pullRequestPresentation";

export function PullRequestStackLayerContent({
  layer,
  showRevision = false,
}: {
  layer: PullRequestStack["layers"][number];
  showRevision?: boolean;
}) {
  const messages = useMessages();
  const state = resolvePullRequestState(
    {
      state: layer.state,
      isDraft: layer.isDraft ?? false,
    },
    messages,
  );
  return (
    <>
      <state.Icon aria-hidden className={cn("size-4 shrink-0", state.toneClassName)} />
      <span className="min-w-0 flex-1">
        <span className="block truncate" dir={layer.title ? textDirection(layer.title) : undefined}>
          {layer.title || layer.headBranch}
        </span>
        <span
          dir="ltr"
          className={cn(
            "block text-xs font-normal text-muted-foreground",
            showRevision ? "wrap-anywhere" : "truncate",
          )}
        >
          #{layer.number} · {layer.headBranch} ·{" "}
          {showRevision && layer.headSha ? `${layer.headSha.slice(0, 8)} · ` : null}
          {state.label}
        </span>
      </span>
    </>
  );
}
