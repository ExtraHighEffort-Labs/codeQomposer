import type { DesignBuildStatus } from "@t3tools/client-runtime/state/design-toolbar";
import type { useGT } from "gt-react";

/** What a build has to do with a saved version, in full. */
export const designBuildLabel = (gt: ReturnType<typeof useGT>, status: DesignBuildStatus) =>
  status === "building" ? gt`Building` : status === "built" ? gt`Built` : gt`Build reference`;
