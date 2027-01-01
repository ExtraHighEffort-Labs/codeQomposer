import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  knowledgeRoleMemoryNoteId,
  type ProjectId,
  type RoleCardDraft,
  RoleError,
  type RoleRef,
  type ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { runMigrations } from "../src/persistence/Migrations.ts";
import * as RoleFiles from "../src/roles/RoleFiles.ts";
import * as RoleMemory from "../src/roles/RoleMemory.ts";
import * as RoleStore from "../src/roles/RoleStore.ts";

import * as McpGateway from "../src/mcp/McpGateway.ts";
import * as McpClientOAuth from "../src/mcp/McpClientOAuth.ts";
import * as Secrets from "../src/auth/ServerSecretStore.ts";
import { FetchHttpClient } from "effect/http";

export const gatewayLayer = McpGateway.layer.pipe(
  Layer.provide(McpClientOAuth.layer),
  Layer.provide(Secrets.layer),
  Layer.provide(FetchHttpClient.layer),
);

export const draft = (slug: string, instructions = `Act as ${slug}.`): RoleCardDraft => ({
  slug,
  name: slug,
  shortLabel: "R",
  modelSelection: null,
  permissionMode: "read-only",
  workspaceMode: "code",
  sessionCadence: "continuous",
  autoRefreshMemory: false,
  instructions,
});

export type Notes = Map<string, string>;
export const noteKey = (project: ProjectId, slug: string) => `${project}/${slug}`;

/** Keeps memory in this process and hands each pass to `onPass` instead of reading the chat. */
export const layerMemory = (onPass: (pass: RoleMemory.MemoryPass) => void = () => {}) =>
  Layer.sync(RoleMemory.RoleMemory, () => {
    const saved: Notes = new Map();
    const read = ({ projectId, roleId }: RoleRef) =>
      Effect.sync(() => {
        const content = saved.get(noteKey(projectId, roleId)) ?? null;
        return {
          projectId,
          roleId,
          path: knowledgeRoleMemoryNoteId(roleId),
          content: content ?? "",
          revision: content,
          updatedAt: null,
          automatic: true,
        };
      });
    return {
      read,
      changes: (role) => Stream.fromEffect(read(role)),
      save: (input) =>
        Effect.suspend(() => {
          saved.set(noteKey(input.projectId, input.roleId), input.content);
          return read(input);
        }),
      refresh: (pass) =>
        Effect.sync(() => {
          onPass(pass);
          return { status: "updated", source: "fallback" };
        }),
      capture: (pass) => Effect.sync(() => onPass(pass)),
    };
  });

export const seedRoleThreads = Effect.fn("RoleFixtures.seedRoleThreads")(function* (
  projectId: ProjectId,
  threadIds: readonly ThreadId[],
) {
  const sql = yield* SqlClient.SqlClient;
  for (const threadId of threadIds) {
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES (${threadId}, ${projectId}, 'Role', 'codex', 'auto', 'default', '', '', '{}')
    `;
  }
});

type SqlHook = Effect.Effect<unknown, SqlError, SqlClient.SqlClient>;

/** Keeps the roles' notes in this process. */
const layerFiles = (notes: Notes, afterWrite?: SqlHook) =>
  Layer.effect(
    RoleFiles.RoleFiles,
    Effect.map(SqlClient.SqlClient, (sql) => ({
      invalidate: () => Effect.void,
      onRoleGuidance: () => Effect.void,
      readMemory: (input) =>
        Effect.sync(() => {
          const content = notes.get(noteKey(input.projectId, `${input.slug}.memory`));
          return content === undefined ? null : { content, modifiedAt: 0 };
        }),
      writeMemory: () => Effect.void,
      read: (input) => Effect.sync(() => notes.get(noteKey(input.projectId, input.slug)) ?? null),
      write: Effect.fnUntraced(function* ({ projectId: project, slug, before, content }) {
        const key = noteKey(project, slug);
        if ((notes.get(key) ?? null) !== before) {
          return yield* new RoleError({ message: "changed" });
        }
        notes.set(key, content);
        yield* (afterWrite ?? Effect.void).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.orDie,
        );
        const rollback = Effect.sync(() => {
          if (notes.get(key) !== content) return;
          if (before === null) notes.delete(key);
          else notes.set(key, before);
        });
        return { rollback };
      }),
    })),
  );

/** The real store over the database a test already has, with that database's threads. */
export const layerStore = Layer.suspend(() =>
  RoleStore.layer.pipe(Layer.provide(layerFiles(new Map())), Layer.provide(NodeCrypto.layer)),
);

/** `beforeStore` runs once the schema exists, and `afterWrite` once an instructions note is saved. */
export const setup = (
  notes: Notes = new Map(),
  threads?: { projectId: ProjectId; threadIds: readonly ThreadId[] },
  hooks: { readonly beforeStore?: SqlHook; readonly afterWrite?: SqlHook } = {},
) =>
  RoleStore.layer.pipe(
    Layer.provide(layerFiles(notes, hooks.afterWrite)),
    Layer.provide(NodeCrypto.layer),
    Layer.provideMerge(
      Layer.effectDiscard(
        runMigrations().pipe(
          Effect.andThen(
            threads ? seedRoleThreads(threads.projectId, threads.threadIds) : Effect.void,
          ),
          Effect.andThen(hooks.beforeStore ?? Effect.void),
        ),
      ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
  );
