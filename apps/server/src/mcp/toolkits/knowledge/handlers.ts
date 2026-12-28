import {
  knowledgeCitation,
  type KnowledgeWriteInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { KnowledgeVaultService } from "../../../knowledge/KnowledgeVaultService.ts";
import { readDesignTurn } from "../../designTurn.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertLiveCaller, readCaller } from "../../threadAccess.ts";
import { KnowledgeToolkit } from "./tools.ts";

const denied = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "This thread cannot use that Knowledge tool.",
  });

const caller = Effect.fn("KnowledgeToolkit.caller")(function* (
  operation: "read" | "capture" | "edit",
) {
  const context = yield* readCaller();
  const { scope, caller: thread, threads } = context;
  if (!scope.thread || !thread || !scope.capabilities.has("knowledge")) return yield* denied();
  yield* assertLiveCaller(context);
  let design = false;
  if (operation !== "read") {
    if (
      scope.knowledgeWrite === undefined ||
      (operation === "edit" && scope.knowledgeWrite !== "all") ||
      scope.thread.subagent ||
      thread.lineage.relationshipToParent === "subagent" ||
      thread.activeRunId === null ||
      thread.interactionMode === "plan"
    ) {
      return yield* denied();
    }
    yield* assertNotLinked(context, "write project notes");
    const { run, pill } = yield* readDesignTurn(threads, thread.id);
    design =
      scope.knowledgeWrite === "capture" || (run === null ? pill : run.design?.mode) === "design";
    if (design && operation !== "capture") return yield* denied();
  }
  return { projectId: thread.projectId, threadId: thread.id, runId: thread.activeRunId, design };
});

const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "Knowledge request failed. Check the project mapping, note access and revision.",
  });

const make = Effect.gen(function* () {
  const vault = yield* KnowledgeVaultService;
  const search = Effect.fn("KnowledgeToolkit.search")(function* (query: string, limit?: number) {
    const { projectId } = yield* caller("read");
    const matches = yield* vault
      .search({ projectId, query, ...(limit === undefined ? {} : { limit }) })
      .pipe(Effect.mapError(unavailable));
    return {
      results: matches.map(({ note, snippet }) => ({
        noteId: note.id,
        citation: knowledgeCitation(note.id),
        title: note.title,
        snippet,
      })),
    };
  });
  const write = Effect.fn("KnowledgeToolkit.write")(function* (
    input: Omit<KnowledgeWriteInput, "projectId" | "threadId">,
  ) {
    const { design, projectId, threadId } = yield* caller(
      input.noteId === undefined ? "capture" : "edit",
    );
    const { noteId, title, status } = yield* vault
      .write({ ...input, projectId, threadId }, design ? { design: true } : undefined)
      .pipe(Effect.mapError(unavailable));
    return { noteId, title, status };
  });
  return {
    knowledge_search: McpToolAccess.readsAsCaller(({ query, limit }) => search(query, limit)),
    knowledge_list: McpToolAccess.readsAsCaller(({ limit }) => search("", limit)),
    knowledge_read: McpToolAccess.readsAsCaller(({ noteId }) =>
      Effect.gen(function* () {
        const { projectId, threadId, runId } = yield* caller("read");
        const { note, revision, content } = yield* vault
          .readForTurn({ projectId, threadId, runId, noteId })
          .pipe(Effect.mapError(unavailable));
        return {
          noteId: note.id,
          citation: knowledgeCitation(note.id),
          title: note.title,
          revision,
          content,
        };
      }),
    ),
    knowledge_capture: McpToolAccess.actsAsCaller(({ title, content }) =>
      write({ title, content }),
    ),
    knowledge_propose_edit: McpToolAccess.actsAsCaller(({ noteId, revision, title, content }) =>
      write({ noteId, revision, title, content }),
    ),
  } satisfies McpToolAccess.Handlers<typeof KnowledgeToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(KnowledgeToolkit, make);
