import { expect, it } from "@effect/vitest";
import {
  ALL_FEATURES,
  DEFAULT_SERVER_SETTINGS,
  type FeatureSettings,
  type OrchestrationV2ThreadShell,
  ProjectId,
  RunId,
  type StudioRoomState,
  type StudioStopInput,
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
const otherThreadId = ThreadId.make("elsewhere");
const state: StudioRoomState = { projectId, posts: [] };
const post = { projectId, requestId: "request", text: "Check the tests" };

function setup(features: Partial<FeatureSettings> = {}) {
  let current: FeatureSettings = { ...ALL_FEATURES, ...features };
  const sent: string[] = [];
  const stopped: StudioStopInput[] = [];
  const studio: Pick<RoleService["Service"], "studioChanges" | "studioSend" | "studioStop"> = {
    studioChanges: () => Stream.make(state, state),
    studioSend: ({ text }) =>
      Effect.sync(() => {
        sent.push(text);
        return threadId;
      }),
    studioStop: (input) => Effect.sync(() => void stopped.push(input)),
  };
  const rpc = makeRoleRpc(
    {} as RoleStore["Service"],
    { ...({} as RoleService["Service"]), ...studio },
    {} as RoleMemory["Service"],
    {
      get: (id) => Effect.succeed(id === projectId ? Option.some({} as ProjectRow) : Option.none()),
    },
    {
      getThreadShell: (id) =>
        Effect.succeed(
          id === threadId
            ? ({ projectId, deletedAt: null } as OrchestrationV2ThreadShell)
            : id === otherThreadId
              ? ({
                  projectId: ProjectId.make("other"),
                  deletedAt: null,
                } as OrchestrationV2ThreadShell)
              : null,
        ),
    },
    { getSettings: Effect.sync(() => ({ ...DEFAULT_SERVER_SETTINGS, features: current })) },
  );
  return { rpc, sent, stopped, hide: () => (current = { ...current, studioRoom: false }) };
}

it.effect("blocks the Studio room when a feature is hidden or the project is missing", () =>
  Effect.gen(function* () {
    const cases = [
      [{ studioRoom: false }, projectId],
      [{ roles: false }, projectId],
      [{}, ProjectId.make("missing")],
    ] as const;
    for (const [features, project] of cases) {
      const { rpc, sent, stopped } = setup(features);
      const send = rpc.studioSend({ ...post, projectId: project });
      expect(yield* Effect.flip(send)).toMatchObject({ _tag: "RoleError" });
      const watch = Stream.runDrain(rpc.studioChanges({ projectId: project }));
      expect(yield* Effect.flip(watch)).toMatchObject({ _tag: "RoleError" });
      const stop = rpc.studioStop({ projectId: project });
      expect(yield* Effect.flip(stop)).toMatchObject({ _tag: "RoleError" });
      expect(sent).toEqual([]);
      expect(stopped).toEqual([]);
    }
    const { rpc, sent } = setup();
    expect(yield* rpc.studioSend(post)).toBe(threadId);
    expect(sent).toEqual([post.text]);
  }),
);

it.effect("stops the team or one chat, but never a chat outside the project", () =>
  Effect.gen(function* () {
    const { rpc, stopped } = setup();
    for (const outside of [otherThreadId, ThreadId.make("missing")]) {
      const stop = rpc.studioStop({ projectId, threadId: outside });
      expect(yield* Effect.flip(stop)).toMatchObject({ _tag: "RoleError" });
    }
    expect(stopped).toEqual([]);
    const one = { projectId, threadId, expectedLatestRunId: RunId.make("run") };
    yield* rpc.studioStop({ projectId });
    yield* rpc.studioStop(one);
    expect(stopped).toEqual([{ projectId }, one]);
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
