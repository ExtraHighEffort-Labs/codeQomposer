// oxlint-disable-next-line effecttsgo/node-builtin-import -- Removing the folder must fail while anything is left in it.
import * as NodeFSP from "node:fs/promises";

import {
  type DesignFileName,
  type DesignSnapshot,
  DesignSnapshotId,
  internalKnowledgeEnabled,
  KNOWLEDGE_INTERNAL_ROOT_ID,
  KnowledgeError,
  type KnowledgeNote,
  KnowledgeNoteId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { stringify } from "yaml";

import * as Config from "../config.ts";
import { designOutline, isBodyTextName } from "../design/designHtml.ts";
import { readDesignTokens } from "../design/designTokens.ts";
import { redactMcpSecrets } from "../mcp/redactSecrets.ts";
import * as Settings from "../serverSettings.ts";
import { hash, internalDirectory, internalPath } from "./KnowledgeScope.ts";
import { splitFrontmatter } from "./KnowledgeSearch.ts";
import { prepareTarget } from "./KnowledgeTransfer.ts";
import { inspectNote, makeWriter, prepareNote } from "./KnowledgeWrite.ts";

const KIND = "design-snapshot";
/** Raise when the note's text changes, so the next cleanup rewrites older copies. */
const FORMAT = 2;
const RATIONALE_LIMIT = 6_000;
const TOKEN_LIMIT = 40;

const isSnapshotId = Schema.is(DesignSnapshotId);
const makeNoteId = Schema.decodeSync(KnowledgeNoteId);
const unavailable = () =>
  new KnowledgeError({ message: "The design could not be saved to Knowledge." });

const folderOf = (threadId: ThreadId) => `designs/${hash(threadId).slice(0, 12)}`;
const fileOf = (snapshotId: DesignSnapshotId) => `design-${snapshotId}.md`;

/** A saved design's note in its project's built-in vault. Renaming the design keeps the ID. */
export const designKnowledgeNoteId = (sourceThreadId: ThreadId, snapshotId: DesignSnapshotId) =>
  makeNoteId(`${KNOWLEDGE_INTERNAL_ROOT_ID}/${folderOf(sourceThreadId)}/${fileOf(snapshotId)}`);

/** The design a note copies, only when its frontmatter agrees with where the server puts it. */
export function designNoteSource(
  id: string,
  data: object,
): Pick<KnowledgeNote, "design"> | undefined {
  const fields = data as Readonly<Record<string, unknown>>;
  const { "cq-thread": thread, "cq-snapshot": snapshotId, "cq-design-number": number } = fields;
  if (
    fields["cq-kind"] !== KIND ||
    typeof thread !== "string" ||
    !thread.trim() ||
    !isSnapshotId(snapshotId) ||
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number < 1
  )
    return undefined;
  const threadId = ThreadId.make(thread);
  if (id !== designKnowledgeNoteId(threadId, snapshotId)) return undefined;
  return { design: { threadId, snapshotId, number, approved: fields["cq-approved"] === true } };
}

const oneLine = (text: string, limit: number) =>
  text.replace(/\s+/g, " ").trim().slice(0, limit).toWellFormed();
/** Page text is quoted as plain words, so it can't add links or code to the note. */
const plain = (text: string) => text.replace(/[[\]`<>]/g, " ");

interface DesignCopy {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly snapshot: DesignSnapshot;
  readonly approved: boolean;
}
type Files = Readonly<Record<DesignFileName, string>>;

const labelOf = (number: number, name: string | undefined) => {
  const text = oneLine(redactMcpSecrets(name ?? ""), 100);
  return `Design D${number}${text && ` · ${text}`}`;
};

/** What can change after a design is saved. Its files never do. */
const keyOf = (copy: DesignCopy, role: string | null) =>
  hash(JSON.stringify([FORMAT, copy.snapshot.name, copy.approved, role])).slice(0, 16);

const designNote = Effect.fn("KnowledgeDesignMirror.note")(function* (
  copy: DesignCopy,
  role: string | null,
  files: Files,
) {
  const { snapshot, threadId, approved } = copy;
  const unnamed = yield* isBodyTextName(files["index.html"], snapshot.name).pipe(
    Effect.orElseSucceed(() => false),
  );
  const title = labelOf(snapshot.number, unnamed ? undefined : snapshot.name);
  const outline = (yield* designOutline(files["index.html"]).pipe(
    Effect.orElseSucceed((): string[] => []),
  )).map((heading) => oneLine(plain(redactMcpSecrets(heading)), 80));
  const rules = files["DESIGN.md"];
  const rationale = redactMcpSecrets(rules.slice(splitFrontmatter(rules).body)).trim();
  const prose = rationale
    .split(/\r?\n/)
    .find((line) => /[\p{L}\p{N}]/u.test(line) && !/^\s*(?:#|```|~~~|\|)/.test(line));
  const sections = oneLine(outline.join(", "), 100);
  const summary = oneLine(
    [sections, plain(prose ?? "").replace(/^\s*[-*+]\s+/, "")].filter(Boolean).join(" · "),
    180,
  );
  const tokens = readDesignTokens(files["tokens.css"], files["index.html"]);
  const section = (heading: string, lines: readonly string[]) =>
    lines.length ? `## ${heading}\n\n${lines.join("\n")}` : "";
  const tokenList = (kind: (typeof tokens)[number]["kind"]) =>
    tokens
      .filter((token) => token.kind === kind)
      .slice(0, TOKEN_LIMIT)
      .map(({ name, value }) => `- \`${name}\`: \`${oneLine(value.replaceAll("`", ""), 256)}\``);
  const header = stringify(
    {
      title,
      summary: summary || title,
      "cq-kind": KIND,
      "cq-thread": threadId,
      ...(role !== null && { "cq-source-role": role }),
      "cq-snapshot": snapshot.id,
      "cq-design-number": snapshot.number,
      "cq-approved": approved,
      "cq-copy": `v${FORMAT}-${keyOf(copy, role)}`,
    },
    { lineWidth: 0 },
  );
  const body = [
    summary || title,
    section(
      "Page outline",
      outline.map((heading) => `- ${heading}`),
    ),
    section("Palette", tokenList("color")),
    section("Typography", tokenList("font")),
    section("Sizes", tokenList("length")),
    section("Source", [
      `- Version: D${snapshot.number}${approved ? ", approved to build" : ""}`,
      `- Snapshot: \`${snapshot.id}\``,
      ...(role === null ? [] : [`- Role: @${role}`]),
      `- Chat: \`${threadId}\``,
      `- Saved: ${snapshot.createdAt} by the ${snapshot.createdBy}`,
    ]),
    section(
      "Design rules",
      rationale ? [rationale.slice(0, RATIONALE_LIMIT).toWellFormed().trimEnd()] : [],
    ),
  ];
  return `---\n${header}---\n${body.filter(Boolean).join("\n\n")}\n`;
});

/** Copies saved designs into the project's built-in vault. A failure is logged, never raised. */
export const makeDesignMirror = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* Settings.ServerSettingsService;
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const { stateDir } = yield* Config.ServerConfig;
  const writer = yield* makeWriter;

  const roleOf = Effect.fn("KnowledgeDesignMirror.roleOf")(function* (copy: DesignCopy) {
    if (!sql) return null;
    const [row] = yield* sql<{ role_id: string }>`
      SELECT role_id FROM cq_role_threads
      WHERE thread_id = ${copy.threadId} AND project_id = ${copy.projectId}
    `;
    return row?.role_id ?? null;
  });

  const write = Effect.fn("KnowledgeDesignMirror.write")(
    function* <E>(
      copy: DesignCopy & {
        readonly files: Effect.Effect<Files, E>;
        /** Leaves a copy that already has this name, approval and role alone. */
        readonly onlyOutdated: boolean;
      },
    ) {
      const { projectId, threadId, snapshot } = copy;
      const role = yield* roleOf(copy);
      // The snapshot keeps built-in Knowledge from being turned off between this check and the write.
      return yield* settings.withSettingsSnapshot((current) =>
        Effect.gen(function* () {
          if (!internalKnowledgeEnabled(current.projectSettingsOverrides[projectId]?.knowledge))
            return null;
          const target = yield* Effect.tryPromise({
            try: async () =>
              prepareTarget(
                await internalDirectory(stateDir, projectId),
                undefined,
                `${folderOf(threadId)}/${fileOf(snapshot.id)}`,
              ),
            catch: unavailable,
          });
          const id = designKnowledgeNoteId(threadId, snapshot.id);
          const existing = (yield* fs.exists(target)) ? yield* inspectNote(target) : null;
          const key = `\ncq-copy: v${FORMAT}-${keyOf(copy, role)}\n`;
          if (copy.onlyOutdated && existing?.content.includes(key)) return id;
          const content = prepareNote(null, yield* designNote(copy, role, yield* copy.files));
          if (content === undefined) return yield* unavailable();
          if (existing?.content === content) return id;
          const staged = yield* writer.stage(target, content, existing?.mode);
          yield* writer.publish(target, existing?.version ?? null, staged);
          return id;
        }),
      );
    },
    Effect.scoped,
    Effect.retry({ times: 2 }),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not mirror a design to Knowledge", { cause }).pipe(Effect.as(null)),
    ),
  );

  const pruneVault = Effect.fn("KnowledgeDesignMirror.pruneVault")(
    function* (vault: string, threadId: ThreadId, kept: ReadonlySet<DesignSnapshotId>) {
      const folder = path.join(vault, ...folderOf(threadId).split("/"));
      if (!(yield* fs.exists(folder))) return;
      const files = new Set([...kept].map(fileOf));
      for (const name of yield* fs.readDirectory(folder)) {
        const snapshotId = /^design-(.+)\.md$/.exec(name)?.[1];
        if (files.has(name) || !isSnapshotId(snapshotId)) continue;
        // Refuses a folder that leads out of the vault.
        const target = yield* Effect.tryPromise({
          try: () => prepareTarget(vault, undefined, `${folderOf(threadId)}/${name}`),
          catch: unavailable,
        });
        const { version } = yield* inspectNote(target);
        yield* writer.publish(target, version, null);
      }
      if (kept.size === 0)
        yield* Effect.promise(() => NodeFSP.rmdir(folder).catch(() => undefined));
    },
    Effect.retry({ times: 2 }),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not remove a design from Knowledge", { cause }),
    ),
  );

  const vaultOf = (projectId: ProjectId) =>
    fs.realPath(stateDir).pipe(Effect.map((root) => internalPath(root, projectId)));

  /** Removes the copies of one chat's designs that are not in `kept`, even with Knowledge off. */
  const prune = Effect.fn("KnowledgeDesignMirror.prune")(
    function* (projectId: ProjectId, threadId: ThreadId, kept: ReadonlySet<DesignSnapshotId>) {
      yield* pruneVault(yield* vaultOf(projectId), threadId, kept);
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not remove a design from Knowledge", { cause }),
    ),
  );

  /** A chat can move to another project. Removes its copies from every vault but `current`'s. */
  const pruneElsewhere = Effect.fn("KnowledgeDesignMirror.pruneElsewhere")(
    function* (threadId: ThreadId, current: ProjectId | null) {
      const vaults = path.join(yield* fs.realPath(stateDir), "knowledge-vaults");
      if (!(yield* fs.exists(vaults))) return;
      const own = current === null ? null : path.basename(yield* vaultOf(current));
      for (const name of yield* fs.readDirectory(vaults)) {
        if (name === own || !/^[0-9a-f]{64}$/.test(name)) continue;
        yield* pruneVault(path.join(vaults, name), threadId, new Set());
      }
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not remove a moved chat's designs from Knowledge", { cause }),
    ),
  );

  return { write, prune, pruneElsewhere };
});
