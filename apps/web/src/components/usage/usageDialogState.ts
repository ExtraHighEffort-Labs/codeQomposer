import type { EnvironmentId, UsageScope } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import type { UsageRead } from "../../state/usageReport";

export interface UsageDialogRequest {
  readonly environmentId: EnvironmentId;
  readonly scope: UsageScope;
  /** What the report covers, as the person opening it named it. */
  readonly title: string;
  readonly startWithSummary?: boolean;
  /** A result's own requests, shown first. */
  readonly focusApprovalId?: string | undefined;
  readonly read: Promise<UsageRead>;
}

/**
 * The usage report open on demand. Menus and pages close as their command runs, so the root
 * renders the dialog once, as it does guest sharing.
 */
export const usageDialogAtom = Atom.make<UsageDialogRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("usage:dialog"),
);

/**
 * Opens the usage report for a conversation, a project or unattributed helper work, and starts
 * its one read. The reader loads with it, so menus that offer it stay light.
 */
export function openUsageDialog(request: Omit<UsageDialogRequest, "read">): void {
  const read = import("../../state/usageReport").then(({ readUsage }) =>
    readUsage(request.environmentId, request.scope),
  );
  appAtomRegistry.set(usageDialogAtom, { ...request, read });
}

export function closeUsageDialog(): void {
  appAtomRegistry.set(usageDialogAtom, null);
}
