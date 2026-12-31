import type { OrchestrationV2TurnItem, TicketState, TicketVerification } from "@t3tools/contracts";
import { isSameOrInsideProjectPath, normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { GitVcsDriver } from "../vcs/GitVcsDriver.ts";

export type TicketGit = Pick<GitVcsDriver["Service"], "statusDetailsLocal">;
type CommandItem = Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;

export const cleanTicketHead = Effect.fn("Tickets.cleanHead")(function* (
  git: TicketGit,
  cwd: string,
) {
  const status = yield* git
    .statusDetailsLocal(cwd, {
      fullStatCheck: true,
      includeDivergence: false,
      includeBranchChanges: false,
      includeNumstat: false,
    })
    .pipe(Effect.orElseSucceed(() => undefined));
  return status?.isRepo && !status.hasWorkingTreeChanges ? status.headSha : undefined;
});

export function ticketChecks(
  items: readonly OrchestrationV2TurnItem[],
  threadId: TicketState["threadId"],
  head: string,
  submittedAt: string | undefined,
): TicketVerification["checks"] {
  const after = Date.parse(submittedAt ?? "");
  if (!Number.isFinite(after)) return [];
  return items.flatMap((item) => {
    if (
      item.type !== "command_execution" ||
      item.threadId !== threadId ||
      !item.runId ||
      !item.startedAt ||
      !item.completedAt ||
      !item.swarmCheck ||
      item.swarmCheck.headSha !== head ||
      item.parentItemId ||
      item.monitor ||
      item.toolNonExecutionKind ||
      item.outputIndicatesDenial ||
      (item.exitCode == null) !== (item.swarmCheck.confirmedBy === "claude") ||
      !item.input.trim() ||
      (item.status !== "completed" && item.status !== "failed") ||
      ((item.exitCode === 0 || item.exitCode == null) &&
        (item.status !== "completed" || item.outputIndicatesFailure)) ||
      !(Date.parse(item.swarmCheck.observedAt) > after) ||
      !(DateTime.toEpochMillis(item.startedAt) > after) ||
      DateTime.toEpochMillis(item.completedAt) < DateTime.toEpochMillis(item.startedAt)
    )
      return [];
    return [
      {
        itemId: item.id,
        command: item.input,
        ...(item.exitCode === undefined
          ? { exitCode: null, confirmedBy: "claude" as const }
          : { exitCode: item.exitCode }),
        outputTail: (item.output ?? "").trimEnd().slice(-1000),
      },
    ];
  });
}

interface CommandStart {
  readonly command: string;
  readonly cwd: string;
  readonly headSha: string | undefined;
  readonly observedAt: DateTime.Utc;
  readonly startedAt: CommandItem["startedAt"];
  readonly result?: {
    readonly outcome: number | "claude";
    readonly status: "completed" | "failed";
  };
}

function commandText(input: string) {
  const text = input.trim().replaceAll("\r\n", "\n");
  // OpenCode 2 emits an empty JSON object before the native tool arguments arrive.
  return text === "{}" ? "" : text;
}

export function makeTicketCommandCapture(git: TicketGit) {
  const starts = new Map<string, CommandStart>();
  return Effect.fn("Tickets.captureCommand")(function* (
    item: CommandItem,
    root: string | undefined,
    cwd = root,
    unconfirmed = false,
    commandSuccess?: "claude",
  ) {
    const { swarmCheck: _untrusted, ...clean } = item;
    if (!item.runId) return clean;
    const key = [
      item.threadId,
      item.runId,
      item.providerThreadId ?? "",
      item.providerTurnId ?? "",
      item.id,
    ]
      .map((id) => id.length + ":" + id)
      .join("");
    const start = starts.get(key);
    const path = cwd === "." || cwd === "./" || cwd === ".\\" ? root : cwd;
    if (
      !root ||
      !path ||
      !isSameOrInsideProjectPath(root, path) ||
      path.replaceAll("\\", "/").split("/").includes("..") ||
      item.parentItemId ||
      item.monitor ||
      item.toolNonExecutionKind ||
      item.outputIndicatesDenial
    ) {
      starts.delete(key);
      return clean;
    }

    const command = commandText(item.input);
    const directory = normalizeProjectPathForComparison(path);
    const active =
      item.status === "pending" || item.status === "running" || item.status === "waiting";
    if (active && unconfirmed) return clean;
    if (active && !start) {
      const observedAt = yield* DateTime.now;
      const headSha = yield* cleanTicketHead(git, path);
      starts.set(key, { command, cwd: directory, headSha, observedAt, startedAt: item.startedAt });
      if (starts.size > 512) starts.delete(starts.keys().next().value!);
      return clean;
    }
    // Only a live, server-observed start can anchor a check, including on reconnect.
    if (!start?.headSha) {
      if (!active) starts.delete(key);
      return clean;
    }
    // The first streaming event can precede both the command and its working directory.
    const bindDirectory = !start.command && command && directory !== start.cwd;
    if (
      (directory !== start.cwd &&
        (!bindDirectory || (yield* cleanTicketHead(git, path)) !== start.headSha)) ||
      (command && start.command && command !== start.command)
    ) {
      if (active) starts.set(key, { ...start, headSha: undefined });
      else starts.delete(key);
      return clean;
    }
    if (active) {
      if (command && !start.command) starts.set(key, { ...start, command, cwd: directory });
      return clean;
    }
    const { status, exitCode } = item;
    const outcome = exitCode ?? commandSuccess;
    if (
      !command ||
      (status !== "completed" && status !== "failed") ||
      (commandSuccess !== undefined && exitCode !== undefined) ||
      ((outcome === 0 || outcome === "claude") &&
        (status === "failed" || item.outputIndicatesFailure)) ||
      (start.result &&
        (status !== start.result.status ||
          item.outputIndicatesFailure ||
          (outcome !== undefined && outcome !== start.result.outcome)))
    ) {
      starts.delete(key);
      return clean;
    }

    // ACP may close a tool before its terminal reports an exit, or send another status-only update.
    const confirmed = unconfirmed || outcome === undefined ? start.result?.outcome : outcome;
    if (confirmed === undefined || !item.completedAt) {
      if (status === "failed" || item.outputIndicatesFailure) starts.delete(key);
      else if (!start.command) starts.set(key, { ...start, command, cwd: directory });
      return clean;
    }
    if (!start.result) {
      if ((yield* cleanTicketHead(git, path)) !== start.headSha) {
        starts.delete(key);
        return clean;
      }
      starts.set(key, {
        ...start,
        command,
        cwd: directory,
        result: { status, outcome: confirmed },
      });
    }
    const observedAt = DateTime.formatIso(
      start.startedAt && DateTime.isLessThan(start.startedAt, start.observedAt)
        ? start.startedAt
        : start.observedAt,
    );
    return {
      ...clean,
      ...(typeof confirmed === "number" ? { exitCode: confirmed } : {}),
      startedAt: item.startedAt ?? start.startedAt ?? start.observedAt,
      swarmCheck: {
        headSha: start.headSha,
        observedAt,
        ...(confirmed === "claude" ? { confirmedBy: confirmed } : {}),
      },
    };
  });
}
