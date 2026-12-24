import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  type Project,
  ProjectId,
  ProviderInstanceId,
  type PostcardDrawing,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Settings from "../serverSettings.ts";
import * as Generation from "../textGeneration/TextGeneration.ts";
import * as Folders from "./ManagedProjectFolders.ts";
import * as Illustrations from "./ProjectIllustrations.ts";
import * as Projects from "./ProjectService.ts";

const project: Project = {
  id: ProjectId.make("beacon"),
  title: "Lighthouse Almanac",
  workspaceRoot: "/private/beacon",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
  illustration: { version: 3, artwork: null },
};
const scratch = ProjectId.make("scratch");
const model = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" };
const drawing: PostcardDrawing = {
  palette: "harbor",
  paths: [
    { ink: "paper", d: "M70 70L80 18H92L102 70Z" },
    { ink: "brick", d: "M78 18L86 11L94 18Z" },
    { ink: "ink", d: "M80 70V59H89V70Z" },
  ],
};

const setup = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const saved = yield* Deferred.make<Projects.ProjectUpdateInput>();
  const requests: { prompt: string; modelSelection: typeof model }[] = [];
  let record = project;
  const service = yield* Illustrations.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeCrypto.layer,
        Layer.mock(Folders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: (id) => Effect.succeed(id === scratch),
        }),
        Layer.mock(Projects.ProjectService)({
          getById: (id) => Effect.succeedSome({ ...record, id }),
          update: (input) =>
            Effect.gen(function* () {
              const change = input.illustrationChange!;
              record = {
                ...record,
                illustration: { version: change.expectedVersion + 1, artwork: change.artwork },
              };
              yield* Deferred.succeed(saved, input);
              return record;
            }),
        }),
        Layer.mock(Generation.TextGeneration)({
          generateProjectIllustration: (input) =>
            Effect.gen(function* () {
              requests.push({ prompt: input.prompt, modelSelection: input.modelSelection });
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return drawing;
            }),
        }),
      ),
    ),
  );
  return { service, requests, started, release, saved };
});

it.effect(
  "only a blank, active project asks the current agent, with no separate model request",
  () =>
    Effect.gen(function* () {
      const { service, requests } = yield* setup;
      expect(yield* service.onConversation(scratch)).toBe("");
      const note = yield* service.onConversation(project.id);
      expect(note).toContain("create_project_illustration");
      expect(note).toContain("expectedVersion 3");
      const settings = yield* Settings.ServerSettingsService;
      yield* settings.updateSettings({ autoProjectIllustrations: false });
      expect(yield* service.onConversation(project.id)).toBe("");
      expect(requests).toHaveLength(0);
    }).pipe(Effect.provide(Settings.layerTest())),
);

it.effect(
  "a dedicated model draws once across competing chats, with a bounded prompt and a versioned write",
  () =>
    Effect.gen(function* () {
      const { service, requests, started, release, saved } = yield* setup;
      expect(yield* service.onConversation(project.id)).toBe("");
      yield* Deferred.await(started);
      expect(yield* service.onConversation(project.id)).toBe("");
      yield* Deferred.succeed(release, undefined);
      expect(yield* Deferred.await(saved)).toMatchObject({
        projectId: project.id,
        illustrationChange: { expectedVersion: 3, artwork: { kind: "drawing", drawing } },
      });
      expect(yield* service.onConversation(project.id)).toBe("");
      expect(requests).toHaveLength(1);
      expect(requests[0]?.modelSelection).toMatchObject(model);
      expect(requests[0]?.prompt).toContain(project.title);
      expect(requests[0]?.prompt).not.toContain(project.workspaceRoot);
    }).pipe(Effect.provide(Settings.layerTest({ projectIllustrationModel: model }))),
);
