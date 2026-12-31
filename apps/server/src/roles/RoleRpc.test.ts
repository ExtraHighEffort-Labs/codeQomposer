import { expect, it } from "@effect/vitest";
import {
  ALL_FEATURES,
  DEFAULT_SERVER_SETTINGS,
  type FeatureSettings,
  ProjectId,
  type StudioRoomState,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { ProjectRow } from "../orchestration-v2/ProjectStore.ts";
import type { RoleMemory } from "./RoleMemory.ts";
import { makeRoleRpc } from "./RoleRpc.ts";
import type { RoleService } from "./RoleService.ts";
import type { RoleStore } from "./RoleStore.ts";

const projectId = ProjectId.make("project");
const threadId = ThreadId.make("room");
const state: StudioRoomState = { projectId, posts: [] };
const post = { projectId, requestId: "request", text: "Check the tests" };

function setup(features: Partial<FeatureSettings> = {}) {
  let current: FeatureSettings = { ...ALL_FEATURES, ...features };
  const sent: string[] = [];
  const studio: Pick<RoleService["Service"], "studioChanges" | "studioSend"> = {
    studioChanges: () => Stream.make(state, state),
    studioSend: ({ text }) =>
      Effect.sync(() => {
        sent.push(text);
        return threadId;
      }),
  };
  const rpc = makeRoleRpc(
    {} as RoleStore["Service"],
    { ...({} as RoleService["Service"]), ...studio },
    {} as RoleMemory["Service"],
    {
      get: (id) => Effect.succeed(id === projectId ? Option.some({} as ProjectRow) : Option.none()),
    },
    { getThreadShell: () => Effect.die("A room request names no chat.") },
    { getSettings: Effect.sync(() => ({ ...DEFAULT_SERVER_SETTINGS, features: current })) },
  );
  return { rpc, sent, hide: () => (current = { ...current, studioRoom: false }) };
}

it.effect("blocks the Studio room when a feature is hidden or the project is missing", () =>
  Effect.gen(function* () {
    const cases = [
      [{ studioRoom: false }, projectId],
      [{ roles: false }, projectId],
      [{}, ProjectId.make("missing")],
    ] as const;
    for (const [features, project] of cases) {
      const { rpc, sent } = setup(features);
      const send = rpc.studioSend({ ...post, projectId: project });
      expect(yield* Effect.flip(send)).toMatchObject({ _tag: "RoleError" });
      const watch = Stream.runDrain(rpc.studioChanges({ projectId: project }));
      expect(yield* Effect.flip(watch)).toMatchObject({ _tag: "RoleError" });
      expect(sent).toEqual([]);
    }
    const { rpc, sent } = setup();
    expect(yield* rpc.studioSend(post)).toBe(threadId);
    expect(sent).toEqual([post.text]);
  }),
);

it.effect("stops Studio room updates once the feature is hidden", () =>
  Effect.gen(function* () {
    const { rpc, hide } = setup();
    const seen: StudioRoomState[] = [];
    const result = yield* rpc.studioChanges({ projectId }).pipe(
      Stream.runForEach((value) =>
        Effect.sync(() => {
          seen.push(value);
          hide();
        }),
      ),
      Effect.flip,
    );
    expect(result._tag).toBe("RoleError");
    expect(seen).toEqual([state]);
  }),
);
