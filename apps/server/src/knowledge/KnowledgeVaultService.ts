import {
  hasKnowledgeMapping,
  internalKnowledgeEnabled,
  KNOWLEDGE_INTERNAL_ROOT_ID,
  type KnowledgeBrowseInput,
  type KnowledgeBrowseResult,
  type KnowledgeImportInput,
  type KnowledgeImportResult,
  KnowledgeError,
  KnowledgeNoteId,
  type KnowledgeDecisionInput,
  type KnowledgeDocument,
  type KnowledgeLookupInput,
  type KnowledgeReadInput,
  type KnowledgeReceipt,
  type KnowledgeReceiptInput,
  type KnowledgeState,
  type KnowledgeSubscribeInput,
  type KnowledgeTurnReceipt,
  type RunId,
  type ThreadId,
  type KnowledgeWriteInput,
  type ProjectId,
} from "@t3tools/contracts";
import { estimateTextTokens } from "@t3tools/provider-core/server/handoffBudget";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../config.ts";
import * as Settings from "../serverSettings.ts";
import { citeKnowledge, type KnowledgeContext } from "./KnowledgeDelivery.ts";
import * as Index from "./KnowledgeIndex.ts";
import { type Entry, makeReceipts } from "./KnowledgeReceipts.ts";
import {
  type AgentReader,
  canRead,
  captureKey,
  hash,
  internalDirectory,
  isExternalVault,
  type Target,
} from "./KnowledgeScope.ts";
import * as Transfer from "./KnowledgeTransfer.ts";
import {
  captureFilename,
  fitsRoleMemory,
  inspectNote,
  makeWriter,
  prepareNote,
  ROLE_MEMORY_TOO_LONG,
  writable,
} from "./KnowledgeWrite.ts";

type TurnThread = { readonly projectId: ProjectId; readonly threadId: ThreadId };
type ToolRead = KnowledgeReadInput &
  TurnThread & { readonly runId: RunId | null; readonly reader?: AgentReader };

interface WriteOptions {
  readonly design?: true;
  /** Set for an agent's write. A person may edit any role's memory. */
  readonly reader?: AgentReader;
}

export class KnowledgeVaultService extends Context.Service<
  KnowledgeVaultService,
  {
    readonly changes: (
      input: KnowledgeSubscribeInput,
    ) => Stream.Stream<KnowledgeState, KnowledgeError>;
    readonly search: Index.KnowledgeIndex["Service"]["search"];
    readonly lookup: (
      input: KnowledgeLookupInput,
    ) => Effect.Effect<KnowledgeContext, KnowledgeError>;
    readonly read: Index.KnowledgeIndex["Service"]["read"];
    readonly readForTurn: (input: ToolRead) => Effect.Effect<KnowledgeDocument, KnowledgeError>;
    readonly recordTurn: (thread: TurnThread, receipt: KnowledgeTurnReceipt) => Effect.Effect<void>;
    readonly receipt: (
      input: KnowledgeReceiptInput,
    ) => Effect.Effect<KnowledgeReceipt, KnowledgeError>;
    readonly browse: (
      input: KnowledgeBrowseInput,
    ) => Effect.Effect<KnowledgeBrowseResult, KnowledgeError>;
    readonly importVault: (
      input: KnowledgeImportInput,
    ) => Effect.Effect<KnowledgeImportResult, KnowledgeError>;
    readonly write: (
      input: KnowledgeWriteInput,
      options?: WriteOptions,
    ) => Effect.Effect<KnowledgeReceipt, KnowledgeError>;
    readonly decide: (
      input: KnowledgeDecisionInput,
    ) => Effect.Effect<KnowledgeReceipt, KnowledgeError>;
  }
>()("t3/knowledge/KnowledgeVaultService") {}

const unavailable = () => new KnowledgeError({ message: "Knowledge receipt unavailable." });
const stale = () =>
  new KnowledgeError({ message: "The note changed. Read it again before writing." });
const validId = Schema.is(KnowledgeNoteId);
const needsApproval = (target: Target, capture: boolean) =>
  target.policy === "strict" ||
  (target.policy === "balanced" && target.roleMemory === undefined && (!capture || target.pinned));

const make = Effect.gen(function* () {
  const index = yield* Index.KnowledgeIndex;
  const settings = yield* Settings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const receipts = yield* makeReceipts;
  const writer = yield* makeWriter;
  const fs = yield* FileSystem.FileSystem;
  const stateDir = yield* fs.realPath((yield* ServerConfig).stateDir).pipe(Effect.orDie);
  // Two projects may map the same physical note. Serialize through the final revision check.
  const lock = yield* Semaphore.make(1);
  const exclusive = lock.withPermits(1);
  const folderError = () =>
    new KnowledgeError({ message: "Choose an accessible Markdown folder outside app storage." });

  const browse = Effect.fn("KnowledgeVaultService.browse")(function* ({
    rootId,
  }: KnowledgeBrowseInput) {
    const current = yield* settings.getSettings.pipe(Effect.mapError(folderError));
    const root = current.knowledgeRoots?.find((item) => item.id === rootId);
    if (!root || rootId === KNOWLEDGE_INTERNAL_ROOT_ID || !isExternalVault(stateDir, root.path))
      return yield* folderError();
    const listing = yield* Transfer.browseVault(root);
    const after = yield* settings.getSettings.pipe(Effect.mapError(folderError));
    if (!after.knowledgeRoots?.some((item) => item.id === rootId && item.path === root.path))
      return yield* folderError();
    return listing;
  });
  const importVault = Effect.fn("KnowledgeVaultService.importVault")(function* ({
    projectId,
    source,
  }: KnowledgeImportInput) {
    if (!isExternalVault(stateDir, source)) return yield* folderError();
    return yield* settings
      .withSettingsSnapshot((current) =>
        Effect.gen(function* () {
          if (!internalKnowledgeEnabled(current.projectSettingsOverrides[projectId]?.knowledge)) {
            return yield* new KnowledgeError({
              message: "Enable built-in Knowledge for this project before importing notes.",
            });
          }
          const path = yield* Effect.tryPromise({
            try: () => internalDirectory(stateDir, projectId),
            catch: folderError,
          });
          return yield* Transfer.importVault(source, path, yield* index.roleNotes({ projectId }));
        }),
      )
      .pipe(
        Effect.catchTags({ ServerSettingsError: () => Effect.fail(folderError()) }),
        Effect.ensuring(index.invalidate({ projectId })),
      );
  }, exclusive);

  const resolve = Effect.fn("KnowledgeVaultService.resolve")(function* (
    entry: Entry,
    mode: "write" | "create" | "recover",
  ) {
    const { projectId, noteId } = entry.info;
    const target = yield* index.resolve({ projectId, noteId, mode });
    if (target.scopeKey !== entry.scopeKey || !writable(target, entry.capture))
      return yield* unavailable();
    return target;
  });

  const recover = Effect.fn("KnowledgeVaultService.recover")(function* (entry: Entry) {
    const { transition } = entry;
    if (
      !entry.capture ||
      transition?.status !== "applied" ||
      !transition.temporary ||
      !transition.version
    )
      return yield* unavailable();
    const { temporary, version } = transition;
    return yield* settings
      .withSettingsSnapshot(() =>
        Effect.gen(function* () {
          const target = yield* resolve(entry, "recover");
          yield* writer.recover(target.path, temporary, version);
          yield* index.invalidate({ projectId: entry.info.projectId });
          return yield* resolve(entry, "write");
        }),
      )
      .pipe(Effect.mapError(unavailable));
  });

  /** Every path that changes a role's memory ends here, including an approval or undo. */
  const checkRoleMemory = Effect.fn("KnowledgeVaultService.checkRoleMemory")(function* (
    projectId: ProjectId,
    { roleMemory }: Target,
    content: string | null,
  ) {
    if (roleMemory === undefined) return;
    if ((yield* index.roleNotes({ projectId })).isArchived(roleMemory)) {
      return yield* new KnowledgeError({ message: "This role is archived. Restore it first." });
    }
    if (content !== null && !fitsRoleMemory(content)) {
      return yield* new KnowledgeError({ message: ROLE_MEMORY_TOO_LONG });
    }
  });

  const visible = Effect.fn("KnowledgeVaultService.visible")(function* (entry: Entry) {
    // A restart between publishing a note and finishing its receipt must never authorize undo
    // against an unrelated file that merely has the same text.
    const { transition, ...previous } = entry;
    const target = yield* entry.capture
      ? Effect.firstSuccessOf([
          resolve(entry, "write"),
          recover(entry),
          resolve(entry, "create").pipe(Effect.as(null)),
        ])
      : resolve(entry, "write");
    if (!transition) return previous;
    const current = target ? (yield* inspectNote(target.path)).version : null;
    if (
      current !== transition.version &&
      (!current ||
        transition.status !== "applied" ||
        (yield* receipts.lookupVersion(entry, "restored", current)) !== transition.version)
    ) {
      return previous;
    }
    return {
      ...previous,
      version: transition.version,
      info: { ...entry.info, status: transition.status },
    };
  });

  // Consume recovered intents once, including when a subscription reconciles several in parallel.
  const finalize = Effect.fn("KnowledgeVaultService.finalize")(function* (
    history: readonly Entry[],
    visibleEntries: readonly Entry[],
  ) {
    if (!history.some((entry) => entry.transition)) return history;
    const resolved = new Map(visibleEntries.map((entry) => [entry.info.id, entry]));
    const next = history.map((entry) => {
      const candidate = resolved.get(entry.info.id);
      return candidate && entry.transition?.status === candidate.info.status ? candidate : entry;
    });
    const changed = next.find((entry, index) => entry !== history[index]);
    if (changed) yield* receipts.save(changed.info, next);
    return next;
  });

  const find = Effect.fn("KnowledgeVaultService.find")(function* (input: KnowledgeReceiptInput) {
    const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    if (!hasKnowledgeMapping(current, input.projectId)) return yield* unavailable();
    const history = yield* receipts.history(input);
    const record = history.find(({ info }) => info.id === input.id);
    if (!record) return yield* unavailable();
    const entry = yield* visible(record);
    return {
      entry,
      history: yield* finalize(history, [entry]),
      receipt: yield* receipts.load(entry),
    };
  });

  const receipt = Effect.fn("KnowledgeVaultService.receipt")(function* (
    input: KnowledgeReceiptInput,
  ) {
    return (yield* find(input)).receipt;
  }, exclusive);

  const recordTurn = Effect.fn("KnowledgeVaultService.recordTurn")(
    function* (thread: TurnThread, receipt: KnowledgeTurnReceipt) {
      const visible = yield* index.receiptScopes(thread);
      yield* receipts.saveTurn(thread, receipt, visible);
      if (receipt.notes.length) yield* index.refresh(thread);
    },
    exclusive,
    Effect.catchCause(() => Effect.logWarning("Could not save Knowledge sources for this turn.")),
  );

  const readForTurn = Effect.fn("KnowledgeVaultService.readForTurn")(function* ({
    projectId,
    threadId,
    runId,
    noteId,
    reader = { roleId: null },
  }: ToolRead) {
    const document = yield* index.read({ projectId, noteId }, reader);
    if (runId !== null) {
      const { note, revision, content } = document;
      yield* recordTurn(
        { projectId, threadId },
        {
          runId,
          notes: citeKnowledge({ note, revision, snippet: content }, "tool"),
          mapTokens: 0,
          deliveredTokens: estimateTextTokens(content),
        },
      );
    }
    return document;
  });

  const changes = (input: KnowledgeSubscribeInput) =>
    index.changes(input).pipe(
      Stream.mapEffect((state) => {
        const { projectId, threadId, receiptRunIds } = input;
        if (threadId === undefined || (!state.connected && !receiptRunIds?.length))
          return Effect.succeed(state);
        return Effect.gen(function* () {
          const history = state.connected ? yield* receipts.history({ projectId, threadId }) : [];
          const recent = history.filter(({ info }, i) => i < 50 || info.status === "pending");
          const entries = yield* Effect.forEach(recent, (entry) => Effect.option(visible(entry)), {
            concurrency: 4,
          });
          const visibleEntries = entries.filter(Option.isSome).map(({ value }) => value);
          yield* finalize(history, visibleEntries);
          const turnReceipts = receiptRunIds?.length
            ? yield* receipts.turns(
                { projectId, threadId },
                receiptRunIds,
                yield* index.receiptScopes({ projectId }),
              )
            : undefined;
          return {
            ...state,
            receipts: visibleEntries.map((entry) => entry.info),
            ...(turnReceipts && { turnReceipts }),
          };
        }).pipe(exclusive);
      }),
    );

  const commit = Effect.fn("KnowledgeVaultService.commit")(function* (
    history: readonly Entry[],
    entry: Entry,
    receipt: KnowledgeReceipt,
    action: "pending" | "dismissed" | "applied" | "undone",
    automatic = false,
  ) {
    const others = history.filter(({ info }) => info.id !== receipt.id);
    const info = { ...entry.info, status: action };
    if (action === "pending" || action === "dismissed") {
      yield* visible(entry);
      yield* receipts.save(receipt, [{ ...entry, info }, ...others]);
    } else {
      const undo = action === "undone";
      const expected = undo ? receipt.after : receipt.before;
      const replacement = undo ? receipt.before : receipt.after;
      const mode = expected === null ? "create" : "write";
      const target = yield* resolve(entry, mode);
      yield* checkRoleMemory(entry.info.projectId, target, replacement);
      const current = expected === null ? null : yield* inspectNote(target.path);
      const liveVersion = current?.version ?? null;
      if ((current?.content ?? null) !== expected) return yield* stale();
      if (
        liveVersion !== entry.version &&
        (!undo ||
          !liveVersion ||
          (yield* receipts.lookupVersion(entry, "restored", liveVersion)) !== entry.version)
      ) {
        return yield* stale();
      }
      const staged =
        replacement === null ? null : yield* writer.stage(target.path, replacement, current?.mode);
      const version = staged?.version ?? null;
      const transition = {
        status: action,
        version,
        ...(expected === null && staged ? { temporary: staged.name } : {}),
      };
      yield* receipts.save(receipt, [{ ...entry, transition }, ...others]);
      const result = yield* Effect.result(
        settings
          .withSettingsSnapshot(() =>
            Effect.gen(function* () {
              if (version && !entry.capture) yield* receipts.linkVersion(entry, version, undo);
              const fresh = yield* resolve(entry, mode);
              if (
                fresh.path !== target.path ||
                (automatic && needsApproval(fresh, entry.capture))
              ) {
                return yield* unavailable();
              }
              yield* checkRoleMemory(entry.info.projectId, fresh, replacement);
              if (expected !== null && (yield* inspectNote(fresh.path)).content !== expected)
                return yield* stale();
              return yield* writer.publish(fresh.path, liveVersion, staged);
            }),
          )
          .pipe(Effect.catchTags({ ServerSettingsError: () => Effect.fail(unavailable()) })),
      );
      if (result._tag === "Failure") {
        yield* receipts.save(receipt, history);
        return yield* result.failure;
      }
      // The durable intent above is sufficient to recover if finalizing the manifest fails.
      if (result.success)
        yield* receipts.save(receipt, [{ ...entry, info, version }, ...others]).pipe(Effect.ignore);
    }
    return { ...receipt, status: action };
  }, Effect.scoped);

  const write = Effect.fn("KnowledgeVaultService.write")(
    function* (input: KnowledgeWriteInput, options?: WriteOptions) {
      const { projectId, threadId, title, noteId, revision } = input;
      const capture = noteId === undefined;
      if (options?.design && !capture) return yield* unavailable();
      if (capture ? revision !== undefined : !revision) return yield* stale();
      const target = yield* index.resolve(
        capture
          ? {
              projectId,
              mode: "capture",
              filename: captureFilename(title),
              ...(options?.design ? { internal: true } : {}),
            }
          : { projectId, noteId, mode: "write" },
      );
      // RPC captures must echo the subscription key. A trusted MCP capture starts here.
      if (
        capture &&
        input.captureScopeKey !== undefined &&
        input.captureScopeKey !==
          captureKey(projectId, target.noteId.split("/")[0]!, target.scopeKey)
      ) {
        return yield* new KnowledgeError({
          message: "The Knowledge destination changed. Confirm the new destination before saving.",
        });
      }
      if (
        !validId(target.noteId) ||
        !writable(target, capture) ||
        !canRead(options?.reader, target.roleMemory)
      ) {
        return yield* new KnowledgeError({
          message: "Choose a writable project note or a wiki inbox.",
        });
      }
      const original = capture ? null : yield* inspectNote(target.path);
      if (original && hash(original.content) !== revision) return yield* stale();
      const before = original?.content ?? null;
      const after = prepareNote(before, input.content, target.roleMemory !== undefined);
      if (after === undefined) {
        return yield* new KnowledgeError({
          message:
            "Provide a changed Markdown note within the size limit and preserve its frontmatter and wikilinks.",
        });
      }
      yield* checkRoleMemory(projectId, target, after);
      const draft: KnowledgeReceipt = {
        id: yield* random.uuidV4(),
        projectId,
        threadId,
        title,
        noteId: target.noteId,
        status: "pending",
        createdAt: DateTime.formatIso(yield* DateTime.now),
        before,
        after,
      };
      const history = yield* receipts.history(input);
      const entry = {
        ...(yield* receipts.store(draft)),
        scopeKey: target.scopeKey,
        version: original?.version ?? null,
      };
      const action = needsApproval(target, capture) ? "pending" : "applied";
      const result = yield* commit(history, entry, draft, action, true).pipe(
        Effect.tapError(() => receipts.discardOrphan(entry)),
      );
      yield* index.invalidate({ projectId });
      return result;
    },
    Effect.uninterruptible,
    exclusive,
  );

  const decide = Effect.fn("KnowledgeVaultService.decide")(
    function* (input: KnowledgeDecisionInput) {
      const { entry, history, receipt } = yield* find(input);
      const { action, projectId } = input;
      if (receipt.status !== (action === "undo" ? "applied" : "pending"))
        return yield* unavailable();
      const status = action === "undo" ? "undone" : action === "approve" ? "applied" : "dismissed";
      const result = yield* commit(history, entry, receipt, status);
      yield* index.invalidate({ projectId });
      return result;
    },
    Effect.uninterruptible,
    exclusive,
  );

  return KnowledgeVaultService.of({
    browse,
    importVault,
    search: index.search,
    lookup: index.lookup,
    read: index.read,
    readForTurn,
    recordTurn,
    changes,
    receipt,
    write,
    decide,
  });
});

export const layer = Layer.effect(KnowledgeVaultService, make);
