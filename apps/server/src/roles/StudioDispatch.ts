import {
  CommandId,
  type KnowledgeNoteId,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type RoleBinding,
  RoleError,
  type ServerSettings,
  type StudioSendInput,
  type ThreadId,
  visibleFeatures,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { inInternalFolder, ROLES_FOLDER } from "../knowledge/KnowledgeScope.ts";
import type { KnowledgeVaultService } from "../knowledge/KnowledgeVaultService.ts";
import type { CommandReceiptStoreV2 } from "../orchestration-v2/CommandReceiptStore.ts";

const refuse = (message: string) => new RoleError({ message });

export const RECIPIENT_PROBLEMS = {
  unknown: "No role in this project matches that mention. Check the name and retry.",
  ambiguous: "More than one role matches that mention. Use the role's ID and retry.",
  empty: "Write a message for the role.",
  multiple: "Mention one role at a time.",
  unavailable: "No active role can take this message. Restore or add one, then retry.",
} as const;

export const requireStudio = ({ features }: Pick<ServerSettings, "features">) =>
  visibleFeatures(features).studioRoom
    ? Effect.void
    : Effect.fail(refuse("Studio Room is off. Turn it on in Settings → Features."));

/** The chat a role works in for the Studio Room. An archived one is history. */
export const studioThread = (bindings: readonly RoleBinding[], roleId: string) =>
  bindings.find((binding) => binding.studio && binding.roleId === roleId && !binding.archived)
    ?.threadId;

export const isStudioThread = (bindings: readonly RoleBinding[], threadId: ThreadId) =>
  bindings.some((binding) => binding.studio && binding.threadId === threadId);

/** Role instructions and memory reach a chat only as its own role's context, never as a pick. */
export const checkStudioNotes = Effect.fn("StudioDispatch.checkNotes")(function* (
  vault: Pick<KnowledgeVaultService["Service"], "read">,
  projectId: ProjectId,
  noteIds: readonly KnowledgeNoteId[],
) {
  const unique = Array.from(new Set(noteIds));
  for (const noteId of unique) {
    if (inInternalFolder(noteId, ROLES_FOLDER)) {
      return yield* refuse("A role's instructions and memory can't be attached.");
    }
    yield* vault
      .read({ projectId, noteId })
      .pipe(Effect.mapError(() => refuse("An attached note is not in this project's Knowledge.")));
  }
  return unique;
});

/** Where an earlier attempt delivered this post, or the command the next attempt uses. */
export const findStudioDelivery = Effect.fn("StudioDispatch.findDelivery")(function* (
  receipts: Pick<CommandReceiptStoreV2["Service"], "getByCommandId">,
  { projectId, requestId }: Pick<StudioSendInput, "projectId" | "requestId">,
) {
  const post = `${projectId}:${requestId}`;
  for (let attempt = 1; ; attempt++) {
    // A refused command replays its refusal forever, so a retry after one needs a new ID.
    const commandId = CommandId.make(
      attempt === 1 ? `studio:${post}` : `studio-retry:${attempt}:${post}`,
    );
    const receipt = yield* receipts
      .getByCommandId(commandId)
      .pipe(Effect.mapError(() => refuse("Could not read this message's delivery. Retry.")));
    if (Option.isNone(receipt)) return { commandId, threadId: null };
    if (receipt.value.status === "accepted") {
      return { commandId, threadId: receipt.value.threadId };
    }
  }
});

interface StudioDefaults {
  readonly runtimeMode: OrchestrationV2ThreadShell["runtimeMode"];
  readonly design: boolean;
}

/** What the chat has to change to work as its role's card says now. */
export function cardChanges(
  thread: Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode" | "design">,
  { runtimeMode, design }: StudioDefaults,
) {
  return [
    ...(thread.runtimeMode === runtimeMode
      ? []
      : [{ type: "thread.runtime-mode.set" as const, runtimeMode }]),
    ...(thread.interactionMode === "default"
      ? []
      : [{ type: "thread.interaction-mode.set" as const, interactionMode: "default" as const }]),
    ...((thread.design?.mode === "design") === design
      ? []
      : [
          {
            type: "thread.design.set" as const,
            design: { mode: design ? ("design" as const) : ("code" as const) },
          },
        ]),
  ];
}
