import {
  KnowledgeError,
  type KnowledgeBrowseInput,
  type KnowledgeDecisionInput,
  type KnowledgeImportInput,
  type KnowledgeLookupInput,
  type KnowledgeReadInput,
  type KnowledgeReceiptInput,
  type KnowledgeSubscribeInput,
  type KnowledgeWriteInput,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { OrchestratorV2Error } from "../orchestration-v2/Orchestrator.ts";
import type { ProjectStoreV2Error } from "../orchestration-v2/ProjectStore.ts";
import type { KnowledgeVaultService } from "./KnowledgeVaultService.ts";

export function makeKnowledgeRpc(
  vault: Pick<
    KnowledgeVaultService["Service"],
    "changes" | "browse" | "importVault" | "lookup" | "read" | "receipt" | "write" | "decide"
  >,
  getProject: (id: ProjectId) => Effect.Effect<Option.Option<unknown>, ProjectStoreV2Error>,
  getThreadShell: (
    id: ThreadId,
  ) => Effect.Effect<
    Pick<OrchestrationV2ThreadShell, "projectId" | "deletedAt"> | null,
    OrchestratorV2Error
  >,
) {
  const unavailable = () =>
    new KnowledgeError({ message: "Knowledge is unavailable for this project or thread." });
  const checkScope = Effect.fn("KnowledgeRpc.checkScope")(function* ({
    projectId,
    threadId,
  }: KnowledgeSubscribeInput) {
    const project = yield* getProject(projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) return yield* unavailable();
    if (threadId !== undefined) {
      const thread = yield* getThreadShell(threadId).pipe(Effect.mapError(unavailable));
      if (thread?.projectId !== projectId || thread.deletedAt !== null) return yield* unavailable();
    }
  });

  return {
    changes: (input: KnowledgeSubscribeInput) =>
      Stream.unwrap(
        checkScope(input).pipe(
          Effect.map(() =>
            // A thread can move to another project while a remote panel remains open.
            vault.changes(input).pipe(Stream.tap(() => checkScope(input))),
          ),
        ),
      ),
    browse: (input: KnowledgeBrowseInput) => vault.browse(input),
    importVault: (input: KnowledgeImportInput) =>
      checkScope(input).pipe(Effect.andThen(() => vault.importVault(input))),
    lookup: (input: KnowledgeLookupInput) =>
      checkScope(input).pipe(Effect.andThen(() => vault.lookup(input))),
    read: (input: KnowledgeReadInput) =>
      checkScope(input).pipe(Effect.andThen(() => vault.read(input))),
    receipt: (input: KnowledgeReceiptInput) =>
      checkScope(input).pipe(Effect.andThen(() => vault.receipt(input))),
    write: (input: KnowledgeWriteInput) =>
      checkScope(input).pipe(Effect.andThen(() => vault.write(input))),
    decide: (input: KnowledgeDecisionInput) =>
      checkScope(input).pipe(Effect.andThen(() => vault.decide(input))),
  };
}
