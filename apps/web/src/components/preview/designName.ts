import type { DesignPinSource, PreviewVersion } from "@t3tools/contracts";
import type { useGT } from "gt-react";

/** "D2" for a saved design, "Draft" for the unsaved one. */
export function designName(gt: ReturnType<typeof useGT>, { number }: DesignPinSource): string {
  return number === null
    ? gt({ context: "name of a design that has not been saved as a numbered version" })`Draft`
    : `D${number}`;
}

type Named = Pick<PreviewVersion, "version" | "source">;

/** "Version 3" for the running app, "D2" for a design. */
export const versionName = (gt: ReturnType<typeof useGT>, { version, source }: Named) =>
  source ? designName(gt, source) : gt`Version ${{ number: version }}`;

/** "V3" for the running app, "D2" for a design. */
export const versionTag = (gt: ReturnType<typeof useGT>, { version, source }: Named) =>
  source ? designName(gt, source) : gt`V${{ number: version }}`;
