import {
  isPlanProposalMessage,
  isPlannedTaskMessage,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type RuntimeRequestId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type Item = OrchestrationV2ProjectedTurnItem["item"];
type ItemOf<Type extends Item["type"]> = Extract<Item, { readonly type: Type }>;

export interface ApprovalSource {
  readonly visibleTurnItems: ReadonlyArray<{ readonly item: Item }>;
  readonly runtimeRequests: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["runtimeRequests"][number], "id" | "responseCapability">
  >;
  readonly providerSessions: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["providerSessions"][number], "id" | "cwd">
  >;
}

export interface SaidBefore {
  readonly id: string;
  readonly mine: boolean;
  readonly text: string;
  readonly at: string;
}

export interface ApprovalBackground {
  /** The shell command waiting on this request, when the request belongs to one. */
  readonly command: string | null;
  /** Where the agent that asked is working. */
  readonly folder: string | null;
  readonly said: ReadonlyArray<SaidBefore>;
  /** Files this run already changed, latest first. */
  readonly files: ReadonlyArray<string>;
}

function isTypedByUser(item: Item): item is ItemOf<"user_message"> {
  return (
    item.type === "user_message" &&
    item.createdBy === "user" &&
    !item.workflowScript &&
    !item.scheduledTaskId &&
    !item.senderThreadId &&
    !item.idleCompaction &&
    !isPlanProposalMessage(item.messageId) &&
    !isPlannedTaskMessage(item.messageId) &&
    !(item.inputIntent === "queued_turn" && item.status === "pending") &&
    item.text.trim() !== ""
  );
}

export function approvalBackground(
  { visibleTurnItems, runtimeRequests, providerSessions }: ApprovalSource,
  requestId: RuntimeRequestId,
): ApprovalBackground {
  const capability = runtimeRequests.find((one) => one.id === requestId)?.responseCapability;
  const session =
    capability?.type === "live"
      ? providerSessions.find((one) => one.id === capability.providerSessionId)
      : undefined;
  const items = visibleTurnItems.map((row) => row.item);
  const at = items.findLastIndex(
    (item) => item.type === "approval_request" && item.requestId === requestId,
  );
  const asked = items[at];

  // A request's own text can be the agent's reason, and "command" requests also cover web pages and
  // subagents. Only the tool call with the same native id in the same run says which shell command
  // would run. Their nodes always differ, because every request gets a node of its own.
  const native = asked?.nativeItemRef;
  const shell = native?.nativeId
    ? items.findLast(
        (item): item is ItemOf<"command_execution"> =>
          item.type === "command_execution" &&
          item.runId === asked?.runId &&
          item.nativeItemRef?.nativeId === native.nativeId &&
          item.nativeItemRef.driver === native.driver,
      )
    : undefined;

  const before = at > 0 ? items.slice(0, at) : [];
  const run = before.filter((item) => item.runId === asked?.runId);
  const typed = run.filter(isTypedByUser);
  const shown = new Set<Item | undefined>([
    typed[0] ?? before.findLast(isTypedByUser),
    typed.at(-1),
    run.findLast((item) => item.type === "assistant_message" && item.text.trim() !== ""),
  ]);
  const said = before.flatMap((item): SaidBefore[] =>
    (item.type === "user_message" || item.type === "assistant_message") && shown.has(item)
      ? [
          {
            id: item.id,
            mine: item.type === "user_message",
            text: item.text,
            at: DateTime.formatIso(item.startedAt ?? item.updatedAt),
          },
        ]
      : [],
  );

  const files = new Set<string>();
  for (const item of run.toReversed()) {
    if (item.type !== "file_change" || item.status !== "completed" || item.toolNonExecutionKind)
      continue;
    const paths = item.changes?.map((change) => change.path) ?? [];
    for (const path of paths.length > 0 ? paths : [item.fileName]) files.add(path);
  }

  return {
    command: shell?.input.trim() ? shell.input : null,
    folder: session?.cwd ?? null,
    said,
    files: [...files],
  };
}
