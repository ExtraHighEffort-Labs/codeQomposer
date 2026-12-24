import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { PreviewVersion, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ComparisonRun } from "./modelComparison.logic";
import type { ModelResult } from "./modelResult.logic";

/** What a result needs of its conversation, so archived ones can come from their history. */
export type ComparisonShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "branch"
  | "worktreePath"
  | "runtimeMode"
  | "latestRun"
  | "archivedAt"
>;

export interface ComparisonRow {
  readonly run: ComparisonRun;
  readonly ref: ScopedThreadRef;
  readonly result: ModelResult | null;
  readonly shell: ComparisonShell | null;
  readonly entry: ProviderInstanceEntry | undefined;
  readonly label: string;
  readonly agent: string;
  readonly model: string;
  readonly version: PreviewVersion | null;
}

export interface ComparisonPin {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly versionId: string;
  readonly version: number;
  readonly frameId: string;
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
  readonly note: string;
}
