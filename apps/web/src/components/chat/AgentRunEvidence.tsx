import { useAtomValue } from "@effect/atom-react";
import type { OrchestrationV2TurnItem, ScopedThreadRef } from "@t3tools/contracts";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import { isHostPath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, FileCodeIcon, GitCompareIcon } from "lucide-react";
import { useContext, useState } from "react";
import { useRightPanelStore } from "../../rightPanelStore";
import { useThreadVisibleTurnItems } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { AgentRunsContext, type AgentRun } from "./AgentRuns";
import { completedChildReply } from "./agentFamily.logic";
import { CommandOutputPanel, useCommandOutputStreaming } from "./CommandOutputPanel";
import "./AgentRunEvidence.css";

function RunTime({ at }: { at: DateTime.Utc }) {
  const date = new Date(DateTime.toEpochMillis(at));
  return (
    <time dateTime={date.toISOString()} aria-label={date.toLocaleString()}>
      {date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
    </time>
  );
}

function RunStatus({ status, needs }: { status: AgentRun["status"]; needs?: AgentRun["needs"] }) {
  const gt = useGT();
  const labels = {
    idle: gt`Idle`,
    pending: gt`Pending`,
    running: gt`Running`,
    waiting: gt`Waiting`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    cancelled: gt`Cancelled`,
    interrupted: gt`Interrupted`,
  };
  return (
    <span data-run-state={needs ?? status}>
      {needs === "answer"
        ? gt`Needs an answer`
        : needs === "approval"
          ? gt`Needs approval`
          : labels[status]}
    </span>
  );
}

function excerpt(text: string, limit = 1200) {
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

function EvidenceFile({
  thread,
  workspaceRoot,
  path,
  line,
}: {
  thread: ScopedThreadRef;
  workspaceRoot: string | undefined;
  path: string;
  line?: number | undefined;
}) {
  const normalized = path.replaceAll("\\", "/");
  const relative = isHostPath(normalized)
    ? workspaceRelativeFilePath(normalized, workspaceRoot)
    : normalized;
  if (
    !relative ||
    relative === "." ||
    isHostPath(relative) ||
    relative.includes(":") ||
    relative.split("/").includes("..")
  )
    return <code>{path}</code>;
  return (
    <button
      type="button"
      data-run-file=""
      onClick={() => useRightPanelStore.getState().openFile(thread, relative, line)}
    >
      <FileCodeIcon size={14} />
      <span>
        {relative}
        {line ? `:${line}` : null}
      </span>
      <ArrowUpRightIcon size={13} />
    </button>
  );
}

function Step({
  item,
  thread,
  workspaceRoot,
  showOutput,
  latest,
}: {
  item: OrchestrationV2TurnItem;
  thread: ScopedThreadRef;
  workspaceRoot: string | undefined;
  showOutput: boolean;
  latest: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? latest;
  const output =
    item.type === "command_execution" && !item.outputOmitted ? commandItemOutput(item) : null;
  const patch = item.type === "file_change" ? item.diffStr || item.newStr : null;
  return (
    <li>
      <header>
        <RunTime at={item.completedAt ?? item.startedAt ?? item.updatedAt} />
        <RunStatus status={item.status} />
        {item.type === "command_execution" && item.exitCode !== undefined ? (
          <code>{gt`Exit ${{ code: item.exitCode }}`}</code>
        ) : null}
      </header>
      {item.type === "command_execution" ? (
        <>
          <pre data-run-command="">{excerpt(item.input, 600)}</pre>
          {output ? (
            <pre>{output.length > 1200 ? "…" + output.slice(-1200) : output}</pre>
          ) : showOutput && item.providerTurnId !== null ? (
            <>
              <button
                type="button"
                data-run-output=""
                aria-expanded={open}
                onClick={() => setExpanded(!open)}
              >
                {open ? gt`Hide output` : gt`Show output`}
              </button>
              {open && (
                <CommandOutputPanel
                  environmentId={thread.environmentId}
                  threadId={thread.threadId}
                  itemId={item.id}
                />
              )}
            </>
          ) : null}
        </>
      ) : item.type === "file_change" ? (
        <>
          <EvidenceFile thread={thread} workspaceRoot={workspaceRoot} path={item.fileName} />
          {patch ? (
            <pre data-run-patch="">
              {Array.from(excerpt(patch).matchAll(/[^\n]*\n|[^\n]+$/g))
                .slice(0, 14)
                .map((match) => (
                  <span key={match.index} data-sign={item.diffStr ? match[0][0] : undefined}>
                    {match[0]}
                  </span>
                ))}
            </pre>
          ) : null}
        </>
      ) : item.type === "file_search" ? (
        <>
          <code>{item.pattern || item.title || gt`File search`}</code>
          {item.results?.slice(0, 2).map((result) => (
            <div key={JSON.stringify([result.fileName, result.line, result.column])}>
              <EvidenceFile
                thread={thread}
                workspaceRoot={workspaceRoot}
                path={result.fileName}
                line={result.line}
              />
              {result.preview ? <pre>{excerpt(result.preview, 300)}</pre> : null}
            </div>
          ))}
        </>
      ) : item.type === "dynamic_tool" ? (
        <code>{item.title || item.toolName || gt`Tool call`}</code>
      ) : null}
    </li>
  );
}

function RunWork({
  run,
  thread,
  workspaceRoot,
}: {
  run: AgentRun;
  thread: ScopedThreadRef;
  workspaceRoot: string | undefined;
}) {
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(thread)) ?? {
    userInputs: [],
    approvals: [],
  };
  const items = useThreadVisibleTurnItems(thread);
  const streamsOutput = useCommandOutputStreaming(thread.environmentId);
  const recent: OrchestrationV2TurnItem[] = [];
  const files = new Set<string>();
  for (let i = items.length - 1; i >= 0 && recent.length < 12; i--) {
    const row = items[i];
    if (!row || row.visibility === "inherited" || row.sourceThreadId !== thread.threadId) continue;
    const item = row.item;
    if (item.type === "checkpoint" || item.type === "file_change") {
      for (const file of item.type === "checkpoint"
        ? item.files
        : (item.changes ?? [{ path: item.fileName }])) {
        if (files.size >= 8) break;
        files.add(file.path);
      }
    }
    if (
      item.type === "command_execution" ||
      item.type === "file_change" ||
      item.type === "file_search" ||
      item.type === "dynamic_tool"
    )
      recent.push(item);
  }
  const family = useContext(AgentRunsContext);
  const latestCommand = recent.find((item) => item.type === "command_execution");
  const others = family?.runs.filter((other) => other.agent.id !== run.agent.id) ?? [];
  const summary =
    run.status === "completed" || run.status === "failed"
      ? (run.agent.result ?? completedChildReply(run, items))
      : null;
  return (
    <div data-agent-evidence="" key={run.agent.id}>
      <header>
        <strong>{run.title}</strong>
        <span>{run.provider}</span>
        <RunStatus status={run.status} needs={run.needs} />
        <RunTime at={run.agent.updatedAt} />
      </header>
      {requests.userInputs.map((input) => (
        <section data-run-question="" key={input.requestId}>
          <h3>
            <T>Question</T>
          </h3>
          {input.questions.map((q) => (
            <p key={q.id}>{q.question}</p>
          ))}
        </section>
      ))}
      {requests.approvals.map((approval) => (
        <section data-run-question="" key={approval.requestId}>
          <h3>
            <T>Approval</T>
          </h3>
          <p>{approval.detail || approval.reason || approval.requestKind}</p>
        </section>
      ))}
      <div data-run-columns="">
        <div>
          {run.agent.prompt ? (
            <section>
              <h3>
                <T>Original task</T>
                {run.taskStartedAt ? <RunTime at={run.taskStartedAt} /> : null}
              </h3>
              <p>{run.agent.prompt}</p>
            </section>
          ) : null}
          {summary ? (
            <section>
              <h3>
                <T>Result</T>
              </h3>
              <p>{summary}</p>
            </section>
          ) : run.detail && !requests.userInputs.length && !requests.approvals.length ? (
            <section>
              <h3>
                <T>Latest update</T>
              </h3>
              <p>{run.detail}</p>
            </section>
          ) : null}
          <section data-run-log="">
            <h3>
              <T>Recent activity</T>
            </h3>
            {recent.length ? (
              <ol>
                {recent.map((item) => (
                  <Step
                    key={item.id}
                    thread={thread}
                    workspaceRoot={workspaceRoot}
                    item={item}
                    showOutput={streamsOutput}
                    latest={item === latestCommand}
                  />
                ))}
              </ol>
            ) : (
              <p>
                <T>No recent actions to show.</T>
              </p>
            )}
          </section>
        </div>
        <aside>
          {files.size ? (
            <section>
              <h3>
                <T>Recent files</T>
              </h3>
              {Array.from(files, (path) => (
                <EvidenceFile
                  key={path}
                  thread={thread}
                  workspaceRoot={workspaceRoot}
                  path={path}
                />
              ))}
              <button
                type="button"
                data-run-changes=""
                onClick={() => useRightPanelStore.getState().open(thread, "diff")}
              >
                <GitCompareIcon size={14} />
                <T>Open changes</T>
              </button>
            </section>
          ) : null}
          {others.length ? (
            <section>
              <h3>
                <T>Other runs</T>
              </h3>
              {others.map((other) => (
                <button
                  type="button"
                  data-run-other=""
                  key={other.agent.id}
                  disabled={!other.ref}
                  onClick={() => family?.onFollow(other)}
                >
                  <strong>{other.title}</strong>
                  <RunTime at={other.agent.updatedAt} />
                  <RunStatus status={other.status} needs={other.needs} />
                </button>
              ))}
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

export function AgentRunEvidence({ workspaceRoot }: { workspaceRoot: string | undefined }) {
  const run = useContext(AgentRunsContext)?.selected;
  return run?.ref ? (
    <RunWork run={run} thread={run.ref} workspaceRoot={workspaceRoot} />
  ) : (
    <div data-agent-evidence="" role="status">
      <p>
        <T>Run details are unavailable. You can still read this conversation.</T>
      </p>
    </div>
  );
}
