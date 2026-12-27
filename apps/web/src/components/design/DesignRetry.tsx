import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { RunId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { use } from "react";

import { Button } from "../ui/button";
import { DesignStudioContext } from "./designStudio";

export function DesignRetry({ runId, threadKey }: { runId: RunId; threadKey: string }) {
  const gt = useGT();
  const studio = use(DesignStudioContext);
  if (!studio || studio.viewOnly === "access" || scopedThreadKey(studio.threadRef) !== threadKey)
    return null;
  const busy = studio.locked ?? studio.buildBlock;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>{gt`Retry your message with the project's usual permissions.`}</span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={busy !== null || studio.turnPending}
        aria-description={busy ?? undefined}
        onClick={() => void studio.retry(runId)}
      >
        {studio.startingCode
          ? gt`Switching to Code…`
          : studio.mode === "code"
            ? gt`Retry in Code`
            : gt`Switch to Code & retry`}
      </Button>
    </div>
  );
}
