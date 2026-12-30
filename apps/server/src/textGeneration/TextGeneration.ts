import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { ModelSelection, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { isProviderTextGenerationCapable } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { TextGenerationError } from "@t3tools/contracts";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as ThreadTitleLinks from "./ThreadTitleLinks.ts";
import * as TextGenerators from "./TextGenerators.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as SqlClient from "effect/sql/SqlClient";
import * as HelperUsageLedger from "../usage/HelperUsageLedger.ts";
import { helperRequestKey } from "./helperRequestKey.ts";

export type {
  BranchNameGenerationInput,
  BranchNameGenerationResult,
  CommitMessageGenerationInput,
  CommitMessageGenerationResult,
  PrContentGenerationInput,
  PrContentGenerationResult,
  PromptSuggestionGenerationInput,
  RoleMemoryGenerationInput,
  RoleMemoryGenerationResult,
  ReviewGuideGenerationInput,
  ReviewGuideGenerationResult,
  ThreadTitleGenerationInput,
  ThreadTitleGenerationResult,
  TranscriptionPostProcessingInput,
  TranscriptionPostProcessingResult,
} from "@t3tools/provider-core/server/textGeneration";

export class TextGeneration extends Context.Service<TextGeneration, ProviderTextGeneration>()(
  "t3/textGeneration/TextGeneration",
) {}

type TextGenerationOp =
  | "generateProjectIllustration"
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generatePromptSuggestion"
  | "generateRoleMemory"
  | "generateReviewGuide"
  | "generateTranscriptionPostProcessing";

const resolveInstance = (
  registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  operation: TextGenerationOp,
  instanceId: ProviderInstanceId,
): Effect.Effect<ProviderInstance["textGeneration"], TextGenerationError> =>
  registry.getInstance(instanceId).pipe(
    Effect.flatMap((instance) =>
      instance
        ? Effect.succeed(instance.textGeneration)
        : Effect.fail(
            new TextGenerationError({
              operation,
              detail: `No provider instance registered for id '${instanceId}'.`,
            }),
          ),
    ),
  );

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const textGenerators = yield* TextGenerators.TextGenerators;
  // Usage is recorded where the server keeps its database; without one, requests run unrecorded.
  const usageDb = yield* Effect.serviceOption(SqlClient.SqlClient);
  // Requests in flight, by identity: a duplicate waits for the first answer instead of starting another.
  const inFlight = yield* Ref.make(
    new Map<string, Deferred.Deferred<unknown, TextGenerationError>>(),
  );
  const shared = Effect.fn("TextGeneration.shared")(function* <A>(
    key: string,
    request: Effect.Effect<A, TextGenerationError>,
  ) {
    const own = yield* Deferred.make<unknown, TextGenerationError>();
    const existing = yield* Ref.modify(inFlight, (map) => {
      const found = map.get(key);
      return found !== undefined
        ? ([found, map] as const)
        : ([undefined, new Map(map).set(key, own)] as const);
    });
    if (existing !== undefined) return (yield* Deferred.await(existing)) as A;
    return yield* request.pipe(
      Effect.onExit((exit) =>
        Ref.update(inFlight, (map) => {
          const next = new Map(map);
          next.delete(key);
          return next;
        }).pipe(Effect.andThen(Deferred.done(own, exit))),
      ),
    );
  });
  const generate = Effect.fn("TextGeneration.generate")(function* <A>(
    operation: TextGenerationOp,
    selection: ModelSelection,
    projectId: ProjectId | null | undefined,
    invoke: (
      service: ProviderTextGeneration,
      modelSelection: ModelSelection,
    ) => Effect.Effect<A, TextGenerationError>,
  ) {
    const textGenerator = yield* textGenerators.runner(selection.instanceId);
    // This one sends the conversation, which only the chosen text generator may receive.
    if (operation === "generatePromptSuggestion" && textGenerator === undefined)
      return yield* new TextGenerationError({
        operation,
        detail: "The chosen text generator is gone, so codeQomposer suggested nothing.",
      });
    if (textGenerator !== undefined && operation !== "generateReviewGuide") {
      return yield* HelperUsageLedger.measure(
        usageDb,
        operation,
        selection,
        invoke(TextGenerationOperations.fromRunner("TextGenerator", textGenerator), selection),
        projectId,
      );
    }
    const instances = yield* registry.listInstances;
    const snapshots = yield* Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot);
    const investigates = (instanceId: string) =>
      instances.some(
        (instance) => instance.instanceId === instanceId && instance.investigatesCheckout === true,
      );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const selected = snapshots.find((provider) => provider.instanceId === selection.instanceId);
    const selectedDisabled = selected?.enabled === false;
    // A review guide needs an agent that reads the checkout; a text generator cannot.
    const cannotInvestigate =
      operation === "generateReviewGuide" &&
      (textGenerator !== undefined ||
        (selected !== undefined && !investigates(selected.instanceId)));
    // Only a failed probe counts: a pending one is also not installed yet.
    const unusable =
      selectedDisabled ||
      (selected?.enabled === true &&
        (!isProviderTextGenerationCapable(selected) ||
          selected.models.find((model) => model.slug === selection.model)
            ?.supportsTextGeneration === false ||
          (selected.status === "error" &&
            (!selected.installed || selected.auth.status === "unauthenticated"))));
    // Never move a helper to another agent: say which configured model could not run it.
    if (cannotInvestigate)
      return yield* new TextGenerationError({
        operation,
        detail: `Review guides need a coding agent that can read the checkout, and the configured review guide model (${selection.model} on ${selection.instanceId}) cannot. codeQomposer did not run this on another agent. Pick Codex or Claude as the review guide model in Settings → Source Control.`,
      });
    if (unusable || exhaustedUsageWindow(selected, now, selection.model))
      return yield* new TextGenerationError({
        operation,
        detail: `The configured ${operation === "generateReviewGuide" ? "review guide" : "text generation"} model (${selection.model} on ${selection.instanceId}) is unavailable, so codeQomposer did not run this on another agent. Choose another model in settings.`,
      });
    const chosen = selection;
    return yield* HelperUsageLedger.measure(
      usageDb,
      operation,
      chosen,
      installationGate.execute(
        chosen.instanceId,
        resolveInstance(registry, operation, chosen.instanceId).pipe(
          Effect.flatMap((service) => invoke(service, chosen)),
        ),
      ),
      projectId,
    );
  });
  return TextGeneration.of({
    generatePromptSuggestion: Effect.fn("TextGeneration.generatePromptSuggestion")(
      function (input) {
        return shared(
          helperRequestKey("generatePromptSuggestion", input),
          generate(
            "generatePromptSuggestion",
            input.modelSelection,
            input.projectId,
            (service, modelSelection) =>
              service.generatePromptSuggestion
                ? service.generatePromptSuggestion({ ...input, modelSelection })
                : Effect.fail(
                    new TextGenerationError({
                      operation: "generatePromptSuggestion",
                      detail: "This model cannot suggest the next prompt.",
                    }),
                  ),
          ),
        );
      },
    ),
    generateRoleMemory: Effect.fn("TextGeneration.generateRoleMemory")(function (input) {
      return shared(
        helperRequestKey("generateRoleMemory", input),
        generate(
          "generateRoleMemory",
          input.modelSelection,
          input.projectId,
          (service, modelSelection) =>
            service.generateRoleMemory
              ? service.generateRoleMemory({ ...input, modelSelection })
              : Effect.fail(
                  new TextGenerationError({
                    operation: "generateRoleMemory",
                    detail: "This model cannot update role memory.",
                  }),
                ),
        ),
      );
    }),
    generateProjectIllustration: Effect.fn("TextGeneration.generateProjectIllustration")(
      function (input) {
        return shared(
          helperRequestKey("generateProjectIllustration", input),
          generate(
            "generateProjectIllustration",
            input.modelSelection,
            input.projectId,
            (service, modelSelection) =>
              service.generateProjectIllustration
                ? service.generateProjectIllustration({ ...input, modelSelection })
                : Effect.fail(
                    new TextGenerationError({
                      operation: "generateProjectIllustration",
                      detail:
                        "This model cannot draw project illustrations. Choose a different model.",
                    }),
                  ),
          ),
        );
      },
    ),
    generateCommitMessage: Effect.fn("TextGeneration.generateCommitMessage")(function (input) {
      return shared(
        helperRequestKey("generateCommitMessage", input),
        generate(
          "generateCommitMessage",
          input.modelSelection,
          input.projectId,
          (service, modelSelection) => service.generateCommitMessage({ ...input, modelSelection }),
        ),
      );
    }),
    generatePrContent: Effect.fn("TextGeneration.generatePrContent")(function (input) {
      return shared(
        helperRequestKey("generatePrContent", input),
        generate(
          "generatePrContent",
          input.modelSelection,
          input.projectId,
          (service, modelSelection) => service.generatePrContent({ ...input, modelSelection }),
        ),
      );
    }),
    generateBranchName: Effect.fn("TextGeneration.generateBranchName")(function (input) {
      return shared(
        helperRequestKey("generateBranchName", input),
        generate(
          "generateBranchName",
          input.modelSelection,
          input.projectId,
          (service, modelSelection) => service.generateBranchName({ ...input, modelSelection }),
        ),
      );
    }),
    generateReviewGuide: Effect.fn("TextGeneration.generateReviewGuide")(function (input) {
      return shared(
        helperRequestKey("generateReviewGuide", input),
        generate(
          "generateReviewGuide",
          input.modelSelection,
          input.projectId,
          (service, modelSelection) => service.generateReviewGuide({ ...input, modelSelection }),
        ),
      );
    }),
    generateTranscriptionPostProcessing: Effect.fn(
      "TextGeneration.generateTranscriptionPostProcessing",
    )(function (input) {
      return shared(
        helperRequestKey("generateTranscriptionPostProcessing", input),
        generate(
          "generateTranscriptionPostProcessing",
          input.modelSelection,
          null,
          (service, modelSelection) =>
            service.generateTranscriptionPostProcessing({ ...input, modelSelection }),
        ),
      );
    }),
    generateThreadTitle: Effect.fn("TextGeneration.generateThreadTitle")(function (input) {
      return shared(
        helperRequestKey("generateThreadTitle", input),
        generate(
          "generateThreadTitle",
          input.modelSelection,
          input.projectId,
          (textGeneration, modelSelection) =>
            Effect.gen(function* () {
              const linkedContext =
                input.linkedContext ??
                (yield* ThreadTitleLinks.resolveThreadTitleLinks(input).pipe(
                  Effect.provideService(
                    SourceControlProviderRegistry.SourceControlProviderRegistry,
                    sourceControl,
                  ),
                ));
              return yield* textGeneration.generateThreadTitle({
                ...input,
                linkedContext,
                modelSelection,
              });
            }),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(TextGeneration, make).pipe(
  Layer.provideMerge(TextGenerators.layer),
);
