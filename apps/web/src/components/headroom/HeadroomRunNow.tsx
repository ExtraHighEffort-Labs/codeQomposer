import type { EnvironmentId, HeadroomEntry } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { Button } from "../ui/button";
import { useHeadroomRunNow } from "./useHeadroom";

type RunNow = NonNullable<ReturnType<typeof useHeadroomRunNow>>;

export function RunNowButton({
  runNow,
  entry,
}: {
  readonly runNow: RunNow;
  readonly entry: HeadroomEntry;
}) {
  const gt = useGT();
  return (
    <Button
      size="compact"
      variant="outline"
      title={gt`Start without waiting for free resources`}
      disabled={runNow.starting !== null}
      onClick={() => void runNow.start(entry)}
    >
      {runNow.starting === entry.id ? gt`Starting…` : gt`Run now`}
    </Button>
  );
}

export function HeadroomRunNow({
  environmentId,
  entry,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: HeadroomEntry;
}) {
  const runNow = useHeadroomRunNow(environmentId);
  return runNow && <RunNowButton runNow={runNow} entry={entry} />;
}
