import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type { ManagedServerProvider } from "@t3tools/provider-core/server/snapshot";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as Calls from "../../testkit/story/Calls.ts";
import * as StubAdapter from "../../testkit/story/StubAdapter.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { helperRequestKey } from "./helperRequestKey.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TextGenerators from "./TextGenerators.ts";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claude_work");

const makeStaticSnapshot = (snapshot: ServerProvider): ManagedServerProvider => ({
  resolveMaintenance: () =>
    Effect.succeed({ provider: snapshot.driver, packageName: null, update: null }),
  getSnapshot: Effect.succeed(snapshot),
  refresh: Effect.succeed(snapshot),
  streamChanges: Stream.empty,
  applyUsageLimits: () => Effect.void,
});

/** Answers every request with `replyJson` once `beforeReply` is done, recording what was asked. */
const makeInstance = (input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: string;
  readonly calls: Ref.Ref<ReadonlyArray<ModelSelection>>;
  readonly replyJson: string;
  readonly beforeReply?: Effect.Effect<void>;
  readonly snapshot?: Partial<ServerProvider>;
  readonly investigatesCheckout?: boolean;
}): ProviderInstance => {
  const driver = ProviderDriverKind.make(input.driver);
  const runner: TextGenerationOperations.Runner = (request) =>
    Ref.update(input.calls, (calls) => [...calls, request.modelSelection]).pipe(
      Effect.andThen(input.beforeReply ?? Effect.void),
      Effect.andThen(TextGenerationOperations.decodeJsonReply(request, "Test", input.replyJson)),
    );
  return {
    instanceId: input.instanceId,
    driverKind: driver,
    continuationIdentity: { driverKind: driver, continuationKey: input.instanceId },
    displayName: undefined,
    enabled: true,
    snapshot: makeStaticSnapshot({
      instanceId: input.instanceId,
      driver,
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      version: null,
      checkedAt: "1970-01-01T00:00:00Z",
      models: [],
      slashCommands: [],
      skills: [],
      ...input.snapshot,
    }),
    orchestrationAdapter: StubAdapter.make({
      key: input.instanceId,
      config: { driver },
      calls: Calls.make(Quiescence.makeController().tracker),
      turns: new Map(),
    }),
    investigatesCheckout: input.investigatesCheckout ?? true,
    textGeneration: TextGenerationOperations.fromRunner(
      "Test",
      input.investigatesCheckout === false
        ? TextGenerationOperations.withoutInvestigation("Test", runner)
        : runner,
    ),
  };
};

const layerProviderInstanceRegistry = (instances: ReadonlyArray<ProviderInstance>) =>
  Layer.effect(
    ProviderInstanceRegistry.ProviderInstanceRegistry,
    Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (empty) =>
      ProviderInstanceRegistry.ProviderInstanceRegistry.of({
        ...empty,
        listInstances: Effect.succeed(instances),
        getInstance: (id) =>
          Effect.succeed(instances.find((instance) => instance.instanceId === id)),
      }),
    ),
  ).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty));

const layerEmptySourceControlRegistry = Layer.effect(
  SourceControlProviderRegistry.SourceControlProviderRegistry,
  SourceControlProviderRegistry.makeWithProviders([]),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer)),
      TestSourceControlHost.layer(),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3code-text-generation-test-" }),
    ),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const makeService = (
  instances: ReadonlyArray<ProviderInstance>,
  settings: Parameters<typeof ServerSettings.layerTest>[0] = {},
) =>
  TextGeneration.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        layerProviderInstanceRegistry(instances),
        TextGenerators.layer.pipe(
          Layer.provide(
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.die("unexpected http request")),
            ),
          ),
          Layer.provide(NodeServices.layer),
          Layer.provide(NodeCrypto.layer),
        ),
        layerEmptySourceControlRegistry,
        ProviderInstallationGate.layer,
      ).pipe(Layer.provideMerge(ServerSettings.layerTest(settings))),
    ),
  );

const commitInput = (branch: string) => ({
  cwd: "/repo",
  branch,
  stagedSummary: "1 file changed",
  stagedPatch: "+hello",
  modelSelection: { instanceId: codex, model: "gpt-6-luna" },
});
const commitReply = JSON.stringify({ subject: "Add sign-in", body: "" });

describe("helper request deduplication", () => {
  it.effect(
    "runs one request for concurrent identical helper calls and gives both the result",
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<ModelSelection>>([]);
        const started = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        const service = yield* makeService([
          makeInstance({
            instanceId: codex,
            driver: "codex",
            calls,
            replyJson: commitReply,
            beforeReply: Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(gate)),
            ),
          }),
        ]);
        const input = commitInput("t3/auth");
        const [first, second] = yield* Effect.all(
          [
            service.generateCommitMessage(input),
            service.generateCommitMessage(input),
            Deferred.await(started).pipe(Effect.andThen(Deferred.succeed(gate, undefined))),
          ],
          { concurrency: "unbounded" },
        );
        expect(first.subject).toBe("Add sign-in");
        expect(second).toEqual(first);
        expect(yield* Ref.get(calls)).toHaveLength(1);

        // A regeneration after the first request finished is a new request.
        yield* service.generateCommitMessage(input);
        expect(yield* Ref.get(calls)).toHaveLength(2);
      }),
  );

  it("keys requests by operation and full input", () => {
    const input = commitInput("t3/auth");
    expect(helperRequestKey("generateCommitMessage", input)).toBe(
      helperRequestKey("generateCommitMessage", { ...input }),
    );
    expect(helperRequestKey("generateCommitMessage", input)).not.toBe(
      helperRequestKey("generateCommitMessage", commitInput("t3/other")),
    );
    expect(helperRequestKey("generateCommitMessage", input)).not.toBe(
      helperRequestKey("generatePrContent", input),
    );
  });
});

describe("helper fallback policy", () => {
  const primaryStates: ReadonlyArray<
    readonly [state: string, snapshot: Partial<ServerProvider>, runs: boolean]
  > = [
    ["ready", {}, true],
    ["pending", { installed: false, status: "warning", auth: { status: "unknown" } }, true],
    ["not installed", { installed: false, status: "error", auth: { status: "unknown" } }, false],
    ["disabled", { enabled: false, status: "disabled" }, false],
    ["unable to generate text", { supportsTextGeneration: false }, false],
    [
      "exhausted",
      {
        usageLimits: {
          checkedAt: "1970-01-01T00:00:00Z",
          windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 100 }],
        },
      },
      false,
    ],
  ];

  it.effect.each(primaryStates)(
    "never moves a helper to another agent when the chosen one is %s",
    ([, snapshot, runs]) =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<ModelSelection>>([]);
        const replyJson = JSON.stringify({ title: "Generated title" });
        const modelSelection = {
          instanceId: codex,
          model: "chat-model",
          options: [{ id: "effort", value: "high" }],
        };
        const service = yield* makeService(
          [
            makeInstance({ instanceId: codex, driver: "codex", calls, replyJson, snapshot }),
            makeInstance({ instanceId: claude, driver: "claudeAgent", calls, replyJson }),
          ],
          { defaultModelSelection: { instanceId: claude, model: "claude-haiku-5-5" } },
        );
        const generated = service.generateThreadTitle({
          cwd: "/tmp",
          message: "hello",
          linkedContext: "",
          modelSelection,
          projectId: ProjectId.make("project-a"),
        });
        if (runs) {
          expect(yield* generated).toEqual({ title: "Generated title" });
          expect(yield* Ref.get(calls)).toEqual([modelSelection]);
          return;
        }
        const failure = yield* Effect.flip(generated);
        expect(failure.detail).toContain("chat-model on codex");
        expect(failure.detail).toContain("did not run this on another agent");
        expect(yield* Ref.get(calls)).toEqual([]);
      }),
  );

  it.effect("never gives a next-prompt suggestion's messages to an agent", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make<ReadonlyArray<ModelSelection>>([]);
      const replyJson = JSON.stringify({ suggestion: "Run the tests" });
      // The chosen text generator is gone, and an agent answers to the same id.
      const service = yield* makeService([
        makeInstance({ instanceId: codex, driver: "codex", calls, replyJson }),
      ]);
      const failure = yield* Effect.flip(
        service.generatePromptSuggestion!({
          cwd: "/tmp",
          messages: [{ role: "user", text: "fix it" }],
          modelSelection: { instanceId: codex, model: "gpt-6-luna" },
        }),
      );
      expect(failure.detail).toContain("text generator");
      expect(yield* Ref.get(calls)).toEqual([]);
    }),
  );

  it.effect("never moves a role's conversation to another agent", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make<ReadonlyArray<ModelSelection>>([]);
      const replyJson = JSON.stringify({ decisions: ["Ship on Friday"], active: [], gotchas: [] });
      const service = yield* makeService([
        makeInstance({
          instanceId: codex,
          driver: "codex",
          calls,
          replyJson,
          snapshot: { enabled: false, status: "disabled" },
        }),
        makeInstance({ instanceId: claude, driver: "claudeAgent", calls, replyJson }),
      ]);
      const generate = (instanceId: ProviderInstanceId) =>
        service.generateRoleMemory!({
          cwd: "/tmp",
          role: "Reviewer",
          memory: "",
          messages: [{ role: "user", text: "We ship on Friday" }],
          modelSelection: { instanceId, model: "chat-model" },
        });
      const failure = yield* Effect.flip(generate(codex));
      expect(failure.detail).toContain("did not run this on another agent");
      expect(yield* Ref.get(calls)).toEqual([]);
      expect((yield* generate(claude)).decisions).toEqual(["Ship on Friday"]);
    }),
  );

  it.effect.each(["openrouter", "opencode"] as const)(
    "a review guide aimed at %s says it needs an agent that can read the checkout",
    (writer) =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<ModelSelection>>([]);
        const replyJson = JSON.stringify({ stops: [] });
        const writerId = ProviderInstanceId.make(writer);
        const service = yield* makeService(
          [
            ...(writer === "opencode"
              ? [
                  makeInstance({
                    instanceId: writerId,
                    driver: "opencode",
                    calls,
                    replyJson,
                    snapshot: { supportsTextGeneration: true },
                    investigatesCheckout: false,
                  }),
                ]
              : []),
            makeInstance({ instanceId: claude, driver: "claudeAgent", calls, replyJson }),
          ],
          {
            textGenerators: {
              [ProviderInstanceId.make("openrouter")]: {
                kind: "openaiCompatible",
                baseUrl: "https://openrouter.test/v1",
                apiKey: "test-key",
                enabled: true,
              },
            },
          },
        );
        const failure = yield* Effect.flip(
          service.generateReviewGuide({
            cwd: "/tmp",
            projectCwd: "/tmp",
            number: 1,
            title: "Change",
            description: "",
            baseBranch: "main",
            baseCommit: "abc",
            settledReview: "",
            modelSelection: { instanceId: writerId, model: "some/model" },
          }),
        );
        expect(failure.detail).toMatch(
          /^Review guides need a coding agent that can read the checkout/,
        );
        expect(yield* Ref.get(calls)).toEqual([]);
      }),
  );
});
