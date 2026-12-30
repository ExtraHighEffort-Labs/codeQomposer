import type {
  BranchNamingOptions,
  ChatAttachment,
  ModelSelection,
  ProjectId,
  PostcardDrawing,
  PullRequestReviewGuide,
  TextGenerationError,
  TaskReviewReply,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Duration from "effect/Duration";

import type { TextGenerationPolicy } from "./textGenerationPolicy.ts";
import type { ChangeProducer, ThreadTitleForkSource } from "./textGenerationPrompts.ts";

export interface CommitMessageGenerationInput {
  cwd: string;
  branch: string | null;
  stagedSummary: string;
  stagedPatch: string;
  includeBranch?: boolean;
  policy?: TextGenerationPolicy | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface CommitMessageGenerationResult {
  subject: string;
  body: string;
  branch?: string | undefined;
}

export interface PrContentGenerationInput {
  cwd: string;
  baseBranch: string;
  headBranch: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
  changeRequestTemplate?: string | undefined;
  threadContext?: string | undefined;
  producedBy?: ReadonlyArray<ChangeProducer> | undefined;
  policy?: TextGenerationPolicy | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface PrContentGenerationResult {
  title: string;
  body: string;
}

export interface BranchNameGenerationInput {
  naming?: BranchNamingOptions | undefined;
  cwd: string;
  message: string;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
  /** How long to wait for the model's answer once the provider is ready, not for it to start. */
  responseTimeout?: `${number} ${Duration.Unit}` | undefined;
}

export interface BranchNameGenerationResult {
  branch: string;
}

export interface PromptSuggestionGenerationInput {
  cwd: string;
  /** The conversation's latest messages, oldest first. */
  messages: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface RoleMemoryGenerationInput {
  cwd: string;
  role: string;
  /** The role's whole note, so the model can leave out what it already says. */
  memory: string;
  handoff?: string | undefined;
  /** Finished messages, oldest first. */
  messages: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
  responseTimeout?: `${number} ${Duration.Unit}` | undefined;
}

/** Untrusted model text: the caller bounds, cleans and deduplicates it. */
export interface RoleMemoryGenerationResult {
  readonly decisions: ReadonlyArray<string>;
  /** Unfinished work to add. Saved work stays unless `finished` names it. */
  readonly active: ReadonlyArray<string>;
  /** Saved work that is done, or whose new wording is in `active`. */
  readonly finished?: ReadonlyArray<string>;
  readonly gotchas: ReadonlyArray<string>;
}

export interface ThreadTitleGenerationInput {
  linkedContext?: string | undefined;
  cwd: string;
  message: string;
  projectTitle?: string | undefined;
  previousTitle?: string | undefined;
  forkSource?: ThreadTitleForkSource | undefined;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  instructions?: string | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface ThreadTitleGenerationResult {
  title: string;
  needsRefinement?: boolean | undefined;
}

export interface ReviewGuideStackLayer {
  readonly number: number;
  readonly title: string | null;
  readonly headSha: string | null;
  readonly state: "open" | "closed" | "merged";
}

export interface ReviewGuideGenerationInput {
  /** A scratch checkout of the pull request's head. */
  cwd: string;
  /** The project folder the checkout was made from; the user's own relative paths resolve here. */
  projectCwd: string;
  number: number;
  title: string;
  description: string;
  baseBranch: string;
  baseCommit: string;
  settledReview: string;
  instructions?: string | undefined;
  stack?: ReadonlyArray<ReviewGuideStackLayer> | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export type ReviewGuideGenerationResult = Omit<
  PullRequestReviewGuide,
  "headSha" | "generatedAt" | "modelSelection"
>;

export interface TranscriptionPostProcessingInput {
  cwd: string;
  prompt: string;
  modelSelection: ModelSelection;
}

export interface TranscriptionPostProcessingResult {
  transcription: string;
}

/** What a read-only look at the running app reports. A report is evidence, never a result. */
export interface AgentVerificationAssessment {
  readonly verdict: "looks_ok" | "issues" | "inconclusive";
  readonly summary: string;
  readonly steps: ReadonlyArray<{ readonly text: string; readonly outcome: string }>;
}

export interface ProviderTextGeneration {
  /** The user's likely next message, or an empty string. Only text generators are asked. */
  readonly generatePromptSuggestion?: (
    input: PromptSuggestionGenerationInput,
  ) => Effect.Effect<{ readonly suggestion: string }, TextGenerationError>;
  /** What a role should remember from its chat. Sends the conversation, so nothing may retry it elsewhere. */
  readonly generateRoleMemory?: (
    input: RoleMemoryGenerationInput,
  ) => Effect.Effect<RoleMemoryGenerationResult, TextGenerationError>;
  readonly generateProjectIllustration?: (input: {
    cwd: string;
    prompt: string;
    projectId: ProjectId;
    modelSelection: ModelSelection;
  }) => Effect.Effect<PostcardDrawing, TextGenerationError>;
  /**
   * Opt in only where the provider can be limited to the named MCP server's tools, with no shell,
   * file or web tools, and every other tool refused rather than asked about.
   */
  readonly verifyCheckWithPreview?: (input: {
    cwd: string;
    prompt: string;
    modelSelection: ModelSelection;
    previewServer: { readonly endpoint: string; readonly authorizationHeader: string };
    /** The server's tools the run may call, by exact name; the server's other tools are refused. */
    toolNames: ReadonlyArray<string>;
    timeoutMs: number;
  }) => Effect.Effect<AgentVerificationAssessment, TextGenerationError>;
  /** Opt in only for evidence-only generation isolated from the checkout and action tools. */
  readonly reviewTaskResult?: (input: {
    sourceIds?: readonly string[];
    cwd: string;
    prompt: string;
    modelSelection: ModelSelection;
  }) => Effect.Effect<TaskReviewReply, TextGenerationError>;
  readonly generateTranscriptionPostProcessing: (
    input: TranscriptionPostProcessingInput,
  ) => Effect.Effect<TranscriptionPostProcessingResult, TextGenerationError>;

  readonly generateCommitMessage: (
    input: CommitMessageGenerationInput,
  ) => Effect.Effect<CommitMessageGenerationResult, TextGenerationError>;

  readonly generatePrContent: (
    input: PrContentGenerationInput,
  ) => Effect.Effect<PrContentGenerationResult, TextGenerationError>;

  readonly generateBranchName: (
    input: BranchNameGenerationInput,
  ) => Effect.Effect<BranchNameGenerationResult, TextGenerationError>;

  readonly generateThreadTitle: (
    input: ThreadTitleGenerationInput,
  ) => Effect.Effect<ThreadTitleGenerationResult, TextGenerationError>;

  readonly generateReviewGuide: (
    input: ReviewGuideGenerationInput,
  ) => Effect.Effect<ReviewGuideGenerationResult, TextGenerationError>;
}

/**
 * What a provider reported about one text-generation request. Counts follow the turn-usage
 * convention: input includes cache reads and writes, and reasoning is part of output. A field the
 * provider did not report is left out, never set to zero.
 */
export interface TextGenerationUsageReport {
  readonly usageStatus: "complete" | "partial" | "unavailable";
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheCreationTokens?: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
  readonly internalTurns?: number;
  readonly model?: string;
}

/**
 * Something a provider reported while it answered, under the id it gave it. A later report with the
 * same id replaces what it names; `append` adds to the text instead. Only what the provider said.
 */
export interface TextGenerationActivity {
  readonly id: string;
  readonly kind: "session" | "reasoning" | "message" | "tool" | "answer" | "notice";
  readonly status: "running" | "completed" | "failed";
  readonly title?: string;
  readonly text?: string;
  readonly append?: string;
  /** On a session: text as it is written, or a step once it is done. */
  readonly reports?: "live" | "steps";
}

/** Receives what a provider reports doing while it answers; optional for callers. */
export class TextGenerationActivitySink extends Context.Service<
  TextGenerationActivitySink,
  { readonly report: (activity: TextGenerationActivity) => Effect.Effect<void> }
>()("@t3tools/provider-core/server/textGeneration/TextGenerationActivitySink") {}

export const reportTextGenerationActivity = (activities: ReadonlyArray<TextGenerationActivity>) =>
  activities.length === 0
    ? Effect.void
    : Effect.serviceOption(TextGenerationActivitySink).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (sink) => Effect.forEach(activities, sink.report, { discard: true }),
          }),
        ),
      );

/** Receives the usage a provider reports for the request it is running; optional for callers. */
export class TextGenerationUsageSink extends Context.Service<
  TextGenerationUsageSink,
  { readonly report: (usage: TextGenerationUsageReport) => Effect.Effect<void> }
>()("@t3tools/provider-core/server/textGeneration/TextGenerationUsageSink") {}

export const reportTextGenerationUsage = (usage: TextGenerationUsageReport) =>
  Effect.serviceOption(TextGenerationUsageSink).pipe(
    Effect.flatMap(
      Option.match({ onNone: () => Effect.void, onSome: (sink) => sink.report(usage) }),
    ),
  );
