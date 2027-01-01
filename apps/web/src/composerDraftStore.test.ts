import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { createEnvironmentThreadShellAtoms } from "@t3tools/client-runtime/state/threads";
import {
  applyShellStreamEvent,
  createEnvironmentSnapshotAtom,
  EMPTY_SHELL_STATE,
  type EnvironmentShellState,
  type EnvironmentShellStatus,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { makeThreadProjectionFixture } from "./test-fixtures";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import {
  defaultInstanceIdForDriver,
  DEFAULT_MODEL_BY_PROVIDER,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ShellSnapshot,
  type ModelSelection,
  type PreviewAnnotationPayload,
  type ProviderOptionSelection,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";

const CODEX_INSTANCE = ProviderInstanceId.make("codex");
const CLAUDE_AGENT_INSTANCE = ProviderInstanceId.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_AGENT_DRIVER = ProviderDriverKind.make("claudeAgent");

function toSelections(
  options: Record<string, string | boolean | undefined> | undefined,
): ReadonlyArray<ProviderOptionSelection> {
  const result: Array<ProviderOptionSelection> = [];
  if (!options) return result;
  for (const [id, value] of Object.entries(options)) {
    if (typeof value === "string" || typeof value === "boolean") {
      result.push({ id, value });
    }
  }
  return result;
}
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  clearAllComposerDraftHistory,
  getOrCreateComposerDraftPayloads,
} from "@t3tools/client-runtime/composer-editor/draft-history-cache";
import { createMemoryStorage } from "./lib/storage";

import {
  COMPOSER_DRAFT_STORAGE_KEY,
  subscribeComposerDraftModelReconciliation,
  deriveEffectiveComposerModelState,
  checkoutPullRequestUrlToLink,
  clearComposerDraftsEnvironment,
  composerTargetKey,
  beginBackgroundDraftSubmissionByRef,
  clearBackgroundDraftSubmissionByRef,
  markPromotedDraftThreadByRef,
  resolveDraftPromotionNavigationTarget,
  restoreFailedDraftThread,
  subscribeDraftThreadPromotion,
  subscribeMovedComposerDrafts,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  composerFileNeedsReattach,
  hydrateImagesFromPersisted,
  partializeComposerDraftStoreState,
  queuedRunEditDraftId,
  useComposerDraftStore,
  DraftId,
} from "./composerDraftStore";
import { waitForDraftHeroTransition } from "./components/chat/draftHeroTransition";
import { insertInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { buildMessageContext, terminalContextReference } from "./lib/composerContextRecords";
import {
  environmentContextRecord,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import { formatTerminalContextReference, type TerminalContextDraft } from "./lib/terminalContext";
import { createDeferredStorage } from "./lib/storage";
import { questionAttachmentDraftId } from "./questionAttachments";

function makeImage(input: {
  id: string;
  previewUrl: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  lastModified?: number;
}): ComposerImageAttachment {
  const name = input.name ?? "image.png";
  const mimeType = input.mimeType ?? "image/png";
  const sizeBytes = input.sizeBytes ?? 4;
  const lastModified = input.lastModified ?? 1_700_000_000_000;
  const file = new File([new Uint8Array(sizeBytes).fill(1)], name, {
    type: mimeType,
    lastModified,
  });
  return {
    type: "image",
    id: input.id,
    name,
    mimeType,
    sizeBytes: file.size,
    previewUrl: input.previewUrl,
    file,
  };
}

function makeFile(id: string): ComposerFileAttachment {
  const file = new File(["report"], "report.pdf", { type: "application/pdf" });
  return {
    type: "file",
    id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    file,
  };
}

function makeTerminalContext(input: {
  id: string;
  text?: string;
  terminalId?: string;
  terminalLabel?: string;
  lineStart?: number;
  lineEnd?: number;
}): TerminalContextDraft {
  return {
    id: input.id,
    threadId: ThreadId.make("thread-dedupe"),
    terminalId: input.terminalId ?? "default",
    terminalLabel: input.terminalLabel ?? "Terminal 1",
    lineStart: input.lineStart ?? 4,
    lineEnd: input.lineEnd ?? 5,
    text: input.text ?? "git status\nOn branch main",
    createdAt: "2026-03-13T12:00:00.000Z",
  };
}

function resetComposerDraftStore() {
  useComposerDraftStore.setState({
    rewindingThreadKeys: new Set(),
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    backgroundSubmissionThreadKeys: {},
    promotedDraftRedirects: {},
    stickyModelSelectionByProvider: {},
    stickyOptionsByModelByProvider: {},
    stickyActiveProvider: null,
  });
}

function modelSelection(
  provider: ProviderDriverKind,
  model: string,
  options?: Record<string, string | boolean | undefined>,
): ModelSelection {
  return createModelSelection(defaultInstanceIdForDriver(provider), model, toSelections(options));
}

const TEST_ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const OTHER_TEST_ENVIRONMENT_ID = EnvironmentId.make("environment-remote");
const LEGACY_TEST_ENVIRONMENT_ID = EnvironmentId.make("__legacy__");

function threadKeyFor(
  threadId: ThreadId,
  environmentId: EnvironmentId = LEGACY_TEST_ENVIRONMENT_ID,
): string {
  if (environmentId === LEGACY_TEST_ENVIRONMENT_ID) {
    return threadId;
  }
  return scopedThreadKey(scopeThreadRef(environmentId, threadId));
}

function draftFor(threadId: ThreadId, environmentId: EnvironmentId = LEGACY_TEST_ENVIRONMENT_ID) {
  const store = useComposerDraftStore.getState().draftsByThreadKey;
  return store[threadKeyFor(threadId, environmentId)] ?? store[threadId] ?? undefined;
}

function draftByKey(key: string) {
  return useComposerDraftStore.getState().draftsByThreadKey[key] ?? undefined;
}

describe("composerDraftStore addImages", () => {
  const threadId = ThreadId.make("thread-dedupe");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  let originalRevokeObjectUrl: typeof URL.revokeObjectURL;
  let revokeSpy: ReturnType<typeof vi.fn<(url: string) => void>>;

  beforeEach(() => {
    resetComposerDraftStore();
    originalRevokeObjectUrl = URL.revokeObjectURL;
    revokeSpy = vi.fn();
    URL.revokeObjectURL = revokeSpy;
  });

  afterEach(() => {
    URL.revokeObjectURL = originalRevokeObjectUrl;
  });

  it("deduplicates byte-identical images across calls and keeps distinct bytes", () => {
    // Hydrated copies get fresh lastModified values, like a restored stash or draft.
    const persisted = (id: string, fill: number) => ({
      id,
      name: "same.png",
      mimeType: "image/png",
      sizeBytes: 9,
      dataUrl: `data:image/png;base64,${btoa(String.fromCharCode(...new Uint8Array(9).fill(fill)))}`,
    });
    const [first, repeat, different] = hydrateImagesFromPersisted([
      persisted("img-a", 1),
      persisted("img-b", 1),
      persisted("img-c", 2),
    ]);
    const store = useComposerDraftStore.getState();

    expect(store.addImage(threadRef, first!)).toBe(true);
    expect(store.addImage(threadRef, { ...repeat!, previewUrl: "blob:b" })).toBe(false);
    expect(store.addImage(threadRef, different!)).toBe(true);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.images.map((image) => image.id)).toEqual(["img-a", "img-c"]);
    expect(revokeSpy).toHaveBeenCalledWith("blob:b");
  });

  it("replaces an edited image in place and keeps its last save on disk when moved", () => {
    const store = useComposerDraftStore.getState();
    const first = makeImage({ id: "first", previewUrl: "blob:first" });
    const second = makeImage({ id: "second", previewUrl: "blob:second", sizeBytes: 6 });
    const threadKey = queuedRunEditDraftId(threadRef, "run:edit");
    store.addImages(threadKey, [first, second]);
    useComposerDraftStore.setState((state) => ({
      draftsByThreadKey: {
        ...state.draftsByThreadKey,
        [threadKey]: {
          ...state.draftsByThreadKey[threadKey]!,
          persistedAttachments: [first, second].map(({ id, name, mimeType, sizeBytes }) => ({
            id,
            name,
            mimeType,
            sizeBytes,
            dataUrl: `data:${mimeType};base64,AA==`,
          })),
        },
      },
    }));
    const edited = new File([new Uint8Array(12).fill(3)], "second.png", { type: "image/png" });

    const saved = partializeComposerDraftStoreState(useComposerDraftStore.getState());
    expect(store.replaceImageFile(threadKey, "second", edited)).toBe(true);
    store.moveComposerContent(threadKey, threadRef);

    const draft = store.getComposerDraft(threadRef);
    expect(draft?.images.map((image) => image.id)).toEqual(["first", "second"]);
    expect(draft?.images[1]).toMatchObject({ file: edited, sizeBytes: 12 });
    expect(draft?.images[1]?.previewUrl).not.toBe("blob:second");
    expect(draft?.persistedAttachments.map((attachment) => attachment.id)).toEqual(["first"]);
    const moved = partializeComposerDraftStoreState(useComposerDraftStore.getState(), saved);
    expect(moved.draftsByThreadKey[threadKey]).toBeUndefined();
    expect(moved.draftsByThreadKey[scopedThreadKey(threadRef)]?.attachments).toEqual(
      saved.draftsByThreadKey[threadKey]?.attachments,
    );
    expect(revokeSpy).toHaveBeenCalledWith("blob:second");
    expect(store.replaceImageFile(threadRef, "missing", edited)).toBe(false);
  });
});

describe("composerDraftStore file attachments", () => {
  const threadId = ThreadId.make("thread-files");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("persists uploaded file references without including file contents", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadRef, [
      { ...makeFile("file-1"), source: { _tag: "pasted-text" as const } },
    ]);
    store.setFileUpload(threadRef, "file-1", TEST_ENVIRONMENT_ID, "pending-report-pdf");

    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const options = persistApi.getOptions();
    const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());

    expect(persisted.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files).toEqual(
      [
        {
          id: "file-1",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 6,
          attachmentId: "pending-report-pdf",
          environmentId: TEST_ENVIRONMENT_ID,
          source: { _tag: "pasted-text" },
        },
      ],
    );

    const hydrated = options.merge(persisted, useComposerDraftStore.getState());
    expect(hydrated.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files).toEqual([
      {
        type: "file",
        id: "file-1",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 6,
        file: null,
        uploadedAttachmentId: "pending-report-pdf",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
        source: { _tag: "pasted-text" },
      },
    ]);
  });

  it("persists a pending file as a needs-reattach marker instead of dropping it", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadRef, [makeFile("file-pending")]);

    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const options = persistApi.getOptions();
    const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());

    expect(persisted.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files).toEqual(
      [
        {
          id: "file-pending",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 6,
        },
      ],
    );

    const hydrated = options.merge(persisted, useComposerDraftStore.getState());
    const hydratedFiles =
      hydrated.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files;
    expect(hydratedFiles).toEqual([
      {
        type: "file",
        id: "file-pending",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 6,
        file: null,
      },
    ]);
    expect(hydratedFiles?.every(composerFileNeedsReattach)).toBe(true);
  });

  it("enforces the combined file and image limit across separate updates", () => {
    const store = useComposerDraftStore.getState();
    const images = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) =>
      makeImage({
        id: `image-${index}`,
        name: `image-${index}.png`,
        previewUrl: `blob:image-${index}`,
      }),
    );
    store.addImages(threadRef, images);
    store.addFiles(threadRef, [
      makeFile("file-accepted"),
      { ...makeFile("file-overflow"), name: "other.pdf" },
    ]);
    expect(
      store.addImage(
        threadRef,
        makeImage({ id: "image-overflow", name: "overflow.png", previewUrl: "blob:overflow" }),
      ),
    ).toBe(false);

    const draft = store.getComposerDraft(threadRef);
    expect(draft?.images).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1);
    expect(draft?.files.map((file) => file.id)).toEqual(["file-accepted"]);
  });

  it("replaces a needs-reattach marker when the same file is picked again", () => {
    const store = useComposerDraftStore.getState();
    const marker: ComposerFileAttachment = { ...makeFile("file-marker"), file: null };
    store.addFiles(threadRef, [marker]);
    expect(store.getComposerDraft(threadRef)?.files.every(composerFileNeedsReattach)).toBe(true);

    const repicked = makeFile("file-repicked");
    store.addFiles(threadRef, [repicked]);

    const files = store.getComposerDraft(threadRef)?.files;
    expect(files?.map((file) => file.id)).toEqual(["file-repicked"]);
    expect(files?.[0]?.file).not.toBeNull();
    expect(files?.some(composerFileNeedsReattach)).toBe(false);
    const revision = {
      ...makeFile("file-revision"),
      file: new File(["edited"], "report.pdf", { type: "application/pdf" }),
    };
    expect(
      store.addFiles(threadRef, [{ ...repicked, id: "file-copy" }, revision]).addedIds,
    ).toEqual(["file-revision"]);
    expect(store.getComposerDraft(threadRef)?.files.map((file) => file.file)).toEqual([
      repicked.file,
      revision.file,
    ]);
  });
});

describe("composerDraftStore terminal contexts", () => {
  const threadId = ThreadId.make("thread-dedupe");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

  beforeEach(() => {
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
      stickyModelSelectionByProvider: {},
      stickyActiveProvider: null,
    });
  });

  it("keeps two selections of the same terminal rows that hold different text", () => {
    const first = makeTerminalContext({
      id: "ctx-1",
      lineStart: 7,
      lineEnd: 7,
      text: "error: foo",
    });
    const second = makeTerminalContext({
      id: "ctx-2",
      lineStart: 7,
      lineEnd: 7,
      text: "hint: bar",
    });

    const store = useComposerDraftStore.getState();
    expect(store.insertTerminalContext(threadRef, "", first, 0)).toBe(true);
    expect(store.insertTerminalContext(threadRef, "", second, 1)).toBe(true);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.terminalContexts.map((context) => context.text)).toEqual([
      "error: foo",
      "hint: bar",
    ]);
  });

  it("inserts terminal contexts at the requested inline prompt position", () => {
    const first = makeTerminalContext({ id: "ctx-1" });
    const second = makeTerminalContext({
      id: "ctx-2",
      terminalLabel: "Terminal 2",
      lineStart: 9,
      lineEnd: 10,
    });
    const firstInsertion = insertInlineContextReference(
      "alpha beta",
      6,
      terminalContextReference(first),
    );
    const secondInsertion = insertInlineContextReference(
      firstInsertion.prompt,
      0,
      terminalContextReference(second),
    );

    expect(
      useComposerDraftStore
        .getState()
        .insertTerminalContext(threadRef, firstInsertion.prompt, first, 0),
    ).toBe(true);
    expect(
      useComposerDraftStore
        .getState()
        .insertTerminalContext(threadRef, secondInsertion.prompt, second, 0),
    ).toBe(true);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.prompt).toBe(
      `${formatTerminalContextReference(second)} alpha ${formatTerminalContextReference(first)} beta`,
    );
    expect(draft?.terminalContexts.map((context) => context.id)).toEqual(["ctx-2", "ctx-1"]);
  });

  it("sanitizes malformed persisted drafts during merge", () => {
    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const mergedState = persistApi.getOptions().merge(
      {
        draftsByThreadId: {
          [threadId]: {
            prompt: "",
            attachments: "not-an-array",
            terminalContexts: "not-an-array",
            provider: "bogus-provider",
            modelOptions: "not-an-object",
          },
        },
        draftThreadsByThreadId: "not-an-object",
        projectDraftThreadIdByProjectKey: "not-an-object",
      },
      useComposerDraftStore.getInitialState(),
    );

    expect(mergedState.draftsByThreadKey[threadKeyFor(threadId)]).toBeUndefined();
    expect(mergedState.draftThreadsByThreadKey).toEqual({});
    expect(mergedState.logicalProjectDraftThreadKeyByLogicalProjectKey).toEqual({});
  });
});

describe("composerDraftStore context persistence", () => {
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("context-persistence"));
  const annotation: PreviewAnnotationPayload = {
    id: "retry-note",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    comment: "Keep the cart after a failed payment",
    elements: [],
    regions: [{ id: "error-region", rect: { x: 10, y: 20, width: 100, height: 50 } }],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: "2026-09-06T10:00:00.000Z",
  };

  beforeEach(resetComposerDraftStore);

  it("preserves snapshots and inline positions through repeated persistence and hydration", () => {
    const terminal = {
      ...makeTerminalContext({ id: "checkout-console" }),
      threadId: threadRef.threadId,
    };
    const store = useComposerDraftStore.getState();
    store.addTerminalContexts(threadRef, [terminal]);
    store.addPreviewAnnotation(threadRef, annotation);
    const terminalLink = formatTerminalContextReference(terminal);
    const prompt = `Inspect ${terminalLink}. Apply [Retry note](t3-context://v1/preview-annotation/preview-annotation_retry-note). Compare ${terminalLink} again.`;
    store.setPrompt(threadRef, prompt);
    let state = useComposerDraftStore.getState();
    const merge = useComposerDraftStore.persist.getOptions().merge!;

    for (let reload = 0; reload < 3; reload++) {
      state = merge(
        JSON.parse(JSON.stringify(partializeComposerDraftStoreState(state))),
        useComposerDraftStore.getInitialState(),
      );
      const draft = state.draftsByThreadKey[scopedThreadKey(threadRef)];
      expect(draft?.prompt).toBe(prompt);
      expect(draft?.terminalContexts).toEqual([terminal]);
      expect(draft?.previewAnnotations).toEqual([annotation]);
    }
  });

  it("reloads a review with its changed notes and redrawn picture", async () => {
    const store = useComposerDraftStore.getState();
    const picture = (id: string, content: string) => ({
      ...makeImage({ id, previewUrl: `data:image/png;base64,${btoa(content)}` }),
      file: new File([content], `${id}.png`, { type: "image/png" }),
    });
    const saved = ({ id, name, mimeType, sizeBytes, previewUrl }: ComposerImageAttachment) => ({
      id,
      name,
      mimeType,
      sizeBytes,
      dataUrl: previewUrl,
    });
    const [review, receipt] = [picture(annotation.id, "two pins"), picture("receipt", "receipt")];
    store.setPrompt(threadRef, "Ticket memo");
    store.addImages(threadRef, [review, receipt]);
    store.addPreviewAnnotation(threadRef, annotation, { insertAtCaret: false });
    void store.syncPersistedAttachments(threadRef, [review, receipt].map(saved));
    const draft = () => useComposerDraftStore.getState().getComposerDraft(threadRef)!;
    const previous = draft().previewAnnotations[0]!;
    const next = { ...previous, comment: "Keep the cart", regions: [] };
    const redrawn = picture(annotation.id, "one pin");
    const change = () =>
      store.replacePreviewAnnotation(threadRef, previous, next, {
        image: redrawn,
        dataUrl: redrawn.previewUrl,
      });
    expect(change()).toBe(true);
    expect(change()).toBe(false);

    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const reloaded = merge(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getInitialState(),
    ).draftsByThreadKey[scopedThreadKey(threadRef)]!;
    expect(reloaded.previewAnnotations).toEqual([next]);
    expect(await Promise.all(reloaded.images.map(({ file }) => file.text()))).toEqual([
      "one pin",
      "receipt",
    ]);
    expect(reloaded.prompt).toMatch(/^Ticket memo \[/);
  });

  // regression: #35010 typing a draft in one tab erased drafts another tab saved after it loaded
  it("keeps a draft another tab saved after this tab loaded", async () => {
    const sharedStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", sharedStorage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const thisTab = await import("./composerDraftStore");
      vi.resetModules();
      const otherTab = await import("./composerDraftStore");
      const betaRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("beta-new-thread"));
      const alphaRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("alpha-new-thread"));

      otherTab.useComposerDraftStore.getState().setPrompt(betaRef, "beta draft");
      await vi.advanceTimersByTimeAsync(300);
      window.dispatchEvent(
        Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
      );
      const before = sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
      thisTab.useComposerDraftStore.getState().setPrompt(alphaRef, "alpha draft");
      vi.spyOn(sharedStorage, "getItem").mockImplementationOnce(() => {
        throw new Error("Storage temporarily unavailable");
      });
      await vi.advanceTimersByTimeAsync(300);
      expect(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toBe(before);

      window.dispatchEvent(new Event("beforeunload"));
      const saved = JSON.parse(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY) as string);
      expect(saved.state.draftsByThreadKey[scopedThreadKey(betaRef)]?.prompt).toBe("beta draft");
      expect(saved.state.draftsByThreadKey[scopedThreadKey(alphaRef)]?.prompt).toBe("alpha draft");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  describe("a draft open in two tabs", () => {
    type DraftStore = typeof useComposerDraftStore;
    type DraftActions = ReturnType<DraftStore["getState"]>;
    const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("two-tab-thread"));
    const image = {
      id: "first",
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 1,
      dataUrl: "data:image/png;base64,AA==",
    };
    let sharedStorage: ReturnType<typeof createMemoryStorage>;

    beforeEach(() => {
      sharedStorage = createMemoryStorage();
      vi.stubGlobal("localStorage", sharedStorage);
      vi.stubGlobal("window", new EventTarget());
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    });

    const openStore = async (): Promise<DraftStore> => {
      vi.resetModules();
      return (await import("./composerDraftStore")).useComposerDraftStore;
    };
    const savedDraft = () =>
      JSON.parse(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY) as string).state
        .draftsByThreadKey[scopedThreadKey(threadRef)];
    const saveFirstImage = async (uploader: DraftActions) => {
      uploader.setPrompt(threadRef, "uploader draft");
      uploader.addImages(threadRef, hydrateImagesFromPersisted([image]));
      await uploader.syncPersistedAttachments(threadRef, [image]);
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "uploader draft", attachments: [image] });
    };
    /** Both tabs load what `seed` saved. */
    const openTabs = async (seed: (uploader: DraftActions) => void) => {
      const uploader = (await openStore()).getState();
      seed(uploader);
      await vi.advanceTimersByTimeAsync(300);
      const editorStore = await openStore();
      return { uploader, editor: editorStore.getState(), editorStore };
    };
    const openEditorBeforeUpload = async (seed: (uploader: DraftActions) => void) => {
      const { uploader, editor } = await openTabs(seed);
      await saveFirstImage(uploader);
      return editor;
    };
    const seedText = (uploader: DraftActions) => uploader.setPrompt(threadRef, "draft");
    const seedSettings = (uploader: DraftActions) =>
      uploader.setRuntimeMode(threadRef, "approval-required");

    it("keeps both unsent edits through a storage event, another collision and a reload", async () => {
      const seed = "まず第一に";
      const { uploader, editor } = await openTabs((tab) => tab.setPrompt(threadRef, seed));
      const sync = () =>
        window.dispatchEvent(
          Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
        );
      uploader.setPrompt(threadRef, seed + " A1");
      editor.setPrompt(threadRef, seed + " B1");
      window.dispatchEvent(new Event("pagehide"));
      sync();
      const first = savedDraft();
      expect([first.prompt, ...(first.recoveredPrompts ?? [])].sort()).toEqual([
        seed + " A1",
        seed + " B1",
      ]);

      editor.setPrompt(threadRef, first.prompt + " B2");
      await vi.advanceTimersByTimeAsync(1);
      uploader.setPrompt(threadRef, first.prompt + " A2");
      await vi.advanceTimersByTimeAsync(299);
      sync();
      await vi.advanceTimersByTimeAsync(1);
      sync();
      const reloaded = (await openStore()).getState();
      const draft = reloaded.getComposerDraft(threadRef)!;
      expect(draft.prompt).toBe(first.prompt + " A2");
      expect(draft.recoveredPrompts).toEqual([first.prompt + " B2", ...first.recoveredPrompts]);
      expect(editor.getComposerDraft(threadRef)).toEqual(draft);
      expect(uploader.getComposerDraft(threadRef)).toEqual(draft);
      reloaded.resolveRecoveredPrompt(threadRef, first.prompt + " B2", "restore");
      expect(reloaded.getComposerDraft(threadRef)?.prompt).toBe(first.prompt + " B2");
      expect(reloaded.getComposerDraft(threadRef)?.recoveredPrompts).toContain(draft.prompt);
      reloaded.clearComposerContent(threadRef);
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft().prompt).toBe("");
      expect(savedDraft().recoveredPrompts).toContain(draft.prompt);
      for (const text of savedDraft().recoveredPrompts) {
        reloaded.resolveRecoveredPrompt(threadRef, text, "discard");
      }
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toBeUndefined();
    });

    it.each(["edit first", "clear first", "same revision", "same revision clear first"])(
      "keeps only the concurrent edit recoverable when the other tab erases the prompt (%s)",
      async (order) => {
        const { uploader, editor } = await openTabs((tab) => {
          seedText(tab);
          if (order === "same revision clear first") seedSettings(tab);
        });
        const before = sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
        const sync = () =>
          window.dispatchEvent(
            Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
          );
        uploader.setPrompt(threadRef, "draft with new notes");
        await vi.advanceTimersByTimeAsync(1);
        editor.setPrompt(threadRef, "");
        if (order.endsWith("clear first")) {
          const tab = await import("./composerDraftStore");
          expect(tab.flushComposerDraftPersistence()).toEqual({ ok: true });
          if (order === "same revision clear first") {
            vi.spyOn(sharedStorage, "getItem").mockReturnValueOnce(before);
            await vi.advanceTimersByTimeAsync(299);
          }
          sync();
        } else {
          await vi.advanceTimersByTimeAsync(299);
          if (order === "same revision") {
            vi.spyOn(sharedStorage, "getItem").mockReturnValueOnce(before);
          }
          await vi.advanceTimersByTimeAsync(1);
        }
        sync();
        const expected = { prompt: "", recoveredPrompts: ["draft with new notes"] };
        expect(savedDraft()).toMatchObject(expected);
        expect(uploader.getComposerDraft(threadRef)).toMatchObject(expected);
        expect(editor.getComposerDraft(threadRef)).toMatchObject(expected);
        expect((await openStore()).getState().getComposerDraft(threadRef)).toMatchObject(expected);
        if (order === "same revision clear first") {
          expect(savedDraft().runtimeMode).toBe("approval-required");
        }
      },
    );

    it("does not save the erased text when another tab already saw the edit", async () => {
      const { uploader, editor } = await openTabs(seedText);
      uploader.setPrompt(threadRef, "seen by both");
      await vi.advanceTimersByTimeAsync(300);
      window.dispatchEvent(
        Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
      );
      expect(editor.getComposerDraft(threadRef)?.prompt).toBe("seen by both");
      editor.setPrompt(threadRef, "");
      await vi.advanceTimersByTimeAsync(300);
      window.dispatchEvent(
        Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
      );
      expect(savedDraft()).toBeUndefined();
      expect(uploader.getComposerDraft(threadRef)).toBeNull();
      expect(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain("seen by both");
    });

    it("recovers a write displaced by another tab committing the same revision", async () => {
      const { uploader, editor } = await openTabs(seedText);
      const before = sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
      uploader.setPrompt(threadRef, "first");
      await vi.advanceTimersByTimeAsync(1);
      editor.setPrompt(threadRef, "second");
      await vi.advanceTimersByTimeAsync(299);
      vi.spyOn(sharedStorage, "getItem").mockReturnValueOnce(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(savedDraft().prompt).toBe("second");
      window.dispatchEvent(
        Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
      );
      expect(savedDraft()).toMatchObject({ prompt: "second", recoveredPrompts: ["first"] });
      expect(uploader.getComposerDraft(threadRef)).toEqual(editor.getComposerDraft(threadRef));
    });

    it("saves a dirty first edit before accepting a newer storage event without echoing it", async () => {
      const first = (await openStore()).getState();
      vi.resetModules();
      const second = await import("./composerDraftStore");
      first.setPrompt(threadRef, "line one\nline two");
      await vi.advanceTimersByTimeAsync(1);
      second.useComposerDraftStore.getState().setPrompt(threadRef, "later text");
      expect(second.flushComposerDraftPersistence()).toEqual({ ok: true });
      const sync = () =>
        window.dispatchEvent(
          Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
        );
      sync();
      expect(first.getComposerDraft(threadRef)).toMatchObject({
        prompt: "later text",
        recoveredPrompts: ["line one\nline two"],
      });
      const saved = sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
      sync();
      await vi.advanceTimersByTimeAsync(300);
      expect(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toBe(saved);
      expect(second.useComposerDraftStore.getState().getComposerDraft(threadRef)).toEqual(
        first.getComposerDraft(threadRef),
      );
    });

    it("keeps the first image the other tab saved when this tab edits the prompt", async () => {
      const editor = await openEditorBeforeUpload(seedText);
      editor.setPrompt(threadRef, "edited draft");
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "edited draft", attachments: [image] });
    });

    it.each([
      ["a saved draft", seedText, "follow-up"],
      ["no saved draft", () => {}, "follow-up"],
      ["only a runtime mode saved", seedSettings, "follow-up"],
    ])(
      "does not give the other tab's image to a follow-up typed right after a send: %s",
      async (_name, seed, followUp) => {
        const editor = await openEditorBeforeUpload(seed);
        editor.setPrompt(threadRef, "sent message");
        editor.clearComposerContent(threadRef);
        editor.setPrompt(threadRef, followUp);
        await vi.advanceTimersByTimeAsync(300);
        expect(savedDraft()).toMatchObject({ prompt: followUp, attachments: [] });
      },
    );

    it.each([
      ["during", false],
      ["after", true],
    ])(
      "does not give an image saved while a message uploads to a follow-up typed %s the upload",
      async (_name, finishUpload) => {
        const { uploader, editor } = await openTabs(seedText);
        const upload = Promise.withResolvers<void>();
        editor.clearComposerContent(threadRef, { keepSavedUntil: upload.promise });
        await vi.advanceTimersByTimeAsync(300);
        await saveFirstImage(uploader);
        if (finishUpload) {
          upload.resolve();
          await upload.promise;
        }
        editor.setPrompt(threadRef, "follow-up");
        await vi.advanceTimersByTimeAsync(300);
        expect(savedDraft()).toMatchObject({ prompt: "follow-up", attachments: [] });
      },
    );

    it("does not give the other tab's image to a follow-up typed after an upload finishes", async () => {
      const editor = await openEditorBeforeUpload(seedText);
      const upload = Promise.withResolvers<void>();
      editor.clearComposerContent(threadRef, { keepSavedUntil: upload.promise });
      await vi.advanceTimersByTimeAsync(300);
      upload.resolve();
      await upload.promise;
      editor.setPrompt(threadRef, "follow-up");
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "follow-up", attachments: [] });
    });

    it("keeps the other tab's image when a discarded draft is restored before it is saved", async () => {
      const { uploader, editor, editorStore } = await openTabs(seedText);
      await saveFirstImage(uploader);
      const key = scopedThreadKey(threadRef);
      const discarded = editorStore.getState().draftsByThreadKey[key]!;
      editor.clearComposerContent(threadRef);
      editorStore.setState((state) => ({
        draftsByThreadKey: { ...state.draftsByThreadKey, [key]: discarded },
      }));
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "uploader draft", attachments: [image] });
    });

    it("leaves the other tab's draft alone after a send with no follow-up", async () => {
      const editor = await openEditorBeforeUpload(seedSettings);
      editor.setPrompt(threadRef, "sent message");
      editor.clearComposerContent(threadRef);
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "uploader draft", attachments: [image] });
    });
  });

  it("keeps a new image saved when its verification flush cannot read storage", async () => {
    const sharedStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", sharedStorage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const tab = await import("./composerDraftStore");
      const store = tab.useComposerDraftStore.getState();
      store.setPrompt(threadRef, "with image");
      await vi.advanceTimersByTimeAsync(300);

      const image = makeImage({ id: "img-retry", previewUrl: "blob:img-retry" });
      store.addImage(threadRef, image);
      const attachment = {
        id: image.id,
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
        dataUrl: "data:image/png;base64,AA==",
      };
      vi.spyOn(sharedStorage, "getItem").mockImplementationOnce(() => {
        throw new Error("Storage temporarily unavailable");
      });
      expect(await store.syncPersistedAttachments(threadRef, [attachment])).toBe(false);

      const draft = () =>
        tab.useComposerDraftStore.getState().draftsByThreadKey[scopedThreadKey(threadRef)];
      expect(draft()?.persistedAttachments).toEqual([attachment]);
      expect(draft()?.nonPersistedImageIds).toEqual([image.id]);
      window.dispatchEvent(new Event("beforeunload"));
      expect(draft()?.nonPersistedImageIds).toEqual([]);
      const saved = JSON.parse(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY) as string);
      expect(saved.state.draftsByThreadKey[scopedThreadKey(threadRef)]?.attachments).toEqual([
        attachment,
      ]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

describe("composerDraftStore thread contexts", () => {
  const threadId = ThreadId.make("thread-with-context");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const attached = threadContextRecord(
    scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("attached-thread")),
    "Fix [login] flow",
  );

  beforeEach(resetComposerDraftStore);

  it("attaches once per thread, appends one chip, and survives persistence", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "Compare with");
    store.addThreadContexts(threadRef, [attached]);
    store.addThreadContexts(threadRef, [attached, { ...attached, title: "renamed" }]);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.threadContexts).toEqual([attached]);
    expect(attached.label).toBe("Fix login flow");
    expect(draft?.prompt).toBe(
      `Compare with [${attached.label}](t3-context://v1/thread/${attached.contextId}) `,
    );

    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const hydrated = merge(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getInitialState(),
    );
    expect(hydrated.draftsByThreadKey[scopedThreadKey(threadRef)]?.threadContexts).toEqual([
      attached,
    ]);
    expect(hydrated.draftsByThreadKey[scopedThreadKey(threadRef)]?.prompt).toBe(draft?.prompt);
  });
});

describe("composerDraftStore environment contexts", () => {
  const threadId = ThreadId.make("thread-with-machine");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const vps = environmentContextRecord(EnvironmentId.make("environment-vps"), "Hetzner [vps]");

  beforeEach(resetComposerDraftStore);

  it("mentions a machine once, survives persistence, and sends only its identity", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "Run it on");
    store.addEnvironmentContexts(threadRef, [vps]);
    store.addEnvironmentContexts(threadRef, [{ ...vps, label: "renamed" }]);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.environmentContexts).toEqual([vps]);
    expect(vps.label).toBe("Hetzner vps");
    expect(draft?.prompt).toBe(
      `Run it on [${vps.label}](t3-context://v1/environment/${vps.contextId}) `,
    );

    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const hydrated = merge(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getInitialState(),
    );
    const restored = hydrated.draftsByThreadKey[scopedThreadKey(threadRef)];
    expect(restored?.environmentContexts).toEqual([vps]);
    expect(restored?.prompt).toBe(draft?.prompt);

    expect(
      buildMessageContext({
        terminalContexts: [],
        reviewComments: [],
        previewAnnotations: [],
        environmentContexts: restored?.environmentContexts ?? [],
      })?.records,
    ).toEqual([
      {
        version: 1,
        kind: "environment",
        contextId: vps.contextId,
        label: "Hetzner vps",
        environmentId: "environment-vps",
      },
    ]);
  });
});

describe("composerDraftStore project draft thread mapping", () => {
  const projectId = ProjectId.make("project-a");
  const otherProjectId = ProjectId.make("project-b");
  const projectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, projectId);
  const otherProjectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, otherProjectId);
  const remoteProjectRef = scopeProjectRef(OTHER_TEST_ENVIRONMENT_ID, projectId);
  const threadId = ThreadId.make("thread-a");
  const otherThreadId = ThreadId.make("thread-b");
  const draftId = DraftId.make("draft-a");
  const otherDraftId = DraftId.make("draft-b");
  const localDraftId = DraftId.make("draft-local");
  const remoteDraftId = DraftId.make("draft-remote");

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("clears composer data for one environment without touching another", () => {
    const store = useComposerDraftStore.getState();
    const localThreadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
    const remoteThreadRef = scopeThreadRef(OTHER_TEST_ENVIRONMENT_ID, otherThreadId);
    const localQueuedEditDraftId = queuedRunEditDraftId(localThreadRef, "run:local");
    const remoteQueuedEditDraftId = queuedRunEditDraftId(remoteThreadRef, "run:remote");
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const revokeSpy = vi.fn<(url: string) => void>();
    URL.revokeObjectURL = revokeSpy;

    try {
      store.setProjectDraftThreadId(projectRef, localDraftId, { threadId });
      store.setProjectDraftThreadId(remoteProjectRef, remoteDraftId, {
        threadId: otherThreadId,
      });
      store.setPrompt(localDraftId, "local draft");
      store.setPrompt(remoteDraftId, "remote draft");
      store.addImage(localDraftId, makeImage({ id: "img-local", previewUrl: "blob:local-draft" }));
      store.setPrompt(localThreadRef, "local thread draft");
      store.setPrompt(remoteThreadRef, "remote thread draft");
      store.addFiles(remoteThreadRef, [
        {
          ...makeFile("stale-upload"),
          file: null,
          uploadEnvironmentId: TEST_ENVIRONMENT_ID,
          uploadedAttachmentId: "old-server-upload",
        },
      ]);
      store.setPrompt(localQueuedEditDraftId, "local queued edit");
      store.addImage(
        localQueuedEditDraftId,
        makeImage({ id: "img-local-queued", previewUrl: "blob:local-queued-edit" }),
      );
      store.setPrompt(remoteQueuedEditDraftId, "remote queued edit");
      useComposerDraftStore.setState({
        rewindingThreadKeys: new Set([
          threadKeyFor(threadId, TEST_ENVIRONMENT_ID),
          threadKeyFor(otherThreadId, OTHER_TEST_ENVIRONMENT_ID),
        ]),
      });

      onTestFinished(clearAllComposerDraftHistory);
      const cachedChips = (draftKey: string) =>
        getOrCreateComposerDraftPayloads(
          draftKey,
          () => new Set(["deleted chip"]),
          (chips) => chips.clear(),
        );
      // An emptied draft keeps its undo history without a store row.
      const emptiedLocalChips = cachedChips(
        composerTargetKey(scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("thread-emptied"))),
      );
      const localDraftChips = cachedChips(localDraftId);
      const remoteThreadChips = cachedChips(composerTargetKey(remoteThreadRef));

      clearComposerDraftsEnvironment(TEST_ENVIRONMENT_ID);

      expect(emptiedLocalChips.size).toBe(0);
      expect(localDraftChips.size).toBe(0);
      expect(remoteThreadChips.size).toBe(1);

      const next = useComposerDraftStore.getState();
      expect([...next.rewindingThreadKeys]).toEqual([
        threadKeyFor(otherThreadId, OTHER_TEST_ENVIRONMENT_ID),
      ]);
      expect(next.getDraftThreadByProjectRef(projectRef)).toBeNull();
      expect(next.getDraftThreadByProjectRef(remoteProjectRef)).not.toBeNull();
      expect(next.getComposerDraft(localDraftId)).toBeNull();
      expect(next.getComposerDraft(remoteDraftId)?.prompt).toBe("remote thread draft");
      expect(next.getComposerDraft(localThreadRef)).toBeNull();
      expect(next.getComposerDraft(remoteThreadRef)?.prompt).toBe("remote thread draft");
      const retained = next.getComposerDraft(remoteThreadRef)?.files[0];
      expect(retained?.uploadEnvironmentId).toBeUndefined();
      expect(retained?.uploadedAttachmentId).toBeUndefined();
      expect(retained && composerFileNeedsReattach(retained)).toBe(true);
      expect(next.getComposerDraft(localQueuedEditDraftId)).toBeNull();
      expect(next.getComposerDraft(remoteQueuedEditDraftId)?.prompt).toBe("remote queued edit");
      expect(revokeSpy).toHaveBeenCalledWith("blob:local-draft");
      expect(revokeSpy).toHaveBeenCalledWith("blob:local-queued-edit");
    } finally {
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it("starts a draft in Auto and keeps the mode an existing draft holds", () => {
    const store = useComposerDraftStore.getState();
    const mode = () => useComposerDraftStore.getState().getDraftSession(draftId)?.runtimeMode;
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    expect(mode()).toBe("auto");
    store.setDraftThreadContext(draftId, { runtimeMode: "full-access" });
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    expect(mode()).toBe("full-access");
  });

  it("clears an environment's question attachment drafts", () => {
    const store = useComposerDraftStore.getState();
    const localQuestionDraftId = questionAttachmentDraftId(
      TEST_ENVIRONMENT_ID,
      threadId,
      "request-1",
      "question-1",
    );
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const revokeSpy = vi.fn<(url: string) => void>();
    URL.revokeObjectURL = revokeSpy;

    try {
      store.setPrompt(localQuestionDraftId, "question answer");
      store.addImages(localQuestionDraftId, [
        makeImage({ id: "img-question", previewUrl: "blob:local-question" }),
      ]);

      clearComposerDraftsEnvironment(TEST_ENVIRONMENT_ID);

      const next = useComposerDraftStore.getState();
      expect(next.getComposerDraft(localQuestionDraftId)).toBeNull();
      expect(partializeComposerDraftStoreState(next).draftsByThreadKey).not.toHaveProperty(
        localQuestionDraftId,
      );
      expect(revokeSpy).toHaveBeenCalledWith("blob:local-question");
    } finally {
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it("does not save an environment's message that is still uploading after it is removed", () => {
    const store = useComposerDraftStore.getState();
    const localThreadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
    const localThreadKey = threadKeyFor(threadId, TEST_ENVIRONMENT_ID);
    const upload = Promise.withResolvers<void>();
    store.setPrompt(localThreadRef, "message being sent");
    store.clearComposerContent(localThreadRef, { keepSavedUntil: upload.promise });
    expect(useComposerDraftStore.getState().sendingDraftsByThreadKey).toHaveProperty(
      localThreadKey,
    );

    clearComposerDraftsEnvironment(TEST_ENVIRONMENT_ID);

    const next = useComposerDraftStore.getState();
    expect(next.sendingDraftsByThreadKey).not.toHaveProperty(localThreadKey);
    expect(partializeComposerDraftStoreState(next).draftsByThreadKey).not.toHaveProperty(
      localThreadKey,
    );
    upload.resolve();
  });

  // The first message would otherwise get the thread's own write access.
  it("keeps a draft's Design choice through a machine move and a reload", () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    store.setDraftThreadContext(draftId, { design: { mode: "design" } });
    store.setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), remoteProjectRef, draftId, {
      threadId,
    });

    const state = useComposerDraftStore.getState();
    const hydrated = useComposerDraftStore.persist.getOptions().merge!(
      JSON.parse(JSON.stringify(partializeComposerDraftStoreState(state))),
      useComposerDraftStore.getInitialState(),
    );
    expect(hydrated.draftThreadsByThreadKey[draftId]?.design).toEqual({ mode: "design" });
  });

  it("keeps a group draft apart from the project's ordinary draft, through a reload", () => {
    const store = useComposerDraftStore.getState();
    const group = { id: "group-1", name: "Launch" };
    const logicalKey = scopedProjectKey(projectRef);
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    store.setPrompt(draftId, "ordinary draft");
    store.setLogicalProjectDraftThreadId(logicalKey, projectRef, otherDraftId, {
      threadId: otherThreadId,
      group,
    });

    // An ordinary New thread still opens its own draft, and never the group's.
    const next = useComposerDraftStore.getState();
    expect(next.getDraftSessionByLogicalProjectKey(logicalKey)?.draftId).toBe(draftId);
    expect(next.getComposerDraft(draftId)?.prompt).toBe("ordinary draft");
    expect(next.getDraftSessionByLogicalProjectKey(logicalKey, group.id)?.draftId).toBe(
      otherDraftId,
    );

    // The empty group draft keeps its group when it moves machine and when the app reloads.
    next.setDraftThreadContext(otherDraftId, { projectRef: remoteProjectRef });
    const state = useComposerDraftStore.getState();
    const hydrated = useComposerDraftStore.persist.getOptions().merge!(
      JSON.parse(JSON.stringify(partializeComposerDraftStoreState(state))),
      useComposerDraftStore.getInitialState(),
    );
    expect(hydrated.draftThreadsByThreadKey[otherDraftId]).toMatchObject({
      environmentId: OTHER_TEST_ENVIRONMENT_ID,
      logicalProjectKey: logicalKey,
      group,
    });
    expect(hydrated.draftThreadsByThreadKey[draftId]?.group).toBeUndefined();
    expect(hydrated.logicalProjectDraftThreadKeyByLogicalProjectKey[logicalKey]).toBe(draftId);
  });

  it("rotates a failed bootstrap thread id without losing its draft", () => {
    const store = useComposerDraftStore.getState();
    const retryThreadId = ThreadId.make("thread-retry");
    store.setProjectDraftThreadId(projectRef, draftId, {
      threadId,
      branch: "feature/test",
      worktreePath: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      envMode: "worktree",
      startFromOrigin: true,
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
    store.setPrompt(draftId, "keep this prompt");
    const initialRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
    const originalDraft = store.getComposerDraft(initialRef);
    expect(originalDraft?.prompt).toBe("keep this prompt");
    markPromotedDraftThreadByRef(initialRef);

    store.setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), projectRef, draftId, {
      threadId: retryThreadId,
      createdAt: "2026-01-01T00:01:00.000Z",
    });

    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
      threadId: retryThreadId,
      branch: "feature/test",
      worktreePath: null,
      createdAt: "2026-01-01T00:01:00.000Z",
      envMode: "worktree",
      startFromOrigin: true,
      runtimeMode: "approval-required",
      interactionMode: "plan",
      promotedTo: null,
    });
    expect(store.getComposerDraft(initialRef)).toBeNull();
    expect(store.getComposerDraft(scopeThreadRef(TEST_ENVIRONMENT_ID, retryThreadId))).toBe(
      originalDraft,
    );
    expect(store.getComposerDraft(draftId)?.prompt).toBe("keep this prompt");
  });

  it("keeps invested composer drafts alive unmapped when remapping a project to a new draft thread", () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    store.setPrompt(draftId, "keep me around");

    store.setProjectDraftThreadId(projectRef, otherDraftId, { threadId: otherThreadId });

    expect(useComposerDraftStore.getState().getDraftThreadByProjectRef(projectRef)?.threadId).toBe(
      otherThreadId,
    );
    expect(useComposerDraftStore.getState().getDraftThread(draftId)?.threadId).toBe(threadId);
    expect(draftByKey(draftId)?.prompt).toBe("keep me around");
  });

  it("does not clear composer drafts for existing server threads during promotion cleanup", () => {
    const store = useComposerDraftStore.getState();
    const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
    store.setPrompt(threadRef, "keep me");

    markPromotedDraftThreadByRef(scopeThreadRef(TEST_ENVIRONMENT_ID, threadId));

    expect(useComposerDraftStore.getState().getDraftThread(threadRef)).toBeNull();
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("keep me");
  });

  it("restores a failed draft without changing the fresh draft", () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    const sentDraft = useComposerDraftStore.getState().getDraftSession(draftId)!;
    markPromotedDraftThreadByRef(scopeThreadRef(TEST_ENVIRONMENT_ID, threadId));
    const freshId = DraftId.make("fresh-background-draft");
    store.setProjectDraftThreadId(projectRef, freshId, { threadId: ThreadId.make("fresh-thread") });
    store.setPrompt(freshId, "new work");
    store.setDraftThreadContext(draftId, { branch: "retry-base" });
    restoreFailedDraftThread(draftId, sentDraft, ThreadId.make("retry-thread"));
    store.setPrompt(draftId, "retry work");
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toBeNull();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.threadId).toBe(
      "retry-thread",
    );
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.branch).toBe("retry-base");
    expect(draftByKey(freshId)?.prompt).toBe("new work");
    expect(draftByKey(draftId)?.prompt).toBe("retry work");
  });

  it("restores a sent draft unpromoted when reloaded before its uploads finish", async () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    store.setPrompt(draftId, "unsent message");
    const knowledge = { ...projectRef, selection: { include: [], exclude: ["vault/rules.md"] } };
    store.setKnowledge(draftId, knowledge);
    const tickets = { ...projectRef, autoDispatch: false };
    store.setTickets(draftId, tickets);
    markPromotedDraftThreadByRef(scopeThreadRef(TEST_ENVIRONMENT_ID, threadId));
    const upload = Promise.withResolvers<void>();
    store.clearComposerContent(draftId, { keepSavedUntil: upload.promise });
    const reload = () =>
      useComposerDraftStore.persist.getOptions().merge!(
        JSON.parse(
          JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
        ),
        useComposerDraftStore.getInitialState(),
      );

    const duringUpload = reload();
    expect(duringUpload.draftThreadsByThreadKey[draftId]?.promotedTo).toBeNull();
    expect(duringUpload.draftsByThreadKey[draftId]?.prompt).toBe("unsent message");
    expect(duringUpload.draftsByThreadKey[draftId]?.knowledge).toEqual(knowledge);
    expect(duringUpload.draftsByThreadKey[draftId]?.tickets).toEqual(tickets);
    expect(store.getComposerDraft(draftId)?.knowledge).toBeUndefined();

    upload.resolve();
    await upload.promise;
    expect(reload().draftThreadsByThreadKey[draftId]?.promotedTo).toEqual(
      scopeThreadRef(TEST_ENVIRONMENT_ID, threadId),
    );
    expect(reload().draftsByThreadKey[draftId]?.knowledge).toBeUndefined();
    expect(reload().draftsByThreadKey[draftId]?.tickets).toEqual(tickets);
    const ref = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
    store.finalizePromotedDraftThread(draftId);
    expect(store.getComposerDraft(ref)?.tickets).toEqual(tickets);
    store.setTickets(ref, undefined);
    expect(store.getComposerDraft(ref)?.tickets).toBeUndefined();
  });

  it("clears branch and worktree but keeps env mode when remapping a draft to another environment", () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, {
      threadId,
      branch: "feature/local-only",
      worktreePath: "/tmp/local-worktree",
      envMode: "worktree",
      startFromOrigin: true,
    });
    store.setKnowledge(draftId, {
      ...projectRef,
      selection: { include: ["vault/rules.md"], exclude: [] },
    });
    store.setTickets(draftId, { ...projectRef, autoDispatch: true });

    store.setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), remoteProjectRef, draftId, {
      threadId,
    });
    expect(store.getComposerDraft(draftId)?.knowledge).toBeUndefined();
    expect(store.getComposerDraft(draftId)?.tickets).toBeUndefined();

    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
      environmentId: OTHER_TEST_ENVIRONMENT_ID,
      projectId,
      branch: null,
      worktreePath: null,
      envMode: "worktree",
      startFromOrigin: true,
    });
  });

  it.each(["setProjectDraftThreadId"] as const)(
    "clears stale upload metadata when retargeting a draft to another environment via %s",
    (method) => {
      const store = useComposerDraftStore.getState();
      const hydratedFile: ComposerFileAttachment = {
        ...makeFile("file-cross-environment"),
        file: null,
        uploadedAttachmentId: "local-environment-upload",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
      };
      const retarget = (target: typeof projectRef) => {
        if (method === "setProjectDraftThreadId") {
          store.setProjectDraftThreadId(target, draftId, { threadId });
        } else {
          store.setDraftThreadContext(draftId, { projectRef: target });
        }
      };

      store.setProjectDraftThreadId(projectRef, draftId, { threadId });
      store.addFiles(draftId, [hydratedFile]);

      retarget(otherProjectRef);
      expect(store.getComposerDraft(draftId)?.files[0]).toMatchObject({
        uploadedAttachmentId: "local-environment-upload",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
      });

      retarget(remoteProjectRef);

      const file = store.getComposerDraft(draftId)?.files[0];
      expect(file).toMatchObject({
        id: hydratedFile.id,
        file: null,
      });
      expect(file?.uploadedAttachmentId).toBeUndefined();
      expect(file?.uploadEnvironmentId).toBeUndefined();
      expect(file && composerFileNeedsReattach(file)).toBe(true);
    },
  );
});

function modelReconciliationHarness(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  initialStatus: EnvironmentShellStatus = "live",
) {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  onTestFinished(() => registry.dispose());
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const selectedThreadId = ThreadId.make("another-selected-thread");
  const thread: OrchestrationV2ThreadShell = {
    ...makeThreadProjectionFixture().thread,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
  };
  const initialSnapshot: OrchestrationV2ShellSnapshot = {
    schemaVersion: 1,
    snapshotSequence: 0,
    projects: [],
    archivedThreads: [],
    threads: [
      { ...thread, id: threadId },
      { ...thread, id: selectedThreadId },
    ],
  };
  const shellStateAtom = Atom.make<EnvironmentShellState>({
    ...EMPTY_SHELL_STATE,
    snapshot: Option.some(initialSnapshot),
    status: initialStatus,
  });
  const shellResultAtom = Atom.map(shellStateAtom, AsyncResult.success);
  const snapshotAtom = createEnvironmentSnapshotAtom(() => shellResultAtom)(environmentId);
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map([
      [
        environmentId,
        {
          target: new PrimaryConnectionTarget({
            environmentId,
            label: "Environment",
            httpBaseUrl: "https://example.test",
            wsBaseUrl: "wss://example.test",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ],
    ]),
  });
  // A pick sent to the thread: shown over the durable snapshot until it settles.
  const inFlightPickAtom = Atom.make<ModelSelection | null>(null);
  const visibleSnapshotAtom = Atom.make((get) => {
    const snapshot = get(snapshotAtom);
    const pick = get(inFlightPickAtom);
    if (!snapshot || !pick) return snapshot;
    return {
      ...snapshot,
      threads: snapshot.threads.map((candidate) =>
        candidate.id === threadId ? { ...candidate, modelSelection: pick } : candidate,
      ),
    };
  });
  const pendingThreadIdsAtom = Atom.map(
    inFlightPickAtom,
    (pick): ReadonlySet<ThreadId> => new Set(pick ? [threadId] : []),
  );
  const shells = createEnvironmentThreadShellAtoms({
    catalogValueAtom,
    connectionPhaseAtom: () => Atom.make("connected" as const),
    snapshotAtom: () => visibleSnapshotAtom,
    shellStateAtom: () => Atom.make({ status: "live" as const, removedAt: new Map() }),
    threadFamilyAtom: () => Atom.make(AsyncResult.initial()),
    hiddenThreadTagsAtom: () => Atom.make(null),
    threadGroupsEnabledAtom: () => Atom.make(true),
  });
  const selectedShell = shells.threadShellAtom({ environmentId, threadId: selectedThreadId });
  onTestFinished(registry.mount(selectedShell));
  onTestFinished(
    subscribeComposerDraftModelReconciliation({
      registry,
      threadShellAtom: shells.threadShellAtom,
      threadRefsAtom: shells.threadRefsAtom,
      shellStateAtom: () => shellResultAtom,
      pendingThreadIdsAtom: () => pendingThreadIdsAtom,
    }),
  );
  flush();
  return {
    flush,
    showInFlightPick(pick: ModelSelection | null) {
      registry.set(inFlightPickAtom, pick);
      flush();
    },
    setStatus(status: EnvironmentShellStatus) {
      registry.set(shellStateAtom, { ...registry.get(shellStateAtom), status });
      flush();
    },
    update(changes: Partial<OrchestrationV2ThreadShell>, status?: EnvironmentShellStatus) {
      const state = registry.get(shellStateAtom);
      const snapshot = Option.getOrThrow(state.snapshot);
      registry.set(shellStateAtom, {
        ...state,
        status: status ?? state.status,
        snapshot: Option.some(
          applyShellStreamEvent(snapshot, {
            kind: "thread.updated",
            location: "active",
            sequence: snapshot.snapshotSequence + 1,
            thread: { ...snapshot.threads[0]!, ...changes },
          }),
        ),
      });
      flush();
      expect(registry.get(selectedShell)?.id).toBe(selectedThreadId);
    },
    model: () => registry.get(shells.threadShellAtom({ environmentId, threadId }))!.modelSelection,
  };
}

type PromotionShell = NonNullable<
  Parameters<typeof resolveDraftPromotionNavigationTarget>[0]["serverThread"]
>;

function draftPromotionHarness() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  onTestFinished(() => registry.dispose());
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const threadRefsAtom = Atom.make<ReadonlyArray<ScopedThreadRef>>([]);
  const shellAtoms = new Map<string, Atom.Writable<PromotionShell | null>>();
  const shellAtom = (ref: ScopedThreadRef) => {
    const key = scopedThreadKey(ref);
    let atom = shellAtoms.get(key);
    if (!atom) {
      atom = Atom.make<PromotionShell | null>(null);
      shellAtoms.set(key, atom);
    }
    return atom;
  };
  onTestFinished(
    subscribeDraftThreadPromotion({ registry, threadRefsAtom, threadShellAtom: shellAtom }),
  );
  flush();
  return {
    flush,
    arrive(ref: ScopedThreadRef, shell: PromotionShell | null = null) {
      registry.set(shellAtom(ref), shell);
      registry.set(threadRefsAtom, [...registry.get(threadRefsAtom), ref]);
      flush();
    },
    updateShell(ref: ScopedThreadRef, shell: PromotionShell) {
      registry.set(shellAtom(ref), shell);
      flush();
    },
  };
}

it("takes an unsent draft along when its thread moves to another machine", () => {
  resetComposerDraftStore();
  const here = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("thread-moving"));
  const there = scopeThreadRef(EnvironmentId.make("environment-there"), ThreadId.make("moved"));
  type Shell = Pick<EnvironmentThreadShell, "handoff">;
  const move = { handoffId: "handoff", environmentId: there.environmentId, label: "There" };
  const shellAtom = Atom.make<Shell | null>({ handoff: { ...move, state: "departing" } });
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      task();
      return () => {};
    },
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(
    subscribeMovedComposerDrafts({
      registry,
      threadRefsAtom: Atom.make<ReadonlyArray<ScopedThreadRef>>([here]),
      threadShellAtom: () => shellAtom,
      catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }),
    }),
  );
  const store = useComposerDraftStore.getState();
  store.setPrompt(here, "Half-written message");
  expect(store.getComposerDraft(here)?.prompt).toBe("Half-written message");

  registry.set(shellAtom, {
    handoff: { ...move, state: "departed", threadId: there.threadId },
  });

  expect(store.getComposerDraft(there)?.prompt).toBe("Half-written message");
  expect(store.getComposerDraft(here)).toBeNull();
});

describe("composerDraftStore draft promotion", () => {
  const projectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("project-promotion"));
  const draftId = DraftId.make("draft-promotion");
  const threadId = ThreadId.make("thread-promotion");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const preparingRun = {
    runId: RunId.make("run-promotion"),
    status: "preparing" as const,
    requestedAt: "2026-03-29T00:00:00.000Z",
    startedAt: null,
    completedAt: null,
    assistantMessageId: null,
  };

  beforeEach(resetComposerDraftStore);

  it("stays on the draft until the server owns the send", () => {
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef: threadRef,
        serverThread: { latestRun: preparingRun, latestUserMessageAt: null },
        backgroundSubmissionPending: false,
      }),
    ).toBeNull();
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef: threadRef,
        serverThread: { latestRun: null, latestUserMessageAt: null },
        backgroundSubmissionPending: false,
      }),
    ).toBeNull();
    const persisted = { latestRun: preparingRun, latestUserMessageAt: "2026-03-29T00:00:00.000Z" };
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef: threadRef,
        serverThread: persisted,
        backgroundSubmissionPending: false,
      }),
    ).toBe(threadRef);
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef: threadRef,
        serverThread: persisted,
        backgroundSubmissionPending: true,
      }),
    ).toBeNull();
  });

  it("marks a draft promoting when its reserved thread arrives, then finalizes into it", async () => {
    const h = draftPromotionHarness();
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    store.setPrompt(draftId, "typed during setup");
    h.flush();
    expect(store.getDraftSession(draftId)?.promotedTo).toBeNull();

    h.arrive(threadRef, { latestRun: preparingRun, latestUserMessageAt: null });
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toEqual(
      threadRef,
    );

    h.updateShell(threadRef, {
      latestRun: preparingRun,
      latestUserMessageAt: "2026-03-29T00:00:00.000Z",
    });
    await waitForDraftHeroTransition();

    const state = useComposerDraftStore.getState();
    expect(state.getDraftSession(draftId)).toBeNull();
    expect(state.getPromotedDraftRedirect(draftId)).toEqual(threadRef);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("typed during setup");
  });

  it("holds a background submission on its draft until the send settles", async () => {
    const h = draftPromotionHarness();
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    beginBackgroundDraftSubmissionByRef(threadRef);
    h.arrive(threadRef, {
      latestRun: preparingRun,
      latestUserMessageAt: "2026-03-29T00:00:00.000Z",
    });
    await waitForDraftHeroTransition();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toEqual(
      threadRef,
    );

    clearBackgroundDraftSubmissionByRef(threadRef);
    h.flush();
    await waitForDraftHeroTransition();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)).toBeNull();
  });

  it("does not finalize a draft whose send failed and was restored", async () => {
    const h = draftPromotionHarness();
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    const sent = useComposerDraftStore.getState().getDraftSession(draftId)!;
    h.arrive(threadRef, {
      latestRun: { ...preparingRun, status: "failed" as const },
      latestUserMessageAt: null,
    });
    restoreFailedDraftThread(draftId, sent, ThreadId.make("retry-thread"));
    h.flush();
    await waitForDraftHeroTransition();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.threadId).toBe(
      "retry-thread",
    );
  });
});

type DraftTab = typeof import("./composerDraftStore");

describe("composerDraftStore promotion by another tab", () => {
  const projectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("project-two-tabs"));
  const draftId = DraftId.make("draft-two-tabs");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("thread-two-tabs"));
  const unrelatedRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("thread-unrelated"));
  const actions = (tab: DraftTab) => tab.useComposerDraftStore.getState();
  const promote = (tab: DraftTab) => tab.finalizePromotedDraftThreadByRef(threadRef);
  const swapImage = (tab: DraftTab) => {
    actions(tab).removeImage(draftId, "image-old");
    actions(tab).addImages(draftId, [makeImage({ id: "image-new", previewUrl: "blob:new" })]);
  };

  // Both tabs hold the saved draft "first message". Neither hears about the other's saves.
  const cases: ReadonlyArray<{
    readonly label: string;
    readonly image?: true;
    readonly run: (sender: DraftTab, peer: DraftTab, at: (tick: number) => void) => void;
    readonly prompt: string;
    readonly images?: ReadonlyArray<string>;
    readonly runtimeMode?: string;
    readonly interactionMode?: string;
    readonly savedAt?: number;
  }> = [
    {
      label: "newer follow-up over an older edit saved later",
      run: (sender, peer, at) => {
        at(1);
        actions(peer).clearComposerContent(draftId);
        promote(peer);
        at(2);
        actions(sender).setPrompt(draftId, "older edit");
        at(6);
        actions(peer).setPrompt(threadRef, "newer follow-up");
        peer.flushComposerDraftPersistence();
      },
      prompt: "newer follow-up",
    },
    {
      label: "newer edit over an older follow-up",
      run: (sender, peer, at) => {
        at(1);
        actions(peer).clearComposerContent(draftId);
        promote(peer);
        at(2);
        actions(peer).setPrompt(threadRef, "older follow-up");
        peer.flushComposerDraftPersistence();
        at(6);
        actions(sender).setPrompt(draftId, "newer edit");
      },
      prompt: "newer edit",
    },
    {
      label: "saved follow-up over an edit from the same tick",
      run: (sender, peer, at) => {
        at(1);
        actions(peer).clearComposerContent(draftId);
        promote(peer);
        at(2);
        actions(sender).setPrompt(draftId, "tied edit");
        actions(peer).setPrompt(threadRef, "tied follow-up");
        peer.flushComposerDraftPersistence();
      },
      prompt: "tied follow-up",
    },
    {
      label: "replacement image and mode from the promotion's own tick",
      image: true,
      run: (sender, peer) => {
        swapImage(sender);
        actions(sender).setRuntimeMode(draftId, "full-access");
        promote(peer);
      },
      prompt: "first message",
      images: ["image-new"],
      runtimeMode: "full-access",
      savedAt: 0,
    },
    {
      label: "replacement image and mode from before a later promotion",
      image: true,
      run: (sender, peer, at) => {
        at(2);
        swapImage(sender);
        actions(sender).setRuntimeMode(draftId, "full-access");
        at(12);
        promote(peer);
      },
      prompt: "first message",
      images: ["image-new"],
      runtimeMode: "full-access",
    },
    {
      label: "mode from the promotion's own tick",
      run: (sender, peer) => {
        actions(sender).setRuntimeMode(draftId, "full-access");
        promote(peer);
      },
      prompt: "first message",
      runtimeMode: "full-access",
      savedAt: 0,
    },
    {
      label: "edit from before a promotion that carried a newer mode",
      run: (sender, peer, at) => {
        at(2);
        actions(sender).setPrompt(draftId, "edited first message");
        at(4);
        actions(peer).setInteractionMode(draftId, "plan");
        at(12);
        promote(peer);
      },
      prompt: "edited first message",
      interactionMode: "plan",
    },
    {
      label: "newer follow-up and mode over an older mode",
      run: (sender, peer, at) => {
        promote(peer);
        at(2);
        actions(sender).setInteractionMode(draftId, "plan");
        actions(sender).setRuntimeMode(draftId, "full-access");
        at(6);
        actions(peer).setPrompt(threadRef, "newer follow-up");
        actions(peer).setInteractionMode(threadRef, "default");
        peer.flushComposerDraftPersistence();
      },
      prompt: "newer follow-up",
      runtimeMode: "full-access",
      interactionMode: "default",
    },
  ];

  it.each(
    cases.flatMap((row) => [
      { ...row, via: "save" as const },
      { ...row, via: "storage event" as const },
    ]),
  )("keeps the $label ($via)", async (row) => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", localStorage);
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }));
    const start = 1_798_000_000_000;
    vi.useFakeTimers({ now: start });
    vi.resetModules();
    try {
      const sender = await import("./composerDraftStore");
      actions(sender).setProjectDraftThreadId(projectRef, draftId, {
        threadId: threadRef.threadId,
      });
      actions(sender).setPrompt(draftId, "first message");
      if (row.image) {
        actions(sender).addImages(draftId, [
          makeImage({ id: "image-old", previewUrl: "blob:old" }),
        ]);
      }
      sender.flushComposerDraftPersistence();
      vi.resetModules();
      const peer = await import("./composerDraftStore");
      actions(sender).setPrompt(unrelatedRef, "unrelated draft");

      const at = (tick: number) => {
        vi.setSystemTime(start + tick);
      };
      row.run(sender, peer, at);
      at(row.savedAt ?? 20);
      const sync = () =>
        window.dispatchEvent(
          Object.assign(new Event("storage"), { key: sender.COMPOSER_DRAFT_STORAGE_KEY }),
        );
      if (row.via === "storage event") sync();
      sender.flushComposerDraftPersistence();
      sync();
      peer.flushComposerDraftPersistence();
      sync();
      vi.resetModules();
      const reopened = await import("./composerDraftStore");

      expect(
        actions(sender)
          .getComposerDraft(threadRef)
          ?.images.map(({ id }) => id),
      ).toEqual(row.images ?? []);
      for (const tab of [sender, peer, reopened]) {
        expect(actions(tab).getDraftSession(draftId)).toBeNull();
        expect(actions(tab).getComposerDraft(draftId)).toBeNull();
        expect(actions(tab).getComposerDraft(threadRef)).toMatchObject({
          prompt: row.prompt,
          runtimeMode: row.runtimeMode ?? null,
          interactionMode: row.interactionMode ?? null,
        });
        expect(actions(tab).getComposerDraft(unrelatedRef)?.prompt).toBe("unrelated draft");
      }
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

describe("composerDraftStore modelSelection", () => {
  const threadId = ThreadId.make("thread-model-options");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("retains a pick matching cached state until the live shell confirms it", () => {
    const h = modelReconciliationHarness(TEST_ENVIRONMENT_ID, threadId, "cached");
    const pick = h.model();
    useComposerDraftStore.getState().setModelSelection(threadRef, pick, { explicit: true });
    h.flush();
    const before = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(before?.modelSelectionByProvider[pick.instanceId]).toEqual(pick);

    for (const status of ["empty", "synchronizing", "cached"] as const) {
      h.setStatus(status);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    }
    h.update({ modelSelection: { ...pick, model: "remote-model" } }, "live");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    h.update({ modelSelection: pick }, "synchronizing");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    h.setStatus("live");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });

  it.each(["consecutive model", "consecutive options", "returning model"] as const)(
    "releases only the latest accepted pick after %s picks",
    (kind) => {
      const store = useComposerDraftStore.getState();
      store.setPrompt(threadRef, "keep this follow-up");
      const select = () => {
        if (kind === "consecutive options") {
          store.setProviderModelOptions(
            threadRef,
            CODEX_DRIVER,
            toSelections({ reasoningEffort: "high" }),
            { instanceId: CODEX_INSTANCE, model: "gpt-5.5" },
          );
        } else {
          store.setModelSelection(threadRef, modelSelection(CODEX_DRIVER, "gpt-5.5"), {
            explicit: true,
          });
        }
      };
      select();
      const first = draftFor(threadId, TEST_ENVIRONMENT_ID)!.modelSelectionByProvider[
        CODEX_INSTANCE
      ]!;
      if (kind === "returning model") {
        store.setModelSelection(threadRef, modelSelection(CODEX_DRIVER, "gpt-5.4"), {
          explicit: true,
        });
      }
      select();
      const latest = draftFor(threadId, TEST_ENVIRONMENT_ID)!;

      store.releaseModelSelection(threadRef, first);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBe(latest);
      store.releaseModelSelection(threadRef, latest.modelSelectionByProvider[CODEX_INSTANCE]!);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionExplicit).toBeUndefined();
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionByProvider).toEqual({});
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("keep this follow-up");
    },
  );

  it("releases an inactive thread pick only after its queued model becomes durable", () => {
    const store = useComposerDraftStore.getState();
    const pick = modelSelection(CODEX_DRIVER, "gpt-5.5", { fastMode: false });
    store.setPrompt(threadRef, "keep this unsent follow-up");
    store.addImage(threadRef, makeImage({ id: "image", previewUrl: "blob:keep-image" }));
    store.setTerminalContexts(threadRef, [makeTerminalContext({ id: "terminal" })]);
    store.setRuntimeMode(threadRef, "approval-required");
    store.setInteractionMode(threadRef, "plan");
    store.setModelSelection(threadRef, pick, { explicit: true });
    const before = draftFor(threadId, TEST_ENVIRONMENT_ID)!;
    const remoteRef = scopeThreadRef(OTHER_TEST_ENVIRONMENT_ID, threadId);
    store.setModelSelection(remoteRef, pick, { explicit: true });
    const remoteBefore = draftFor(threadId, OTHER_TEST_ENVIRONMENT_ID);
    const h = modelReconciliationHarness(TEST_ENVIRONMENT_ID, threadId);

    h.update({ status: "queued" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    h.update({ status: "running", modelSelection: modelSelection(CODEX_DRIVER, "gpt-5.5") });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual({
      ...before,
      activeProvider: null,
      modelSelectionByProvider: {},
      modelSelectionExplicit: undefined,
    });
    expect(draftFor(threadId, OTHER_TEST_ENVIRONMENT_ID)).toEqual(remoteBefore);

    const remoteModel = DEFAULT_MODEL_BY_PROVIDER[CLAUDE_AGENT_DRIVER]!;
    h.update({ modelSelection: modelSelection(CLAUDE_AGENT_DRIVER, remoteModel) });
    const effective = deriveEffectiveComposerModelState({
      threadStarted: false,
      draft: draftFor(threadId, TEST_ENVIRONMENT_ID),
      providers: [
        {
          instanceId: CLAUDE_AGENT_INSTANCE,
          driver: CLAUDE_AGENT_DRIVER,
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-01-01T00:00:00.000Z",
          models: [{ slug: remoteModel, name: remoteModel, isCustom: false, capabilities: {} }],
          slashCommands: [],
          skills: [],
        },
      ],
      selectedProvider: CLAUDE_AGENT_DRIVER,
      selectedInstanceId: CLAUDE_AGENT_INSTANCE,
      threadModelSelection: h.model(),
      projectModelSelection: null,
      settings: DEFAULT_UNIFIED_SETTINGS,
    });
    expect(effective.selectedModel).toBe(remoteModel);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionByProvider).toEqual({});
  });

  it("replaces only the targeted provider options on the current model selection", () => {
    const store = useComposerDraftStore.getState();

    store.setModelSelection(
      threadRef,
      modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6", {
        effort: "max",
        fastMode: true,
      }),
    );
    store.setStickyModelSelection(
      modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6", {
        effort: "max",
        fastMode: true,
      }),
    );

    store.setProviderModelOptions(
      threadRef,
      CLAUDE_AGENT_DRIVER,
      toSelections({ thinking: false }),
      {
        persistSticky: true,
      },
    );

    expect(
      draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionByProvider[CLAUDE_AGENT_INSTANCE],
    ).toEqual(
      modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6", {
        thinking: false,
      }),
    );
    expect(
      useComposerDraftStore.getState().stickyModelSelectionByProvider[CLAUDE_AGENT_INSTANCE],
    ).toEqual(
      modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6", {
        thinking: false,
      }),
    );
  });

  describe("seeded draft model on a started thread", () => {
    const providers: ReadonlyArray<ServerProvider> = [
      {
        instanceId: CODEX_INSTANCE,
        driver: CODEX_DRIVER,
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: ["gpt-5.4", "gpt-5.3-codex"].map((slug) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: {},
        })),
        slashCommands: [],
        skills: [],
      },
    ];
    const threadSelection = modelSelection(CODEX_DRIVER, "gpt-5.3-codex", {
      reasoningEffort: "low",
    });
    const effective = (threadStarted: boolean, baseSelection = threadSelection) => {
      const state = deriveEffectiveComposerModelState({
        draft: useComposerDraftStore.getState().getComposerDraft(threadRef),
        threadStarted,
        providers,
        selectedProvider: CODEX_DRIVER,
        selectedInstanceId: CODEX_INSTANCE,
        threadModelSelection: baseSelection,
        projectModelSelection: null,
        settings: DEFAULT_UNIFIED_SETTINGS,
      });
      return {
        model: state.selectedModel,
        options: state.modelOptions?.[CODEX_INSTANCE] ?? [],
      };
    };

    it("applies the seed only until the thread starts, then only an explicit pick wins", () => {
      const store = useComposerDraftStore.getState();
      store.setModelSelection(
        threadRef,
        modelSelection(CODEX_DRIVER, "gpt-5.4", { reasoningEffort: "high" }),
      );

      expect(effective(false)).toEqual({
        model: "gpt-5.4",
        options: toSelections({ reasoningEffort: "high" }),
      });
      expect(effective(true)).toEqual({
        model: "gpt-5.3-codex",
        options: toSelections({ reasoningEffort: "low" }),
      });

      store.setModelSelection(
        threadRef,
        modelSelection(CODEX_DRIVER, "gpt-5.4", { reasoningEffort: "high" }),
        { explicit: true },
      );
      expect(effective(true)).toEqual({
        model: "gpt-5.4",
        options: toSelections({ reasoningEffort: "high" }),
      });
    });

    it("keeps the thread's model when traits change over a seed", () => {
      const store = useComposerDraftStore.getState();
      store.setModelSelection(threadRef, modelSelection(CODEX_DRIVER, "gpt-5.4"));
      store.setProviderModelOptions(
        threadRef,
        CODEX_DRIVER,
        toSelections({ reasoningEffort: "high" }),
        { instanceId: CODEX_INSTANCE, model: "gpt-5.3-codex" },
      );

      expect(effective(true)).toEqual({
        model: "gpt-5.3-codex",
        options: toSelections({ reasoningEffort: "high" }),
      });
    });
  });
});

describe("composerDraftStore per-model sticky options", () => {
  const threadId = ThreadId.make("thread-per-model-options");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("remembers sticky options per model and restores them on model switch", () => {
    const store = useComposerDraftStore.getState();

    store.setProviderModelOptions(
      threadRef,
      CODEX_DRIVER,
      toSelections({ reasoningEffort: "xhigh" }),
      { instanceId: CODEX_INSTANCE, model: "gpt-5.3-codex", persistSticky: true },
    );
    store.setProviderModelOptions(
      threadRef,
      CODEX_DRIVER,
      toSelections({ reasoningEffort: "high" }),
      { instanceId: CODEX_INSTANCE, model: "gpt-5.4", persistSticky: true },
    );

    expect(useComposerDraftStore.getState().stickyOptionsByModelByProvider[CODEX_INSTANCE]).toEqual(
      {
        "gpt-5.3-codex": toSelections({ reasoningEffort: "xhigh" }),
        "gpt-5.4": toSelections({ reasoningEffort: "high" }),
      },
    );
  });
});

describe("composerDraftStore sticky composer settings", () => {
  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("applies sticky activeProvider to new drafts", () => {
    const store = useComposerDraftStore.getState();
    const threadId = ThreadId.make("thread-sticky-active-provider");
    const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

    store.setStickyModelSelection(modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6"));
    store.applyStickyState(threadRef);

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toMatchObject({
      modelSelectionByProvider: {
        claudeAgent: modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6"),
      },
      activeProvider: "claudeAgent",
    });
  });
});

describe("composerDraftStore model seed migration", () => {
  const staleDraftId = DraftId.make("draft-legacy-stale-model");
  const explicitDraftId = DraftId.make("draft-legacy-explicit-model");
  const typedDraftId = DraftId.make("draft-legacy-typed-model");
  const staleThreadId = ThreadId.make("thread-legacy-stale-model");
  const explicitThreadId = ThreadId.make("thread-legacy-explicit-model");
  const typedThreadId = ThreadId.make("thread-legacy-typed-model");
  const serverThreadId = ThreadId.make("thread-server-model");
  const serverThreadKey = scopedThreadKey(scopeThreadRef(TEST_ENVIRONMENT_ID, serverThreadId));
  const projectId = ProjectId.make("project-model-migration");
  const logicalProjectKey = `${TEST_ENVIRONMENT_ID}:/tmp/project-model-migration`;

  const draftThread = (threadId: ThreadId) => ({
    threadId,
    environmentId: TEST_ENVIRONMENT_ID,
    projectId,
    logicalProjectKey,
    createdAt: "2026-08-01T00:00:00.000Z",
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    envMode: "local",
    startFromOrigin: false,
    promotedTo: null,
  });

  beforeEach(async () => {
    resetComposerDraftStore();
    await useComposerDraftStore.persist.clearStorage();
  });

  afterEach(async () => {
    await useComposerDraftStore.persist.clearStorage();
  });

  it("strips seeded models only from empty draft sessions when upgrading storage", async () => {
    vi.useFakeTimers();
    try {
      const staleSelection = modelSelection(CODEX_DRIVER, "gpt-5.4");
      const stickySelection = modelSelection(CODEX_DRIVER, "gpt-5.6-terra", {
        reasoningEffort: "xhigh",
      });
      const storage = useComposerDraftStore.persist.getOptions().storage;
      expect(storage).toBeDefined();
      storage?.setItem(COMPOSER_DRAFT_STORAGE_KEY, {
        version: 8,
        state: {
          draftsByThreadKey: {
            [staleDraftId]: {
              prompt: "",
              attachments: [],
              modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
              activeProvider: CODEX_INSTANCE,
              runtimeMode: "approval-required",
            },
            [typedDraftId]: {
              prompt: "keep this prompt",
              attachments: [],
              modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
              activeProvider: CODEX_INSTANCE,
            },
            [explicitDraftId]: {
              prompt: "",
              attachments: [],
              modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
              activeProvider: CODEX_INSTANCE,
              modelSelectionExplicit: true,
            },
            [serverThreadKey]: {
              prompt: "",
              attachments: [],
              modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
              activeProvider: CODEX_INSTANCE,
            },
          },
          draftThreadsByThreadKey: {
            [staleDraftId]: draftThread(staleThreadId),
            [explicitDraftId]: draftThread(explicitThreadId),
            [typedDraftId]: draftThread(typedThreadId),
          },
          logicalProjectDraftThreadKeyByLogicalProjectKey: {
            [logicalProjectKey]: staleDraftId,
          },
          stickyModelSelectionByProvider: { [CODEX_INSTANCE]: stickySelection },
          stickyActiveProvider: CODEX_INSTANCE,
        },
      } as never);
      await vi.advanceTimersByTimeAsync(300);

      await useComposerDraftStore.persist.rehydrate();

      expect(draftByKey(staleDraftId)).toMatchObject({
        modelSelectionByProvider: {},
        activeProvider: null,
        runtimeMode: "approval-required",
      });
      expect(draftByKey(typedDraftId)).toMatchObject({
        prompt: "keep this prompt",
        modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
        activeProvider: CODEX_INSTANCE,
      });
      expect(draftByKey(explicitDraftId)).toMatchObject({
        modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
        activeProvider: CODEX_INSTANCE,
        modelSelectionExplicit: true,
      });
      expect(draftByKey(serverThreadKey)).toMatchObject({
        modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
        activeProvider: CODEX_INSTANCE,
      });
      expect(useComposerDraftStore.getState().draftThreadsByThreadKey[staleDraftId]).toMatchObject({
        environmentId: TEST_ENVIRONMENT_ID,
        projectId,
        logicalProjectKey,
      });
      expect(useComposerDraftStore.getState()).toMatchObject({
        stickyModelSelectionByProvider: { [CODEX_INSTANCE]: stickySelection },
        stickyActiveProvider: CODEX_INSTANCE,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

function createMockStorage() {
  const store = new Map<string, string>();
  return {
    getItem: vi.fn((name: string) => store.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => {
      store.set(name, value);
    }),
    removeItem: vi.fn((name: string) => {
      store.delete(name);
    }),
  };
}

describe("createDeferredStorage", () => {
  const serialize = vi.fn((value: string) => `s:${value}`);

  beforeEach(() => {
    vi.useFakeTimers();
    serialize.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("flush serializes and writes the pending value immediately", () => {
    const base = createMockStorage();
    const storage = createDeferredStorage(base, serialize);

    storage.setItem("key", "v1");
    expect(base.setItem).not.toHaveBeenCalled();

    storage.flush();
    expect(base.setItem).toHaveBeenCalledWith("key", "s:v1");

    vi.advanceTimersByTime(300);
    expect(serialize).toHaveBeenCalledTimes(1);
    expect(base.setItem).toHaveBeenCalledTimes(1);
  });
});

describe("composerDraftStore inline context references", () => {
  const threadId = ThreadId.make("thread-inline-context");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const reviewComment = {
    id: "rc-1",
    sectionId: "file:a/b.ts",
    sectionTitle: "File comment",
    filePath: "a/b.ts",
    startIndex: 3,
    endIndex: 3,
    rangeLabel: "L4",
    text: "Why?",
    diff: "const x = 1;",
  };
  const reviewLink = "[b.ts L4](t3-context://v1/review-comment/review-comment_rc-1)";

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("appends a link when a review comment is added and strips it on removal", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "look");
    store.addReviewComment(threadRef, reviewComment);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`look ${reviewLink} `);
    store.addReviewComment(threadRef, { ...reviewComment, text: "edited" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`look ${reviewLink} `);
    store.removeReviewComment(threadRef, "rc-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("look");

    store.setPrompt(threadRef, "```ts\nconst x = 1;\n```");
    store.addReviewComment(threadRef, reviewComment);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(
      `\`\`\`ts\nconst x = 1;\n\`\`\`\n${reviewLink} `,
    );
    store.removeReviewComment(threadRef, "rc-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("```ts\nconst x = 1;\n```");
  });
});

describe("composerDraftStore attachment references", () => {
  const threadId = ThreadId.make("thread-attachment-refs");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const fileLink = "[notes.txt](t3-context://v1/file/file_file-1)";
  const imageLink = "[shot.png](t3-context://v1/image/image_img-1)";

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("strips references when an image or file is removed", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, `see ${imageLink} and ${fileLink} ok`);
    store.addImages(threadRef, [
      makeImage({ id: "img-1", previewUrl: "blob:img-1", name: "shot.png" }),
    ]);
    store.addFiles(threadRef, [
      {
        type: "file",
        id: "file-1",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
        file: null,
        uploadedAttachmentId: "pending-1",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
      },
    ]);
    store.removeImage(threadRef, "img-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`see and ${fileLink} ok`);
    store.removeFile(threadRef, "file-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("see and ok");
  });
});

describe("composerDraftStore checkout pull request", () => {
  const projectId = ProjectId.make("project-checkout");
  const projectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, projectId);
  const threadId = ThreadId.make("thread-checkout");
  const draftId = DraftId.make("draft-checkout");
  const url = "https://github.com/acme/widgets/pull/42";
  const checkout = { url, branch: "feature/pr-42" };

  beforeEach(() => {
    resetComposerDraftStore();
  });

  const store = () => useComposerDraftStore.getState();
  const toLink = () => checkoutPullRequestUrlToLink(store().getDraftSession(draftId));

  function draftOnMain() {
    store().setProjectDraftThreadId(projectRef, draftId, { threadId, branch: "main" });
  }

  // GitActionsControl's live branch sync writes the git status branch onto the draft. The status
  // refresh after a checkout is forked server-side, so the prepare response lands first and the
  // sync replays the stale pre-checkout branch before the fresh status corrects it.
  function liveBranchSync(branch: string) {
    store().setDraftThreadContext(draftId, {
      branch,
      worktreePath: null,
      environmentSelection: "manual",
    });
  }

  it("still links after a local checkout the live branch sync briefly reverts", () => {
    draftOnMain();
    store().setDraftThreadContext(draftId, {
      branch: checkout.branch,
      worktreePath: null,
      envMode: "local",
      checkoutPullRequest: checkout,
    });
    liveBranchSync("main");
    liveBranchSync(checkout.branch);

    expect(toLink()).toBe(url);
  });

  it("does not link once the draft has moved to another branch", () => {
    draftOnMain();
    store().setDraftThreadContext(draftId, {
      branch: checkout.branch,
      checkoutPullRequest: checkout,
    });
    liveBranchSync("main");

    expect(toLink()).toBeNull();
  });
});

describe("composerDraftStore 5.2e persistence reliability", () => {
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("reliability-thread"));
  const otherThreadRef = scopeThreadRef(
    TEST_ENVIRONMENT_ID,
    ThreadId.make("reliability-other-thread"),
  );
  const remoteThreadRef = scopeThreadRef(
    OTHER_TEST_ENVIRONMENT_ID,
    ThreadId.make("reliability-remote-thread"),
  );

  function createQuotaStorage(options?: {
    maxBytes?: number;
    denyWrites?: boolean;
    initial?: Record<string, string>;
  }) {
    const store = new Map<string, string>(Object.entries(options?.initial ?? {}));
    const state = {
      maxBytes: options?.maxBytes ?? Number.POSITIVE_INFINITY,
      denyWrites: options?.denyWrites ?? false,
      writes: 0,
    };
    const storage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key) => store.get(key) ?? null,
      key: (index) => [...store.keys()][index] ?? null,
      removeItem: (key) => {
        store.delete(key);
      },
      setItem: (key, value) => {
        if (state.denyWrites) {
          throw new DOMException("Storage access denied", "SecurityError");
        }
        if (value.length > state.maxBytes) {
          throw new DOMException("Storage quota exceeded", "QuotaExceededError");
        }
        state.writes += 1;
        store.set(key, value);
      },
    };
    return { storage, store, state };
  }

  function createVisibilityDocument(initialState: DocumentVisibilityState = "visible") {
    const target = new EventTarget();
    let visibilityState: DocumentVisibilityState = initialState;
    Object.defineProperty(target, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
    return Object.assign(target, {
      setVisibilityState(next: DocumentVisibilityState) {
        visibilityState = next;
      },
    }) as EventTarget & {
      readonly visibilityState: DocumentVisibilityState;
      setVisibilityState: (next: DocumentVisibilityState) => void;
    };
  }

  it("flushes debounced drafts on visibilitychange hidden, pagehide, and clean beforeunload without warning", async () => {
    const { storage, store } = createQuotaStorage();
    const win = new EventTarget();
    const doc = createVisibilityDocument("visible");
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");

      mod.useComposerDraftStore.getState().setPrompt(threadRef, "draft before hide");
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toBeUndefined();

      doc.setVisibilityState("hidden");
      doc.dispatchEvent(new Event("visibilitychange"));
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toContain("draft before hide");
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });

      mod.useComposerDraftStore.getState().setPrompt(threadRef, "draft before pagehide");
      win.dispatchEvent(new Event("pagehide"));
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toContain("draft before pagehide");
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });

      mod.useComposerDraftStore.getState().setPrompt(threadRef, "draft before quit");
      const unloadEvent = new Event("beforeunload", { cancelable: true });
      win.dispatchEvent(unloadEvent);
      expect(unloadEvent.defaultPrevented).toBe(false);
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toContain("draft before quit");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("reports failed storage truthfully on debounced quota failure, warns on beforeunload, and recovers on flush", async () => {
    const { storage, store, state } = createQuotaStorage({ maxBytes: 10 });
    const win = new EventTarget();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", win);
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");

      mod.useComposerDraftStore.getState().setPrompt(threadRef, "unsaved text");
      await vi.advanceTimersByTimeAsync(300);

      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: true,
        failed: true,
      });

      const unloadEvent = new Event("beforeunload", { cancelable: true });
      win.dispatchEvent(unloadEvent);
      expect(unloadEvent.defaultPrevented).toBe(true);
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toBeUndefined();

      state.maxBytes = Number.POSITIVE_INFINITY;
      expect(mod.flushComposerDraftPersistence()).toEqual({ ok: true });
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toContain("unsaved text");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("preserves already-persisted images and saves text when an oversized image hits quota", async () => {
    const { storage, store, state } = createQuotaStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");
      const smallPersisted = {
        id: "img-small",
        name: "small.png",
        mimeType: "image/png",
        sizeBytes: 4,
        dataUrl: "data:image/png;base64,AQIDBA==",
      };
      const bigPersisted = {
        id: "img-big",
        name: "big.png",
        mimeType: "image/png",
        sizeBytes: 4000,
        dataUrl: `data:image/png;base64,${"A".repeat(4000)}`,
      };
      const [smallImg, bigImg] = mod.hydrateImagesFromPersisted([smallPersisted, bigPersisted]);
      const draftStore = mod.useComposerDraftStore.getState();

      draftStore.setPrompt(threadRef, "initial prompt");
      draftStore.addImages(threadRef, [smallImg!]);
      await draftStore.syncPersistedAttachments(threadRef, [smallPersisted]);
      expect(mod.useComposerDraftStore.getState().getComposerDraft(threadRef)).toMatchObject({
        persistedAttachments: [smallPersisted],
        nonPersistedImageIds: [],
      });

      // Constrain quota so text + small image fit, but big image overflows.
      state.maxBytes = (store.get(COMPOSER_DRAFT_STORAGE_KEY)?.length ?? 0) + 500;
      draftStore.setPrompt(threadRef, "updated prompt kept under quota");
      draftStore.addImages(threadRef, [bigImg!]);
      await draftStore.syncPersistedAttachments(threadRef, [smallPersisted, bigPersisted]);

      const after = mod.useComposerDraftStore.getState().getComposerDraft(threadRef);
      expect(after?.persistedAttachments.map((a) => a.id)).toEqual(["img-small"]);
      expect(after?.nonPersistedImageIds).toEqual(["img-big"]);
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toContain("updated prompt kept under quota");
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toContain("img-small");
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain("img-big");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("blocks incompatible future storage versions without overwriting them", async () => {
    const futurePayload = JSON.stringify({
      version: 99,
      state: {
        draftsByThreadKey: {
          [scopedThreadKey(threadRef)]: { prompt: "v99 draft", attachments: [] },
        },
        draftThreadsByThreadKey: {},
        logicalProjectDraftThreadKeyByLogicalProjectKey: {},
      },
    });
    const { storage, store } = createQuotaStorage({
      initial: { [COMPOSER_DRAFT_STORAGE_KEY]: futurePayload },
    });
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: true,
      });

      mod.useComposerDraftStore.getState().setPrompt(otherThreadRef, "should not overwrite v99");
      await vi.advanceTimersByTimeAsync(300);

      expect(mod.flushComposerDraftPersistence()).toEqual({ ok: false, reason: "failed" });
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toBe(futurePayload);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("handles corrupt raw JSON without crashing or wiping unrelated storage keys", async () => {
    const { storage, store } = createQuotaStorage({
      initial: {
        [COMPOSER_DRAFT_STORAGE_KEY]: "{not-valid-json",
        "unrelated:key": "keep-me",
      },
    });
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: true,
      });
      expect(store.get("unrelated:key")).toBe("keep-me");
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toBe("{not-valid-json");

      // Explicit clearStorage recovers only the composer draft key.
      await mod.useComposerDraftStore.persist.clearStorage();
      expect(store.get("unrelated:key")).toBe("keep-me");
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });

      mod.useComposerDraftStore.getState().setPrompt(threadRef, "recovered draft");
      expect(mod.flushComposerDraftPersistence()).toEqual({ ok: true });
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toContain("recovered draft");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("keeps the original edit time for both drafts when a subscriber edits another draft", async () => {
    const { storage, store } = createQuotaStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");
      const drafts = mod.useComposerDraftStore;
      const unsubscribe = drafts.subscribe((state) => {
        unsubscribe();
        state.setPrompt(otherThreadRef, "nested");
      });
      const editTime = 10_000;
      vi.setSystemTime(editTime);
      drafts.getState().setPrompt(threadRef, "outer");
      await vi.advanceTimersByTimeAsync(300);
      const saved = JSON.parse(store.get(COMPOSER_DRAFT_STORAGE_KEY) as string);
      expect(saved.meta.drafts).toEqual({
        [scopedThreadKey(threadRef)]: { rev: 1, ts: editTime },
        [scopedThreadKey(otherThreadRef)]: { rev: 1, ts: editTime },
      });
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("prevents a stale window's delayed write from resurrecting a discarded draft or overwriting a newer edit", async () => {
    const { storage, store } = createQuotaStorage();
    const sharedWindow = new EventTarget();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", sharedWindow);
    vi.useFakeTimers();
    vi.resetModules();
    try {
      // Seed initial persisted draft across both tabs.
      const seedTab = await import("./composerDraftStore");
      seedTab.useComposerDraftStore.getState().setPrompt(threadRef, "initial shared");
      seedTab.useComposerDraftStore.getState().setPrompt(otherThreadRef, "initial other");
      expect(seedTab.flushComposerDraftPersistence()).toEqual({ ok: true });

      vi.resetModules();
      const staleTab = await import("./composerDraftStore");
      vi.resetModules();
      const freshTab = await import("./composerDraftStore");

      // Stale tab starts editing both threads (debounced 300ms, not flushed yet).
      staleTab.useComposerDraftStore.getState().setPrompt(threadRef, "stale resurrection");
      staleTab.useComposerDraftStore.getState().setPrompt(otherThreadRef, "stale older edit");

      // Later, fresh tab discards threadRef and updates otherThreadRef, then flushes immediately.
      await vi.advanceTimersByTimeAsync(100);
      freshTab.useComposerDraftStore.getState().clearComposerContent(threadRef);
      freshTab.useComposerDraftStore.getState().setPrompt(otherThreadRef, "newer edit wins");
      expect(freshTab.flushComposerDraftPersistence()).toEqual({ ok: true });

      // Stale tab's delayed 300ms write now fires (even without a storage event!).
      await vi.advanceTimersByTimeAsync(250);

      // Verify persisted storage and two fresh reloads keep discard discarded and newer edit intact.
      for (let reload = 0; reload < 2; reload += 1) {
        vi.resetModules();
        const reloaded = await import("./composerDraftStore");
        expect(reloaded.useComposerDraftStore.getState().getComposerDraft(threadRef)).toBeNull();
        expect(
          reloaded.useComposerDraftStore.getState().getComposerDraft(otherThreadRef)?.prompt,
        ).toBe("newer edit wins");
      }
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain("stale resurrection");
      expect(
        staleTab.useComposerDraftStore.getState().getComposerDraft(otherThreadRef),
      ).toMatchObject({
        prompt: "newer edit wins",
        recoveredPrompts: ["stale older edit"],
      });
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("prevents a delayed write from resurrecting drafts for a revoked environment", async () => {
    const { storage } = createQuotaStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const staleTab = await import("./composerDraftStore");
      vi.resetModules();
      const revokingTab = await import("./composerDraftStore");

      staleTab.useComposerDraftStore.getState().setPrompt(remoteThreadRef, "remote draft");
      staleTab.useComposerDraftStore.getState().setPrompt(threadRef, "local draft survives");

      await vi.advanceTimersByTimeAsync(100);
      revokingTab.clearComposerDraftsEnvironment(OTHER_TEST_ENVIRONMENT_ID);

      // Stale tab's delayed write fires after environment revocation.
      await vi.advanceTimersByTimeAsync(250);

      vi.resetModules();
      const reloaded = await import("./composerDraftStore");
      expect(
        reloaded.useComposerDraftStore.getState().getComposerDraft(remoteThreadRef),
      ).toBeNull();
      expect(reloaded.useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
        "local draft survives",
      );
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("clears wrong-host upload references on context retarget, stale upload completion, and hydration", () => {
    resetComposerDraftStore();
    const store = useComposerDraftStore.getState();
    const draftId = DraftId.make("draft-host-switch");
    const localProject = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("proj-local"));
    const remoteProject = scopeProjectRef(OTHER_TEST_ENVIRONMENT_ID, ProjectId.make("proj-remote"));

    store.setProjectDraftThreadId(localProject, draftId, { threadId: ThreadId.make("t-switch") });
    store.addFiles(draftId, [
      {
        ...makeFile("f-local"),
        file: null,
        uploadedAttachmentId: "att-local",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
      },
    ]);

    // Retargeting the draft session via setDraftThreadContext must clear stale host upload ids.
    store.setDraftThreadContext(draftId, { projectRef: remoteProject });
    const afterRetarget = useComposerDraftStore.getState().getComposerDraft(draftId)?.files[0];
    expect(afterRetarget && composerFileNeedsReattach(afterRetarget)).toBe(true);
    expect(afterRetarget?.uploadedAttachmentId).toBeUndefined();
    expect(afterRetarget?.uploadEnvironmentId).toBeUndefined();

    // A stale upload completion for the old host must be ignored.
    store.setFileUpload(draftId, "f-local", TEST_ENVIRONMENT_ID, "att-stale-local");
    const afterStaleUpload = useComposerDraftStore.getState().getComposerDraft(draftId)?.files[0];
    expect(afterStaleUpload?.uploadedAttachmentId).toBeUndefined();
    expect(afterStaleUpload?.uploadEnvironmentId).toBeUndefined();

    // Hydrating persisted files with a mismatched host strips the wrong-host upload reference.
    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const hydrated = merge(
      {
        draftsByThreadKey: {
          [scopedThreadKey(remoteThreadRef)]: {
            prompt: "check host",
            attachments: [],
            files: [
              {
                id: "f-wrong-host",
                name: "report.pdf",
                mimeType: "application/pdf",
                sizeBytes: 6,
                attachmentId: "att-from-local",
                environmentId: TEST_ENVIRONMENT_ID,
              },
              {
                id: "f-right-host",
                name: "remote.pdf",
                mimeType: "application/pdf",
                sizeBytes: 6,
                attachmentId: "att-from-remote",
                environmentId: OTHER_TEST_ENVIRONMENT_ID,
              },
            ],
          },
        },
        draftThreadsByThreadKey: {},
        logicalProjectDraftThreadKeyByLogicalProjectKey: {},
      },
      useComposerDraftStore.getInitialState(),
    );
    const hydratedFiles = hydrated.draftsByThreadKey[scopedThreadKey(remoteThreadRef)]?.files ?? [];
    expect(hydratedFiles[0] && composerFileNeedsReattach(hydratedFiles[0])).toBe(true);
    expect(hydratedFiles[0]?.uploadedAttachmentId).toBeUndefined();
    expect(hydratedFiles[1]?.uploadedAttachmentId).toBe("att-from-remote");
    expect(hydratedFiles[1]?.uploadEnvironmentId).toBe(OTHER_TEST_ENVIRONMENT_ID);
  });

  it("handles inaccessible localStorage getter and read/write SecurityError without crashing", async () => {
    const win = new EventTarget();
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("Access denied", "SecurityError");
      },
    });
    vi.stubGlobal("window", win);
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: false,
        pending: false,
        failed: false,
      });
      expect(mod.flushComposerDraftPersistence()).toEqual({ ok: false, reason: "unavailable" });

      // No warning on unload when user made no edits.
      const cleanUnload = new Event("beforeunload", { cancelable: true });
      win.dispatchEvent(cleanUnload);
      expect(cleanUnload.defaultPrevented).toBe(false);

      // Once user edits a draft without durable storage, unload must warn.
      mod.useComposerDraftStore.getState().setPrompt(threadRef, "cannot persist");
      const dirtyUnload = new Event("beforeunload", { cancelable: true });
      win.dispatchEvent(dirtyUnload);
      expect(dirtyUnload.defaultPrevented).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "localStorage", originalDescriptor);
      }
      vi.resetModules();
    }
  });

  it("warns on beforeunload when an image is not persisted even if text saved", async () => {
    const { storage, store, state } = createQuotaStorage();
    const win = new EventTarget();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", win);
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");
      const bigPersisted = {
        id: "img-too-big",
        name: "huge.png",
        mimeType: "image/png",
        sizeBytes: 3000,
        dataUrl: `data:image/png;base64,${"A".repeat(3000)}`,
      };
      const [bigImg] = mod.hydrateImagesFromPersisted([bigPersisted]);

      state.maxBytes = 1000;
      mod.useComposerDraftStore.getState().setPrompt(threadRef, "text fits");
      mod.useComposerDraftStore.getState().addImages(threadRef, [bigImg!]);
      await mod.useComposerDraftStore
        .getState()
        .syncPersistedAttachments(threadRef, [bigPersisted]);

      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).toContain("text fits");
      expect(
        mod.useComposerDraftStore.getState().getComposerDraft(threadRef)?.nonPersistedImageIds,
      ).toEqual(["img-too-big"]);

      const unloadWithUnpersistedImage = new Event("beforeunload", { cancelable: true });
      win.dispatchEvent(unloadWithUnpersistedImage);
      expect(unloadWithUnpersistedImage.defaultPrevented).toBe(true);

      // Removing the unpersisted image clears the unload warning once flushed.
      mod.useComposerDraftStore.getState().removeImage(threadRef, "img-too-big");
      const unloadAfterRemove = new Event("beforeunload", { cancelable: true });
      win.dispatchEvent(unloadAfterRemove);
      expect(unloadAfterRemove.defaultPrevented).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("handles same-millisecond discard vs edit races and same-window delete-then-recreate", async () => {
    const { storage } = createQuotaStorage();
    const sharedWindow = new EventTarget();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", sharedWindow);
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const seedTab = await import("./composerDraftStore");
      seedTab.useComposerDraftStore.getState().setPrompt(threadRef, "initial");
      expect(seedTab.flushComposerDraftPersistence()).toEqual({ ok: true });

      vi.resetModules();
      const tabA = await import("./composerDraftStore");
      vi.resetModules();
      const tabB = await import("./composerDraftStore");

      // Both mutate at the exact same frozen timestamp: tabA edits (delayed), tabB discards (flushed).
      tabA.useComposerDraftStore.getState().setPrompt(threadRef, "same-ms stale edit");
      tabB.useComposerDraftStore.getState().clearComposerContent(threadRef);
      expect(tabB.flushComposerDraftPersistence()).toEqual({ ok: true });

      await vi.advanceTimersByTimeAsync(300);

      vi.resetModules();
      const reloadedAfterDiscard = await import("./composerDraftStore");
      expect(
        reloadedAfterDiscard.useComposerDraftStore.getState().getComposerDraft(threadRef),
      ).toBeNull();

      // Same window delete -> flush -> recreate -> flush at the exact same timestamp succeeds.
      reloadedAfterDiscard.useComposerDraftStore.getState().setPrompt(threadRef, "recreated");
      expect(reloadedAfterDiscard.flushComposerDraftPersistence()).toEqual({ ok: true });
      reloadedAfterDiscard.useComposerDraftStore.getState().clearComposerContent(threadRef);
      expect(reloadedAfterDiscard.flushComposerDraftPersistence()).toEqual({ ok: true });
      reloadedAfterDiscard.useComposerDraftStore
        .getState()
        .setPrompt(threadRef, "fresh after clear");
      expect(reloadedAfterDiscard.flushComposerDraftPersistence()).toEqual({ ok: true });

      vi.resetModules();
      const reloadedAfterRecreate = await import("./composerDraftStore");
      expect(
        reloadedAfterRecreate.useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt,
      ).toBe("fresh after clear");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("prevents stale edits from resurrecting a deleted DraftId session across all draft maps", async () => {
    const { storage, store } = createQuotaStorage();
    const sharedWindow = new EventTarget();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", sharedWindow);
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const projectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("proj-session-race"));
      const draftId = DraftId.make("draft-session-race");
      const draftThreadId = ThreadId.make("thread-session-race");

      const seedTab = await import("./composerDraftStore");
      seedTab.useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(projectRef, draftId, { threadId: draftThreadId });
      expect(seedTab.flushComposerDraftPersistence()).toEqual({ ok: true });

      vi.resetModules();
      const staleTab = await import("./composerDraftStore");
      vi.resetModules();
      const deletingTab = await import("./composerDraftStore");

      // Stale tab types into the previously empty draft session (debounced 300ms).
      staleTab.useComposerDraftStore.getState().setPrompt(draftId, "orphan prompt");
      staleTab.useComposerDraftStore
        .getState()
        .setDraftThreadContext(draftId, { branch: "feat/a" });

      await vi.advanceTimersByTimeAsync(100);
      deletingTab.useComposerDraftStore.getState().clearDraftThread(draftId);
      expect(deletingTab.flushComposerDraftPersistence()).toEqual({ ok: true });

      // Stale tab's delayed write fires without ever receiving a storage event.
      await vi.advanceTimersByTimeAsync(250);

      for (let reload = 0; reload < 2; reload += 1) {
        vi.resetModules();
        const reloaded = await import("./composerDraftStore");
        expect(reloaded.useComposerDraftStore.getState().getDraftSession(draftId)).toBeNull();
        expect(reloaded.useComposerDraftStore.getState().getComposerDraft(draftId)).toBeNull();
        expect(
          reloaded.useComposerDraftStore.getState().getDraftSessionByProjectRef(projectRef),
        ).toBeNull();
      }
      expect(store.get(COMPOSER_DRAFT_STORAGE_KEY)).not.toContain("orphan prompt");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("syncs external storage events live without write-back storms or losing untouched local File handles", async () => {
    const { storage, state } = createQuotaStorage();
    const sharedWindow = new EventTarget();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", sharedWindow);
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const tabA = await import("./composerDraftStore");
      vi.resetModules();
      const tabB = await import("./composerDraftStore");

      const localFile = makeFile("local-live-handle");
      tabA.useComposerDraftStore.getState().setPrompt(threadRef, "tab A prompt");
      tabA.useComposerDraftStore.getState().addFiles(threadRef, [localFile]);
      expect(tabA.flushComposerDraftPersistence()).toEqual({ ok: true });

      // Sync tabB from storage so it has threadRef, then tabB updates otherThreadRef.
      sharedWindow.dispatchEvent(
        Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
      );
      tabB.useComposerDraftStore.getState().setPrompt(otherThreadRef, "tab B update");
      expect(tabB.flushComposerDraftPersistence()).toEqual({ ok: true });

      const writesBeforeEvent = state.writes;
      sharedWindow.dispatchEvent(
        Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
      );

      // Tab A sees tab B's draft, keeps its own live File object reference intact, and writes nothing back.
      expect(tabA.useComposerDraftStore.getState().getComposerDraft(otherThreadRef)?.prompt).toBe(
        "tab B update",
      );
      expect(
        tabA.useComposerDraftStore.getState().getComposerDraft(threadRef)?.files[0]?.file,
      ).toBe(localFile.file);
      expect(tabA.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });

      await vi.advanceTimersByTimeAsync(600);
      expect(state.writes).toBe(writesBeforeEvent);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("preserves multiline Unicode text, mixed attachment dispositions, same-name files, and compatible v9 rollback", async () => {
    const { storage, store } = createQuotaStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");
      const unicodePrompt =
        'Line 1: "quoted"\nLine 2: 日本語 & العربية & café\nLine 3: 👩‍💻🚀 `code`\n\tindented';
      const imgA = {
        id: "img-a",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 4,
        dataUrl: "data:image/png;base64,AQEBAQ==",
      };
      const imgB = {
        id: "img-b",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 4,
        dataUrl: "data:image/png;base64,AgICAg==",
      };
      const hydratedImages = mod.hydrateImagesFromPersisted([imgA, imgB]);
      const uploadOne: ComposerFileAttachment = {
        type: "file",
        id: "file-upload-1",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        file: null,
        uploadedAttachmentId: "att-1",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
      };
      const uploadTwoSameName: ComposerFileAttachment = {
        type: "file",
        id: "file-upload-2",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        file: null,
        uploadedAttachmentId: "att-2",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
      };
      const localPendingFile: ComposerFileAttachment = {
        type: "file",
        id: "file-local-pending",
        name: "secret-local.pdf",
        mimeType: "application/pdf",
        sizeBytes: 18,
        file: new File(["DO-NOT-STORE-BYTES"], "secret-local.pdf", { type: "application/pdf" }),
      };

      const draftStore = mod.useComposerDraftStore.getState();
      draftStore.setPrompt(threadRef, unicodePrompt);
      draftStore.setModelSelection(
        threadRef,
        modelSelection(CODEX_DRIVER, "gpt-5.4", { reasoningEffort: "high" }),
        {
          explicit: true,
        },
      );
      draftStore.setRuntimeMode(threadRef, "approval-required");
      draftStore.setInteractionMode(threadRef, "plan");
      draftStore.addImages(threadRef, hydratedImages);
      draftStore.addFiles(threadRef, [uploadOne, uploadTwoSameName, localPendingFile], {
        appendReference: false,
      });
      await draftStore.syncPersistedAttachments(threadRef, [imgA, imgB]);

      const raw = store.get(COMPOSER_DRAFT_STORAGE_KEY)!;
      expect(raw).not.toContain("DO-NOT-STORE-BYTES");
      const parsed = JSON.parse(raw) as { version: number; state: Record<string, unknown> };
      expect(parsed.version).toBe(9);

      // Simulate compatible rollback: strip top-level meta as an older v9 build would write.
      store.set(
        COMPOSER_DRAFT_STORAGE_KEY,
        JSON.stringify({ version: parsed.version, state: parsed.state }),
      );

      for (let reload = 0; reload < 2; reload += 1) {
        vi.resetModules();
        const reloaded = await import("./composerDraftStore");
        const restored = reloaded.useComposerDraftStore.getState().getComposerDraft(threadRef)!;
        expect(restored.prompt.startsWith(unicodePrompt)).toBe(true);
        expect(restored.runtimeMode).toBe("approval-required");
        expect(restored.interactionMode).toBe("plan");
        expect(restored.modelSelectionByProvider[CODEX_INSTANCE]).toEqual(
          modelSelection(CODEX_DRIVER, "gpt-5.4", { reasoningEffort: "high" }),
        );
        expect(restored.images.map((image) => image.id)).toEqual(["img-a", "img-b"]);
        expect(
          restored.files.map((file) => ({
            id: file.id,
            uploadedAttachmentId: file.uploadedAttachmentId,
            uploadEnvironmentId: file.uploadEnvironmentId,
            needsReattach: reloaded.composerFileNeedsReattach(file),
          })),
        ).toEqual([
          {
            id: "file-upload-1",
            uploadedAttachmentId: "att-1",
            uploadEnvironmentId: TEST_ENVIRONMENT_ID,
            needsReattach: false,
          },
          {
            id: "file-upload-2",
            uploadedAttachmentId: "att-2",
            uploadEnvironmentId: TEST_ENVIRONMENT_ID,
            needsReattach: false,
          },
          {
            id: "file-local-pending",
            uploadedAttachmentId: undefined,
            uploadEnvironmentId: undefined,
            needsReattach: true,
          },
        ]);
      }
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("recovers valid neighbor drafts when individual persisted entries or sticky options are corrupt", async () => {
    const partialCorruptPayload = JSON.stringify({
      version: 9,
      state: {
        draftsByThreadKey: {
          [scopedThreadKey(otherThreadRef)]: "corrupt-not-an-object",
          [scopedThreadKey(threadRef)]: {
            prompt: "valid neighbor survives",
            attachments: [
              {
                id: "bad-img",
                name: "broken.png",
                mimeType: "image/png",
                sizeBytes: 4,
                dataUrl: "not-a-data-url,abc",
              },
              {
                id: "good-img",
                name: "good.png",
                mimeType: "image/png",
                sizeBytes: 4,
                dataUrl: "data:image/png;base64,AQIDBA==",
              },
            ],
            files: [
              null,
              { id: "", name: "empty-id.txt", mimeType: "text/plain", sizeBytes: 1 },
              {
                id: "partial-upload",
                name: "half.txt",
                mimeType: "text/plain",
                sizeBytes: 4,
                attachmentId: "orphan-without-env",
              },
            ],
          },
        },
        draftThreadsByThreadKey: { "bad-draft": { projectId: 42 } },
        logicalProjectDraftThreadKeyByLogicalProjectKey: {},
        stickyOptionsByModelByProvider: null,
      },
    });
    const { storage } = createQuotaStorage({
      initial: { [COMPOSER_DRAFT_STORAGE_KEY]: partialCorruptPayload },
    });
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });
      const recovered = mod.useComposerDraftStore.getState().getComposerDraft(threadRef)!;
      expect(recovered.prompt).toContain("valid neighbor survives");
      expect(recovered.images.map((image) => image.id)).toEqual(["good-img"]);
      expect(recovered.persistedAttachments.map((image) => image.id)).toEqual(["good-img"]);
      expect(recovered.files).toHaveLength(1);
      expect(mod.composerFileNeedsReattach(recovered.files[0]!)).toBe(true);
      expect(mod.useComposerDraftStore.getState().getComposerDraft(otherThreadRef)).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("coalesces rapid keystrokes in the 300ms debounce and ignores non-persisted state updates", async () => {
    const { storage, state } = createQuotaStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const mod = await import("./composerDraftStore");
      let text = "";
      for (let i = 0; i < 100; i += 1) {
        text += String.fromCharCode(97 + (i % 26));
        mod.useComposerDraftStore.getState().setPrompt(threadRef, text);
        await vi.advanceTimersByTimeAsync(2);
      }

      expect(state.writes).toBe(0);
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: true,
        failed: false,
      });

      await vi.advanceTimersByTimeAsync(300);
      expect(state.writes).toBe(1);
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });

      // Non-persisted slices and identical prompt updates must not dirty persistence or write again.
      mod.beginBackgroundDraftSubmissionByRef(threadRef);
      mod.useComposerDraftStore.setState({
        rewindingThreadKeys: new Set([scopedThreadKey(threadRef)]),
      });
      mod.useComposerDraftStore.getState().setPrompt(threadRef, text);
      expect(mod.getComposerDraftPersistenceStatus()).toEqual({
        durable: true,
        pending: false,
        failed: false,
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(state.writes).toBe(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("merges per-provider sticky model selections across concurrent tabs", async () => {
    const { storage } = createQuotaStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const tabA = await import("./composerDraftStore");
      vi.resetModules();
      const tabB = await import("./composerDraftStore");

      tabA.useComposerDraftStore
        .getState()
        .setStickyModelSelection(modelSelection(CODEX_DRIVER, "gpt-5.4"));
      tabB.useComposerDraftStore
        .getState()
        .setStickyModelSelection(modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6"));
      expect(tabB.flushComposerDraftPersistence()).toEqual({ ok: true });

      await vi.advanceTimersByTimeAsync(300);

      vi.resetModules();
      const reloaded = await import("./composerDraftStore");
      expect(
        reloaded.useComposerDraftStore.getState().stickyModelSelectionByProvider,
      ).toMatchObject({
        [CODEX_INSTANCE]: modelSelection(CODEX_DRIVER, "gpt-5.4"),
        [CLAUDE_AGENT_INSTANCE]: modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6"),
      });
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
