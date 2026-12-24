import { T, msg, useGT, useMessages } from "gt-react";
import { type MessageResolver } from "~/i18n/messages";
import { type WorktreeSetupSnapshot, type WorktreeSetupStage } from "@t3tools/contracts";
import { worktreeSetupStageLabel } from "@t3tools/client-runtime/contract-labels";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleIcon,
  LaptopIcon,
  MinusIcon,
  TerminalIcon,
  XIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "lucide-react";
import { useState } from "react";

import { LiveRecovery } from "./LiveRecovery";
import { MiddleTruncate } from "../ui/middle-truncate";
import { cn } from "~/lib/utils";
import { PlanStateGlyph } from "./PlanStateGlyph";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { tickLiveDuration } from "~/lib/tickTextContent";
import { WorkLogRow } from "./WorkLog";

interface WorktreeSetupCardProps {
  snapshot: WorktreeSetupSnapshot;
  projectRoot?: string | undefined;
  onCancel: (() => void) | null;
  onWorkLocally: (() => void) | null;
  onOpenTerminal: (() => void) | null;
}

/** A finished duration, or a ticking one while setup is still running. */
function Elapsed({
  startedAt,
  endedAt,
  live,
}: {
  startedAt: string | null;
  endedAt: string | null;
  live: boolean;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const start = Date.parse(startedAt ?? "");
  if (!Number.isFinite(start)) return null;
  if (endedAt) {
    const elapsed = Date.parse(endedAt) - start;
    return Number.isFinite(elapsed) ? formatDuration(Math.max(0, elapsed), m) : null;
  }
  return live ? <span ref={tickLiveDuration(start, m, locale)} /> : null;
}

function StageIcon({ status }: { status: WorktreeSetupStage["status"] }) {
  const className = "size-4 shrink-0 stroke-2";
  switch (status) {
    case "done":
      return <CheckIcon aria-hidden className={className} />;
    case "running":
      return <PlanStateGlyph state="inProgress" />;
    case "failed":
      return <XIcon aria-hidden className={className} />;
    case "warning":
      return <CircleAlertIcon aria-hidden className={className} />;
    case "skipped":
      return <MinusIcon aria-hidden className={className} />;
    case "pending":
      return <CircleIcon aria-hidden className={className} />;
  }
}

function stageRowClassName(status: WorktreeSetupStage["status"]): string {
  switch (status) {
    case "failed":
      return "text-destructive-foreground";
    case "warning":
      return "text-warning-foreground";
    case "pending":
      return "text-secondary-label opacity-40";
    case "running":
    case "skipped":
    case "done":
      return "text-secondary-label";
  }
}

function headerLabel(snapshot: WorktreeSetupSnapshot, resolve: MessageResolver): string {
  switch (snapshot.phase) {
    case "running":
      return resolve(msg("Preparing workspace…"));
    case "done":
      return snapshot.stages.some((stage) => stage.status === "failed")
        ? resolve(msg("Worktree ready, setup script failed"))
        : resolve(msg("Worktree ready"));
    case "failed":
      return resolve(msg("Workspace setup failed"));
    case "cancelled":
      return resolve(msg("Worktree setup cancelled"));
  }
}

function StageRow({
  stage,
  setupRunning,
  setupEndedAt,
  scriptName,
}: {
  stage: WorktreeSetupStage;
  setupRunning: boolean;
  setupEndedAt: string | null;
  scriptName: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const label =
    stage.id === "setup-script" && scriptName ? scriptName : worktreeSetupStageLabel(stage.id, m);
  const running = stage.status === "running";
  const trailing =
    stage.status === "pending"
      ? null
      : stage.status === "skipped"
        ? (stage.detail ?? gt({ context: "worktree setup stage status" })`skipped`)
        : stage.id === "checkout" && running && stage.percent !== null
          ? `${stage.percent}%`
          : stage.detail;
  return (
    <WorkLogRow
      data-worktree-setup-stage={stage.id}
      data-worktree-setup-status={stage.status}
      state={running ? "running" : stage.status === "failed" ? "failed" : undefined}
      icon={<StageIcon status={stage.status} />}
      label={<span className={cn("block truncate", stageRowClassName(stage.status))}>{label}</span>}
      trailing={
        <>
          {trailing ? (
            <span dir="ltr" className="mh-act-fact">
              <span className="max-w-64 truncate">{trailing}</span>
            </span>
          ) : null}
          {stage.status !== "skipped" && stage.status !== "pending" ? (
            <span className="mh-act-fact empty:hidden">
              <Elapsed
                startedAt={stage.startedAt}
                // A stage interrupted by the setup ending stops with it.
                endedAt={stage.endedAt ?? setupEndedAt}
                live={setupRunning}
              />
            </span>
          ) : null}
        </>
      }
    />
  );
}

const OUTPUT_TAIL_LINES = 4;

function OutputTail({ lines, failed }: { lines: ReadonlyArray<string>; failed: boolean }) {
  const rows = lines.slice(-OUTPUT_TAIL_LINES);
  if (!rows.some((line) => line.trim())) return null;
  return (
    <pre className="cq-recovery-output" tabIndex={0} data-tone={failed ? "bad" : undefined}>
      {rows.join("\n")}
    </pre>
  );
}

function SetupDetails({
  snapshot,
  projectRoot,
}: Pick<WorktreeSetupCardProps, "snapshot" | "projectRoot">) {
  return (
    <dl className="mh-setup-inset mt-1 mb-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
      {projectRoot ? (
        <>
          <dt className="text-foreground/80">
            <T>Project</T>
          </dt>
          <dd className="min-w-0 font-mono">
            <MiddleTruncate value={projectRoot} className="flex" />
          </dd>
        </>
      ) : null}
      {snapshot.branch ? (
        <>
          <dt className="text-foreground/80">
            <T>Branch</T>
          </dt>
          <dd className="min-w-0 font-mono">
            <MiddleTruncate value={snapshot.branch} className="flex" />
          </dd>
        </>
      ) : null}
      {snapshot.baseRef ? (
        <>
          <dt className="text-foreground/80">
            <T context="git base branch">Base</T>
          </dt>
          <dd className="min-w-0 font-mono">
            <MiddleTruncate value={snapshot.baseRef} className="flex" />
          </dd>
        </>
      ) : null}
      {snapshot.worktreePath ? (
        <>
          <dt className="text-foreground/80">
            <T>Path</T>
          </dt>
          <dd className="min-w-0 font-mono">
            <MiddleTruncate value={snapshot.worktreePath} className="flex" />
          </dd>
        </>
      ) : null}
      {snapshot.setupScript ? (
        <>
          <dt className="text-foreground/80">
            <T context="setup script">Setup</T>
          </dt>
          <dd className="min-w-0 font-mono whitespace-pre-wrap wrap-anywhere">
            {snapshot.setupScript.command}
          </dd>
        </>
      ) : null}
    </dl>
  );
}

function CollapsedSummaryRow({ snapshot }: { snapshot: WorktreeSetupSnapshot }) {
  const m = useMessages();
  const status: WorktreeSetupStage["status"] =
    snapshot.phase === "failed" || snapshot.phase === "cancelled"
      ? "failed"
      : snapshot.stages.some((stage) => stage.id === "setup-script" && stage.status === "failed")
        ? "failed"
        : "done";
  const label = headerLabel(snapshot, m);
  return (
    <WorkLogRow
      data-worktree-setup-stage="summary"
      data-worktree-setup-status={status}
      state={status === "failed" ? "failed" : undefined}
      icon={<StageIcon status={status} />}
      label={<span className={stageRowClassName(status)}>{label}</span>}
      trailing={
        <span className="mh-act-fact empty:hidden">
          <Elapsed startedAt={snapshot.startedAt} endedAt={snapshot.endedAt} live={false} />
        </span>
      }
    />
  );
}

export function WorktreeSetupCard({
  snapshot,
  projectRoot,
  onCancel,
  onWorkLocally,
  onOpenTerminal,
  embedded = false,
}: WorktreeSetupCardProps & {
  embedded?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const running = snapshot.phase === "running";
  const checkingProject = snapshot.stages.some(
    (stage) => stage.id === "check-project" && stage.status === "running",
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const setupStage = snapshot.stages.find((stage) => stage.id === "setup-script");
  const showTerminal = onOpenTerminal && setupStage && setupStage.status !== "pending";
  const showRecovery = !embedded && (snapshot.phase !== "done" || setupStage?.status === "failed");
  const collapsed = embedded && !running;
  const stages = collapsed ? (
    <CollapsedSummaryRow snapshot={snapshot} />
  ) : (
    <div aria-live="off">
      {snapshot.stages.map((stage) => (
        <div key={stage.id}>
          <StageRow
            stage={stage}
            setupRunning={running}
            setupEndedAt={snapshot.endedAt}
            scriptName={snapshot.setupScript?.name ?? null}
          />
          {stage.id === "setup-script" &&
          (stage.status === "failed" || stage.status === "running") ? (
            <OutputTail lines={stage.tail} failed={stage.status === "failed"} />
          ) : null}
        </div>
      ))}
    </div>
  );
  const details = detailsOpen && (
    <>
      <SetupDetails snapshot={snapshot} projectRoot={checkingProject ? projectRoot : undefined} />
      {collapsed && setupStage?.status === "failed" ? (
        <>
          {setupStage.detail ? (
            <p className="mh-setup-inset mb-1 wrap-anywhere text-xs text-muted-foreground tabular-nums">
              {setupStage.detail}
            </p>
          ) : null}
          {setupStage.tail.length > 0 ? <OutputTail lines={setupStage.tail} failed /> : null}
        </>
      ) : null}
    </>
  );
  const error = snapshot.phase === "failed" ? snapshot.error : null;
  const actions = (
    <>
      {onCancel && running && !checkingProject && (
        <button type="button" className="cq-recovery-primary" onClick={onCancel}>
          <XIcon aria-hidden />
          {gt`Cancel setup`}
        </button>
      )}
      {onWorkLocally && !checkingProject && (
        <button type="button" className="cq-recovery-secondary" onClick={onWorkLocally}>
          <LaptopIcon aria-hidden />
          <T>Work locally</T>
        </button>
      )}
      {showTerminal && (
        <button type="button" className="cq-recovery-secondary" onClick={onOpenTerminal}>
          <TerminalIcon aria-hidden />
          <T>Open terminal</T>
        </button>
      )}
      <button
        type="button"
        className="cq-recovery-secondary"
        aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen((open) => !open)}
      >
        {detailsOpen ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}
        <T>Details</T>
      </button>
    </>
  );
  return (
    <section aria-label={gt`Worktree setup`} data-worktree-setup-phase={snapshot.phase}>
      {showRecovery ? (
        <LiveRecovery
          role={snapshot.phase === "failed" || setupStage?.status === "failed" ? "alert" : "status"}
          title={headerLabel(snapshot, m)}
          icon={running ? <PlanStateGlyph state="inProgress" /> : undefined}
          description={error}
          meta={
            <Elapsed startedAt={snapshot.startedAt} endedAt={snapshot.endedAt} live={running} />
          }
          actions={actions}
        >
          {stages}
          {details}
        </LiveRecovery>
      ) : (
        <>
          {stages}
          {error && <p className="mh-setup-inset mt-1 text-xs text-muted-foreground">{error}</p>}
          <div className="cq-recovery-compact">{actions}</div>
          {details}
        </>
      )}
    </section>
  );
}
