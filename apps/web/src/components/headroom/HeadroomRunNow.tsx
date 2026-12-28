import type { EnvironmentId, HeadroomEntry } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { Button, InlineButton } from "../ui/button";
import { useHeadroomRunNow } from "./useHeadroom";

export function HeadroomRunNow({
  environmentId,
  entry,
  inline = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: HeadroomEntry;
  /** Reads as part of a line of text instead of a toolbar button. */
  readonly inline?: boolean;
}) {
  const gt = useGT();
  const runNow = useHeadroomRunNow(environmentId);
  if (runNow === null) return null;
  const props = {
    title: gt`Start without waiting for free resources`,
    disabled: runNow.starting !== null,
    onClick: () => void runNow.start(entry),
    children: runNow.starting === entry.id ? gt`Starting…` : gt`Run now`,
  };
  return inline ? (
    <InlineButton {...props} />
  ) : (
    <Button size="compact" variant="outline" {...props} />
  );
}
