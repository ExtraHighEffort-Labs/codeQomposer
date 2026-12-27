import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { PreviewVersion, ScopedThreadRef } from "@t3tools/contracts";

import { designEnvironment } from "~/state/design";
import { useQuietThreadShellSelector, useServerConfigs } from "~/state/entities";
import { previewVersionEnvironment } from "~/state/previewVersions";
import { useEnvironmentQuery } from "~/state/query";
import { designReferenceOf, type DesignReference } from "./designReference.logic";

const selectHasDesign = (shell: EnvironmentThreadShell | null) => shell?.design !== undefined;

interface DesignReferenceView {
  /** The design being built in the project. */
  readonly reference: DesignReference | null;
  /** The design to compare: the one asked for, or else the reference. */
  readonly wanted: DesignReference | null;
  /** Its pictures; null while they load, or when they were never drawn or were removed. */
  readonly pictures: PreviewVersion | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
}

/** The chat's design as something to compare with. Reads nothing in a chat without one. */
export function useDesignReference(
  threadRef: ScopedThreadRef | null,
  snapshotId: string | null,
): DesignReferenceView {
  const configs = useServerConfigs();
  const supported =
    threadRef !== null &&
    configs.get(threadRef.environmentId)?.environment.capabilities.designMode === true;
  const hasDesign = useQuietThreadShellSelector(threadRef, selectHasDesign);
  const design = useEnvironmentQuery(
    supported && (hasDesign || snapshotId !== null)
      ? designEnvironment.state({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const reference = designReferenceOf(design.data);
  const wanted = snapshotId === null ? reference : designReferenceOf(design.data, snapshotId);
  // The server leaves designs out of the ordinary list, so every other reader sees only the app.
  const list = useEnvironmentQuery(
    threadRef && wanted
      ? revisionedQuery(
          previewVersionEnvironment.list({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId, includeDesign: true },
          }),
          `${wanted.id}:${wanted.previewVersionId}`,
        )
      : null,
  );
  const pictures =
    list.data?.versions.find((version) => version.source?.snapshotId === wanted?.id) ?? null;
  // Built from plain values: the state arrives whole on every edit, and must not look new here.
  const referenceId = reference?.id ?? null;
  const referenceNumber = reference?.number ?? 0;
  const wantedId = wanted?.id ?? null;
  const wantedNumber = wanted?.number ?? 0;
  return {
    reference: referenceId === null ? null : { snapshotId: referenceId, number: referenceNumber },
    wanted: wantedId === null ? null : { snapshotId: wantedId, number: wantedNumber },
    pictures: wanted ? pictures : null,
    loading: (design.isPending && design.data === null) || (pictures === null && list.isPending),
    error: design.error ?? list.error,
    refresh: () => {
      design.refresh();
      list.refresh();
    },
  };
}
