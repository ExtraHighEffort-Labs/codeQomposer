import {
  isDelegatedAppThread,
  KNOWLEDGE_MAX_NOTE_BYTES,
  knowledgeCitation,
  type KnowledgeWriteInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { KnowledgeVaultService } from "../../../knowledge/KnowledgeVaultService.ts";
import { ROLE_MEMORY_TOO_LONG } from "../../../knowledge/KnowledgeWrite.ts";
import { RoleStore } from "../../../roles/RoleStore.ts";
import { readDesignTurn } from "../../designTurn.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { textPageEnd } from "../../resultPages.ts";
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
  return {
    projectId: thread.projectId,
    threadId: thread.id,
    runId: thread.activeRunId,
    design,
    delegated: scope.thread.subagent === true || isDelegatedAppThread(thread),
  };
});

const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "Knowledge request failed. Check the project mapping, note access and revision.",
  });

/** Notes too long to write here are cut, so one read cannot fill the conversation. */
function readable(content: string) {
  const end = textPageEnd(content, 0, KNOWLEDGE_MAX_NOTE_BYTES);
  return end >= content.length
    ? content
    : content.slice(0, end) +
        "\n\n[This note is longer than one read. Use knowledge_search to find later sections.]";
}

const make = Effect.gen(function* () {
  const vault = yield* KnowledgeVaultService;
  const roles = yield* Effect.serviceOption(RoleStore);
  // Delegated work never takes on a role, and an unreadable role shows no memory at all.
  const readerFor = Effect.fn("KnowledgeToolkit.readerFor")(function* (
    thread: Effect.Success<ReturnType<typeof caller>>,
  ) {
    if (thread.delegated || Option.isNone(roles)) return { roleId: null };
    const { projectId, threadId } = thread;
    return yield* roles.value.forThread({ projectId, threadId }).pipe(
      Effect.map((role) => ({ roleId: role?.id ?? null })),
      Effect.orElseSucceed(() => ({ roleId: null })),
    );
  });
  const search = Effect.fn("KnowledgeToolkit.search")(function* (query: string, limit?: number) {
    const thread = yield* caller("read");
    const { projectId } = thread;
    const reader = yield* readerFor(thread);
    const matches = yield* vault
      .search({ projectId, query, reader, ...(limit === undefined ? {} : { limit }) })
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
    const thread = yield* caller(input.noteId === undefined ? "capture" : "edit");
    const { design, projectId, threadId } = thread;
    const reader = yield* readerFor(thread);
    const { noteId, title, status } = yield* vault
      .write({ ...input, projectId, threadId }, { reader, ...(design ? { design: true } : {}) })
      .pipe(
        Effect.mapError(({ message }) =>
          message === ROLE_MEMORY_TOO_LONG
            ? new OrchestratorMcpFailure({ code: "invalid_request", message })
            : unavailable(),
        ),
      );
    return { noteId, title, status };
  });
  return {
    knowledge_search: McpToolAccess.readsAsCaller(({ query, limit }) => search(query, limit)),
    knowledge_list: McpToolAccess.readsAsCaller(({ limit }) => search("", limit)),
    knowledge_read: McpToolAccess.readsAsCaller(({ noteId }) =>
      Effect.gen(function* () {
        const thread = yield* caller("read");
        const { projectId, threadId, runId } = thread;
        const reader = yield* readerFor(thread);
        const { note, revision, content } = yield* vault
          .readForTurn({ projectId, threadId, runId, noteId, reader })
          .pipe(Effect.mapError(unavailable));
        return {
          noteId: note.id,
          citation: knowledgeCitation(note.id),
          title: note.title,
          revision,
          content: readable(content),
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
