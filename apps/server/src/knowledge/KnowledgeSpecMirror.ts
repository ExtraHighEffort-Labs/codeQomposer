import { internalKnowledgeEnabled, KnowledgeError, type TicketState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { stringify } from "yaml";

import * as Config from "../config.ts";
import * as Settings from "../serverSettings.ts";
import { hash, internalDirectory } from "./KnowledgeScope.ts";
import { prepareTarget } from "./KnowledgeTransfer.ts";
import { inspectNote, makeWriter, prepareNote, SWARM_FOLDER } from "./KnowledgeWrite.ts";

type Board = Pick<TicketState, "projectId" | "threadId" | "spec">;

const unavailable = () =>
  new KnowledgeError({ message: "The Swarm spec could not be saved to Knowledge." });

function oneLine(text: string | undefined, limit: number) {
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, limit).toWellFormed();
}

function specNote({ threadId, spec }: Board) {
  if (!spec?.artifactId || !spec.artifactVersion || spec.publishedSpecVersion !== spec.version)
    return undefined;
  const { version, content } = spec;
  const heading = oneLine(/^#{1,6}[ \t]+(.+)$/m.exec(content)?.[1], 100);
  const prose = content
    .split(/\r?\n/)
    .find((line) => /[\p{L}\p{N}]/u.test(line) && !/^\s*#/.test(line));
  const label = `Spec v${version}`;
  // Thread titles change, so only fields fixed for this version keep a repeated write identical.
  const header = stringify(
    {
      title: heading ? `${label} · ${heading}` : label,
      summary: oneLine(prose, 180) || heading || label,
      "cq-kind": "swarm-spec",
      "cq-thread": threadId,
      "cq-spec-version": version,
      "cq-artifact-id": spec.artifactId,
      "cq-artifact-version": spec.artifactVersion,
    },
    { lineWidth: 0 },
  );
  return {
    name: `${SWARM_FOLDER}/${hash(threadId).slice(0, 12)}/spec-v${version}.md`,
    content: `---\n${header}---\n${content}`,
  };
}

/** Copies a published spec into the project's built-in vault. A failure is logged, never raised. */
export const makeSpecMirror = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* Settings.ServerSettingsService;
  const { stateDir } = yield* Config.ServerConfig;
  const writer = yield* makeWriter;

  return Effect.fn("KnowledgeSpecMirror.mirror")(
    function* (board: Board) {
      const note = specNote(board);
      if (!note) return;
      const { projectId } = board;
      // The snapshot keeps built-in Knowledge from being turned off between this check and the write.
      yield* settings.withSettingsSnapshot((current) =>
        Effect.gen(function* () {
          if (!internalKnowledgeEnabled(current.projectSettingsOverrides[projectId]?.knowledge))
            return;
          const content = prepareNote(null, note.content);
          if (content === undefined) return yield* unavailable();
          const target = yield* Effect.tryPromise({
            try: async () =>
              prepareTarget(await internalDirectory(stateDir, projectId), undefined, note.name),
            catch: unavailable,
          });
          const existing = (yield* fs.exists(target)) ? yield* inspectNote(target) : null;
          if (existing?.content === content) return;
          const staged = yield* writer.stage(target, content, existing?.mode);
          yield* writer.publish(target, existing?.version ?? null, staged);
        }),
      );
    },
    Effect.scoped,
    Effect.retry({ times: 2 }),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not mirror a Swarm spec to Knowledge", { cause }),
    ),
  );
});
