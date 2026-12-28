import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { type ProjectId, type RoleCardDraft, RoleError, type ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../src/persistence/Migrations.ts";
import * as RoleFiles from "../src/roles/RoleFiles.ts";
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

export const setup = (
  notes: Notes = new Map(),
  threads?: { projectId: ProjectId; threadIds: readonly ThreadId[] },
) =>
  RoleStore.layer.pipe(
    Layer.provide(
      Layer.succeed(RoleFiles.RoleFiles, {
        invalidate: () => Effect.void,
        onRoleGuidance: () => Effect.void,
        read: (input) => Effect.sync(() => notes.get(noteKey(input.projectId, input.slug)) ?? null),
        write: ({ projectId: project, slug, before, content }) =>
          Effect.suspend(() => {
            const key = noteKey(project, slug);
            if ((notes.get(key) ?? null) !== before) {
              return Effect.fail(new RoleError({ message: "changed" }));
            }
            notes.set(key, content);
            const rollback = Effect.sync(() => {
              if (notes.get(key) === content) notes.delete(key);
            });
            return Effect.succeed(before === null ? { rollback } : null);
          }),
      }),
    ),
    Layer.provide(NodeCrypto.layer),
    Layer.provideMerge(
      Layer.effectDiscard(
        runMigrations().pipe(
          Effect.andThen(
            threads ? seedRoleThreads(threads.projectId, threads.threadIds) : Effect.void,
          ),
        ),
      ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
  );
