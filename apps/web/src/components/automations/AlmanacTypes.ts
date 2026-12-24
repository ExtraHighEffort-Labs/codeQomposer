import type {
  EnvironmentId,
  ProjectId,
  ScheduledTask,
  ScheduledTaskRunSummary,
  ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts";

export type AlmanacView = "overview" | "schedule" | "webhook" | "inbox" | "runs";
export type AlmanacStatus =
  | "waiting"
  | "running"
  | "passed"
  | "failed"
  | "paused"
  | "ready"
  | "stopped";
export type AlmanacStamp = "np" | "gh" | "fj";
export interface AlmanacMachine {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly timeZone: string;
  readonly canEdit: boolean;
  readonly projects: readonly { readonly id: ProjectId; readonly name: string }[];
}
export interface AlmanacTask {
  readonly key: string;
  readonly task: ScheduledTask;
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  readonly project: string;
  readonly agent: string;
  readonly timeZone: string;
  readonly stamp: AlmanacStamp;
  readonly status: AlmanacStatus;
  readonly scheduleLabel: string;
  readonly runs: readonly ScheduledTaskRunSummary[];
  readonly latest: ScheduledTaskRunSummary | null;
  readonly canEdit: boolean;
  readonly canRun: boolean;
}
export interface AlmanacApproval {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly at: string | null;
  readonly canDecide: boolean;
  readonly unavailableReason?: string | null;
}
export interface AlmanacEvidence {
  readonly loading: boolean;
  readonly error: string | null;
  readonly approval: AlmanacApproval | null;
  readonly steps: readonly {
    readonly title: string;
    readonly output: string | null;
    readonly status: string;
    readonly at: string | null;
    readonly durationMs: number | null;
    readonly approvalId?: string;
    readonly approved?: boolean;
  }[];
  readonly result: string | null;
  readonly canStop: boolean;
  readonly busy: boolean;
  readonly decide: (id: string, allow: boolean) => void;
  readonly stop: () => void;
}
export interface AlmanacProps {
  readonly tasks: readonly AlmanacTask[];
  readonly machines: readonly AlmanacMachine[];
  readonly viewer: string;
  readonly now: number;
  readonly view: AlmanacView;
  readonly selected: AlmanacTask;
  readonly run: ScheduledTaskRunSummary | null;
  readonly deliveries: readonly ScheduledTaskWebhookDeliverySummary[];
  readonly evidence: AlmanacEvidence;
  readonly busy: boolean;
  readonly open: (row: AlmanacTask, view?: AlmanacView, run?: ScheduledTaskRunSummary) => void;
  readonly onNew: () => void;
  readonly onAdvanced: (row: AlmanacTask) => void;
  readonly onToggle: (row: AlmanacTask) => void;
  readonly onRun: (row: AlmanacTask) => void;
  readonly onThread: (row: AlmanacTask, run?: ScheduledTaskRunSummary) => void;
  readonly refresh: () => void;
}
export type AlmanacEditorProps = AlmanacProps & {
  readonly onSaved: (environmentId: EnvironmentId, task: ScheduledTask) => void;
  readonly onDraft: (schedule: ScheduledTask["schedule"] | null) => void;
};
export type AlmanacIndexProps = AlmanacProps & { readonly draft: ScheduledTask["schedule"] | null };
export type AlmanacNotice = "approval" | "failure" | "finished" | "skipped";
export type AlmanacPreferences = Readonly<
  Record<AlmanacNotice, { readonly inbox: boolean; readonly notify: boolean }>
>;
export type AlmanacInboxProps = AlmanacProps & {
  readonly skipped: readonly {
    readonly row: AlmanacTask;
    readonly delivery: ScheduledTaskWebhookDeliverySummary;
  }[];
  readonly preferences: AlmanacPreferences;
  readonly onPreferences: (next: AlmanacPreferences) => void;
};
