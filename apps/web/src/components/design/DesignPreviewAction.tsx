import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { DesignSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Columns2Icon, MonitorIcon } from "lucide-react";
import { use } from "react";

import { designName } from "../preview/designName";
import { PreviewVersionsContext } from "../preview/PreviewVersionsContext";
import { Button } from "../ui/button";
import { useDesignPreview } from "./useDesignPreview";

export function DesignPreviewAction({ snapshot }: { readonly snapshot: DesignSnapshot }) {
  const threadRef = use(PreviewVersionsContext)?.threadRef;
  return threadRef ? (
    <PreviewStep key={scopedThreadKey(threadRef)} threadRef={threadRef} snapshot={snapshot} />
  ) : null;
}

function PreviewStep({
  threadRef,
  snapshot,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly snapshot: DesignSnapshot;
}) {
  const gt = useGT();
  const { step, dialog } = useDesignPreview(threadRef, snapshot);
  if (step === null) return null;
  if (step.blocked !== null)
    return <span className="text-xs text-muted-foreground">{step.blocked}</span>;
  if (step.compares)
    return (
      <Button size="xs" variant="outline" onClick={step.run}>
        <Columns2Icon aria-hidden="true" />
        {gt`Compare with ${{ name: designName(gt, snapshot) }}`}
      </Button>
    );
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        disabled={step.opening}
        title={step.url ?? undefined}
        aria-haspopup={step.url ? undefined : "dialog"}
        onClick={step.run}
      >
        <MonitorIcon aria-hidden="true" />
        {step.opening ? gt`Opening…` : gt`Open in Preview`}
      </Button>
      {dialog}
    </>
  );
}
