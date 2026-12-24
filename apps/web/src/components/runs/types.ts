import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ModelSelection, ProjectArtwork, RunId } from "@t3tools/contracts";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { Comparison } from "../chat/modelComparison.logic";
import type { ComparisonRow } from "../chat/modelComparisonTypes";

export type RunStatus = "needs" | "working" | "ready" | "stopped";
export type RunsStage = "overview" | "follow" | "account" | "retry" | "result" | "review";
export type RunFilter = "all" | RunStatus;

export interface RunStep {
  readonly title: string;
  readonly at: string | null;
  readonly status: "done" | "working" | "failed" | "pending";
}

export interface RunAttempt {
  readonly row: ComparisonRow;
  readonly status: RunStatus;
  readonly reason: string | null;
  readonly limited: boolean;
  readonly resetAt: string | null;
  readonly canResume: boolean;
  readonly checkpointAt: string | null;
  readonly lastFile: string | null;
  readonly steps: readonly RunStep[];
  readonly pending: readonly string[];
}

export interface RunItem {
  readonly key: string;
  readonly shell: EnvironmentThreadShell;
  readonly agent: string;
  readonly model: string;
  readonly entry: ProviderInstanceEntry | undefined;
  readonly status: RunStatus;
  readonly limited: boolean;
  readonly resetAt: string | null;
  readonly attempts: readonly RunAttempt[];
  readonly current: RunAttempt | null;
  readonly picked: boolean;
}

export interface RunProject {
  readonly project: string;
  readonly projectKey: string;
  readonly machine: string;
  readonly artwork?: ProjectArtwork | null;
}

export interface RunGroup extends RunProject {
  readonly key: string;
  readonly title: string;
  readonly prompt: string;
  readonly comparison: Comparison | null;
  readonly runs: readonly RunItem[];
}

export interface RetryChoice {
  readonly entry: ProviderInstanceEntry;
  readonly selection: ModelSelection;
}

export interface RunsView {
  readonly groups: readonly RunGroup[];
  readonly group: RunGroup;
  readonly item: RunItem;
  readonly attempt: RunAttempt | null;
  readonly stage: RunsStage;
  readonly entries: readonly ProviderInstanceEntry[];
  readonly choice: RetryChoice | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly canRetry: boolean;
  readonly canReview: boolean;
  readonly onAll: () => void;
  readonly onFollow: (item: RunItem, attemptId?: RunId) => void;
  readonly onAccounts: (item: RunItem) => void;
  readonly onChoice: (choice: RetryChoice) => void;
  readonly onConfirm: () => void;
  readonly onResume: () => void;
  readonly onPick: (item: RunItem | null) => void;
  readonly onReview: () => void;
  readonly onCompare: () => void;
  readonly onOpen: (item: RunItem, destination: "chat" | "changes" | "preview") => void;
}
