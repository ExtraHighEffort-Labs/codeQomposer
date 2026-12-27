import type { DesignSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PenToolIcon } from "lucide-react";
import { use } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { usePreviewVersionImage } from "../preview/usePreviewVersions";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DesignStudioContext, DesignTimelineContext } from "./designStudio";

/** The designs a turn saved, each opening the Design tab at that version. */
export function DesignSnapshotCards({
  snapshots,
}: {
  readonly snapshots: readonly DesignSnapshot[];
}) {
  const timeline = use(DesignTimelineContext);
  if (timeline === null) return null;
  return snapshots.map((snapshot) => (
    <DesignSnapshotCard
      key={snapshot.id}
      threadRef={timeline.threadRef}
      snapshot={snapshot}
      onShow={() => timeline.show(snapshot.id)}
    />
  ));
}

function DesignSnapshotCard({
  threadRef,
  snapshot,
  onShow,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly snapshot: DesignSnapshot;
  readonly onShow: () => void;
}) {
  const gt = useGT();
  const studio = use(DesignStudioContext);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { src } = usePreviewVersionImage(threadRef, snapshot.previewVersionId);
  const time = formatDayAwareTimestamp(snapshot.createdAt, timestampFormat);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="cq-design-card min-w-0" onClick={onShow}>
        <span className="cq-design-card-shot" aria-hidden="true">
          {src === null ? <PenToolIcon /> : <img src={src} alt="" />}
        </span>
        <span className="cq-design-card-text">
          <strong dir="auto">{snapshot.name ?? gt`Design D${{ number: snapshot.number }}`}</strong>
          <span>{gt`Saved ${{ time }} · Open in Design`}</span>
        </span>
        <Badge variant="you">D{snapshot.number}</Badge>
      </button>
      {studio?.viewOnly === null ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={studio.turnPending || studio.locked !== null || studio.buildBlock !== null}
          onClick={() => void studio.implement(snapshot)}
        >
          {gt`Implement D${{ number: snapshot.number }}`}
        </Button>
      ) : null}
    </div>
  );
}
