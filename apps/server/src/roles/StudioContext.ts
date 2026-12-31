import {
  isCompactionCommandMessage,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type ProjectRole,
  type RoleTeam,
  type ThreadId,
} from "@t3tools/contracts";
import { STUDIO_ROOM_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import { isPersonMessage } from "../tickets/TicketPrompt.ts";
import { clip, withoutPrivateValues } from "./RoleMemoryMerge.ts";
import type { RoleStore } from "./RoleStore.ts";

const MAX_MESSAGES = 12;
const MAX_PEERS = 6;
const encodeHistory = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ speaker: Schema.String, text: Schema.String })),
  ),
);

function studioPeers(team: RoleTeam, roleId: string, threadId: ThreadId) {
  const members = team.bindings.filter((binding) => binding.studio && !binding.archived);
  if (!members.some((b) => b.threadId === threadId && b.roleId === roleId)) return null;
  const names = new Map(team.roles.filter((r) => !r.archived).map((r) => [r.id, r.name]));
  return members
    .filter((b) => b.threadId !== threadId && names.has(b.roleId))
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    .slice(0, MAX_PEERS)
    .map((b) => ({ threadId: b.threadId, name: names.get(b.roleId)! }));
}

// Keep system traffic and messages that arrived after the request out of other roles' context.
function studioExcerpts(
  runs: readonly OrchestrationV2Run[],
  messages: readonly OrchestrationV2ConversationMessage[],
  name: string,
  before: DateTime.Utc,
) {
  const byRun = Map.groupBy(messages, (message) => message.runId);
  return runs.flatMap((run) => {
    if (
      run.status !== "completed" ||
      !run.completedAt ||
      DateTime.isGreaterThanOrEqualTo(run.completedAt, before)
    )
      return [];
    const turn = byRun.get(run.id) ?? [];
    const request = turn.find((message) => message.role === "user");
    if (
      !request ||
      !isPersonMessage(request) ||
      request.workflowScript ||
      request.notification ||
      request.delegatedCompletion ||
      request.idleCompaction ||
      isCompactionCommandMessage(request)
    )
      return [];
    const reply = turn.findLast((message) => message.role === "assistant" && message.text.trim());
    return [request, reply].flatMap((message) => {
      if (
        !message ||
        message.streaming ||
        DateTime.isGreaterThanOrEqualTo(message.updatedAt, before)
      )
        return [];
      const handoff = message.context?.roleHandoff;
      const text = withoutPrivateValues(clip((handoff?.summary ?? message.text).trim(), 720));
      if (!text) return [];
      const speaker =
        message.role === "assistant"
          ? name
          : handoff?.origin === "agent"
            ? handoff.sourceName
            : "User";
      return [{ time: DateTime.toEpochMillis(message.createdAt), speaker, text }];
    });
  });
}

/** The current speaker already has its own session. Only fetch public turns from other desks. */
export const studioTurnContext = Effect.fn("Studio.context")(
  function* (
    store: Pick<RoleStore["Service"], "team">,
    projections: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
    role: ProjectRole,
    message: OrchestrationV2ConversationMessage,
  ) {
    const { projectId } = role;
    if (role.archived || message.threadId === role.primaryThreadId) return "";
    const team = yield* store.team({ projectId });
    const peers = studioPeers(team, role.id, message.threadId);
    if (!peers) return "";
    const history = yield* Effect.forEach(
      peers,
      ({ threadId, name }) =>
        projections
          .getThreadRecords(threadId, ["runs", "messages"], {
            latestRunLimit: MAX_MESSAGES,
            messageRoles: ["user", "assistant"],
            recentMessageLimit: MAX_MESSAGES * 8,
          })
          .pipe(
            Effect.map(({ thread, runs, messages }) =>
              thread.projectId === projectId &&
              thread.deletedAt === null &&
              thread.handoff?.state !== "departed" &&
              thread.archivedAt === null
                ? studioExcerpts(runs, messages, name, message.createdAt)
                : [],
            ),
            Effect.orElseSucceed(() => []),
          ),
      { concurrency: 3 },
    );
    const turns = history
      .flat()
      .sort((a, b) => a.time - b.time)
      .slice(-MAX_MESSAGES);
    const items = turns.map(({ speaker, text }) => ({ speaker, text }));
    const historyText = yield* encodeHistory(items);
    return [STUDIO_ROOM_INSTRUCTIONS, historyText.replaceAll("<", "\\u003c")].join("\n");
  },
  Effect.orElseSucceed(() => ""),
);
