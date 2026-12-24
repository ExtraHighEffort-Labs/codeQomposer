import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  trimAsciiWhitespace,
  type EnvironmentId,
  RunId,
  type ScopedThreadRef,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { withNewFilesFolded } from "./lib/diffCollapse";
import {
  createPanelPersistController,
  isPlainObject,
  isValidStorageKey,
  mergePersistedRecord,
  type DecodePanelStateResult,
  type PanelPersistenceFailureReason,
  type PanelPersistenceFlushResult,
  type PanelPersistenceStatus,
} from "./panelStorage";

export type { PanelPersistenceFailureReason, PanelPersistenceFlushResult, PanelPersistenceStatus };

export interface ToolCallDiffTarget {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly revision: string;
}

export type DiffPanelSelection =
  | ({ kind: "tool-call" } & ToolCallDiffTarget)
  | { kind: "branch"; baseRef: string | null }
  | { kind: "unstaged" }
  /** Follows the thread's newest turn, falling back to the branch while it has none. */
  | { kind: "latest-turn" }
  | { kind: "commit"; sha: string; baseRef: string | null }
  | {
      kind: "turn";
      turnId: RunId;
      /** From the thread's folder, so a tracked repository's file carries that repository's folder. */
      filePath: string | null;
      revealRequestId: number;
      /** A turn diff section key to narrow to; absent shows every repository. */
      repository?: string;
    };

/** The scope picked last in the panel's menu; threads without their own pick open on it. */
export type DiffPanelDefaultScope = "branch" | "unstaged" | "latest-turn";
const DEFAULT_SELECTIONS: Record<DiffPanelDefaultScope, DiffPanelSelection> = {
  branch: { kind: "branch", baseRef: null },
  unstaged: { kind: "unstaged" },
  "latest-turn": { kind: "latest-turn" },
};
const DIFF_PANEL_STORAGE_KEY = "t3code:diff-panel-state:v1";
const DIFF_PANEL_STORAGE_VERSION = 2;

export interface PersistedDiffPanelState {
  byThreadKey: Record<string, DiffPanelSelection>;
  defaultScope: DiffPanelDefaultScope;
  branchBaseRefByThreadKey: Record<string, string | null>;
  /** A tracked repository the Git scopes read instead of the thread's folder. */
  gitRepositoryPathByThreadKey: Record<string, string>;
}

interface DiffPanelStoreState extends PersistedDiffPanelState {
  selectGitScope: (ref: ScopedThreadRef, scope: "branch" | "unstaged") => void;
  selectDefaultScope: (ref: ScopedThreadRef) => void;
  setDefaultScope: (scope: DiffPanelDefaultScope) => void;
  selectBranchBaseRef: (ref: ScopedThreadRef, baseRef: string | null) => void;
  selectToolCall: (ref: ScopedThreadRef, target: ToolCallDiffTarget) => void;
  selectTurn: (ref: ScopedThreadRef, turnId: RunId, filePath?: string) => void;
  selectTurnRepository: (ref: ScopedThreadRef, turnId: RunId, repository: string | null) => void;
  /** Records the checkout the commit came from; null is the thread's folder. */
  selectCommit: (ref: ScopedThreadRef, sha: string, repositoryPath: string | null) => void;
  selectGitRepository: (ref: ScopedThreadRef, repositoryPath: string | null) => void;
  reconcileTurnSelection: (ref: ScopedThreadRef, availableTurnIds: ReadonlyArray<RunId>) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

function normalizeBaseRef(baseRef: string | null): string | null {
  const normalized = baseRef === null ? null : trimAsciiWhitespace(baseRef);
  return normalized ? normalized : null;
}

function sanitizeOptionalBaseRef(
  value: unknown,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== "string" || /[\r\n\0]/.test(value)) return { ok: false };
  return { ok: true, value: normalizeBaseRef(value) };
}

function isDiffPanelDefaultScope(value: unknown): value is DiffPanelDefaultScope {
  return typeof value === "string" && Object.hasOwn(DEFAULT_SELECTIONS, value);
}

function sanitizePersistedSelection(raw: unknown): DiffPanelSelection | null {
  if (!isPlainObject(raw) || typeof raw.kind !== "string") return null;
  switch (raw.kind) {
    case "branch": {
      const baseRef = sanitizeOptionalBaseRef(raw.baseRef);
      return baseRef.ok ? { kind: "branch", baseRef: baseRef.value } : null;
    }
    case "unstaged":
      return { kind: "unstaged" };
    case "latest-turn":
      return { kind: "latest-turn" };
    case "commit": {
      if (typeof raw.sha !== "string" || raw.sha.trim().length === 0 || /[\r\n\0]/.test(raw.sha)) {
        return null;
      }
      const baseRef = sanitizeOptionalBaseRef(raw.baseRef);
      return baseRef.ok ? { kind: "commit", sha: raw.sha.trim(), baseRef: baseRef.value } : null;
    }
    case "turn": {
      if (
        typeof raw.turnId !== "string" ||
        raw.turnId.trim().length === 0 ||
        /[\r\n\0]/.test(raw.turnId)
      ) {
        return null;
      }
      const filePath =
        raw.filePath === null || raw.filePath === undefined
          ? null
          : typeof raw.filePath === "string" && !/[\r\n\0]/.test(raw.filePath)
            ? raw.filePath
            : undefined;
      if (filePath === undefined) return null;
      const revealRequestId =
        typeof raw.revealRequestId === "number" &&
        Number.isSafeInteger(raw.revealRequestId) &&
        raw.revealRequestId >= 0
          ? raw.revealRequestId
          : 1;
      return {
        kind: "turn",
        turnId: RunId.make(raw.turnId.trim()),
        filePath,
        revealRequestId,
        ...(typeof raw.repository === "string" &&
        raw.repository !== "" &&
        !/[\r\n\0]/.test(raw.repository)
          ? { repository: raw.repository }
          : {}),
      };
    }
    case "tool-call": {
      if (
        typeof raw.threadId !== "string" ||
        raw.threadId.length === 0 ||
        typeof raw.itemId !== "string" ||
        raw.itemId.length === 0 ||
        typeof raw.revision !== "string" ||
        raw.revision.length === 0
      ) {
        return null;
      }
      return {
        kind: "tool-call",
        threadId: ThreadId.make(raw.threadId),
        itemId: TurnItemId.make(raw.itemId),
        revision: raw.revision,
      };
    }
    default:
      return null;
  }
}

function decodePersistedDiffPanelState(
  persistedState: unknown,
): DecodePanelStateResult<PersistedDiffPanelState> {
  if (!isPlainObject(persistedState)) {
    return { ok: false, reason: "corrupt" };
  }
  const hasByThreadKey = "byThreadKey" in persistedState;
  const hasBranchBaseRef = "branchBaseRefByThreadKey" in persistedState;
  const hasRepositoryPath = "gitRepositoryPathByThreadKey" in persistedState;
  if (
    !("defaultScope" in persistedState) &&
    !hasByThreadKey &&
    !hasBranchBaseRef &&
    !hasRepositoryPath &&
    Object.keys(persistedState).length > 0
  ) {
    return { ok: false, reason: "corrupt" };
  }
  if (
    hasByThreadKey &&
    persistedState.byThreadKey !== undefined &&
    !isPlainObject(persistedState.byThreadKey)
  ) {
    return { ok: false, reason: "corrupt" };
  }
  if (
    hasBranchBaseRef &&
    persistedState.branchBaseRefByThreadKey !== undefined &&
    !isPlainObject(persistedState.branchBaseRefByThreadKey)
  ) {
    return { ok: false, reason: "corrupt" };
  }
  if (
    hasRepositoryPath &&
    persistedState.gitRepositoryPathByThreadKey !== undefined &&
    !isPlainObject(persistedState.gitRepositoryPathByThreadKey)
  ) {
    return { ok: false, reason: "corrupt" };
  }

  const byThreadKey: Record<string, DiffPanelSelection> = {};
  if (isPlainObject(persistedState.byThreadKey)) {
    for (const [threadKey, rawSelection] of Object.entries(persistedState.byThreadKey)) {
      if (!isValidStorageKey(threadKey)) continue;
      const sanitized = sanitizePersistedSelection(rawSelection);
      if (sanitized !== null) {
        byThreadKey[threadKey] = sanitized;
      }
    }
  }

  const branchBaseRefByThreadKey: Record<string, string | null> = {};
  if (isPlainObject(persistedState.branchBaseRefByThreadKey)) {
    for (const [threadKey, rawBaseRef] of Object.entries(persistedState.branchBaseRefByThreadKey)) {
      if (!isValidStorageKey(threadKey) || rawBaseRef === undefined) continue;
      const sanitized = sanitizeOptionalBaseRef(rawBaseRef);
      if (sanitized.ok) {
        branchBaseRefByThreadKey[threadKey] = sanitized.value;
      }
    }
  }

  const gitRepositoryPathByThreadKey: Record<string, string> = {};
  if (isPlainObject(persistedState.gitRepositoryPathByThreadKey)) {
    for (const [threadKey, path] of Object.entries(persistedState.gitRepositoryPathByThreadKey)) {
      if (!isValidStorageKey(threadKey)) continue;
      if (typeof path !== "string" || path === "" || /[\r\n\0]/.test(path)) continue;
      gitRepositoryPathByThreadKey[threadKey] = path;
    }
  }

  return {
    ok: true,
    state: {
      byThreadKey,
      defaultScope: isDiffPanelDefaultScope(persistedState.defaultScope)
        ? persistedState.defaultScope
        : "branch",
      branchBaseRefByThreadKey,
      gitRepositoryPathByThreadKey,
    },
  };
}

const emptyPersistedState = (): PersistedDiffPanelState => ({
  byThreadKey: {},
  defaultScope: "branch",
  branchBaseRefByThreadKey: {},
  gitRepositoryPathByThreadKey: {},
});

function partializeDiffPanelState(state: PersistedDiffPanelState): PersistedDiffPanelState {
  const decoded = decodePersistedDiffPanelState({
    byThreadKey: state.byThreadKey,
    defaultScope: state.defaultScope,
    branchBaseRefByThreadKey: state.branchBaseRefByThreadKey,
    gitRepositoryPathByThreadKey: state.gitRepositoryPathByThreadKey,
  });
  return decoded.ok ? decoded.state : emptyPersistedState();
}

function migratePersistedDiffPanelState(persistedState: unknown): PersistedDiffPanelState {
  const decoded = decodePersistedDiffPanelState(persistedState);
  return decoded.ok ? decoded.state : emptyPersistedState();
}

const diffPanelPersistence = createPanelPersistController<PersistedDiffPanelState>({
  name: DIFF_PANEL_STORAGE_KEY,
  version: DIFF_PANEL_STORAGE_VERSION,
  emptyState: emptyPersistedState,
  validateAndMigrate: (rawState) => decodePersistedDiffPanelState(rawState),
  sanitizeForPersist: (state) => partializeDiffPanelState(state),
  mergeStates: (stored, local, baseline) => ({
    byThreadKey: mergePersistedRecord(stored.byThreadKey, local.byThreadKey, baseline.byThreadKey),
    defaultScope:
      local.defaultScope === baseline.defaultScope ? stored.defaultScope : local.defaultScope,
    branchBaseRefByThreadKey: mergePersistedRecord(
      stored.branchBaseRefByThreadKey,
      local.branchBaseRefByThreadKey,
      baseline.branchBaseRefByThreadKey,
    ),
    gitRepositoryPathByThreadKey: mergePersistedRecord(
      stored.gitRepositoryPathByThreadKey,
      local.gitRepositoryPathByThreadKey,
      baseline.gitRepositoryPathByThreadKey,
    ),
  }),
});

export function getDiffPanelPersistenceStatus(): PanelPersistenceStatus {
  return diffPanelPersistence.getStatus();
}

export function subscribeDiffPanelPersistence(listener: () => void): () => void {
  return diffPanelPersistence.subscribe(listener);
}

export function flushDiffPanelPersistence(): PanelPersistenceFlushResult {
  return diffPanelPersistence.flush();
}

function branchBaseRef(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  threadKey: string,
): string | null {
  const previous = state.byThreadKey[threadKey];
  return previous?.kind === "branch" || previous?.kind === "commit"
    ? previous.baseRef
    : (state.branchBaseRefByThreadKey[threadKey] ?? null);
}

function withGitRepositoryPath(
  byThreadKey: Record<string, string>,
  threadKey: string,
  repositoryPath: string | null,
): Record<string, string> {
  const { [threadKey]: _previous, ...rest } = byThreadKey;
  return repositoryPath === null ? rest : { ...rest, [threadKey]: repositoryPath };
}

function withoutThread(state: PersistedDiffPanelState, threadKey: string): PersistedDiffPanelState {
  const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
  const { [threadKey]: _removedBaseRef, ...branchBaseRefByThreadKey } =
    state.branchBaseRefByThreadKey;
  const { [threadKey]: _removedRepository, ...gitRepositoryPathByThreadKey } =
    state.gitRepositoryPathByThreadKey;
  return {
    byThreadKey,
    defaultScope: state.defaultScope,
    branchBaseRefByThreadKey,
    gitRepositoryPathByThreadKey,
  };
}

function withScope(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  ref: ScopedThreadRef,
  scope: DiffPanelDefaultScope,
): Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey"> {
  const threadKey = scopedThreadKey(ref);
  const previous = state.byThreadKey[threadKey];
  return {
    byThreadKey: {
      ...state.byThreadKey,
      [threadKey]:
        scope === "branch"
          ? { kind: "branch", baseRef: branchBaseRef(state, threadKey) }
          : { ...DEFAULT_SELECTIONS[scope] },
    },
    branchBaseRefByThreadKey:
      previous?.kind === "branch" || previous?.kind === "commit"
        ? { ...state.branchBaseRefByThreadKey, [threadKey]: previous.baseRef }
        : state.branchBaseRefByThreadKey,
  };
}

export const useDiffPanelStore = create<DiffPanelStoreState>()(
  persist<DiffPanelStoreState, [], [], PersistedDiffPanelState>(
    (set, get) => ({
      byThreadKey: {},
      defaultScope: "branch",
      branchBaseRefByThreadKey: {},
      gitRepositoryPathByThreadKey: {},
      selectGitScope: (ref, scope) => set((state) => withScope(state, ref, scope)),
      selectDefaultScope: (ref) => set((state) => withScope(state, ref, state.defaultScope)),
      setDefaultScope: (defaultScope) => set({ defaultScope }),
      selectBranchBaseRef: (ref, baseRef) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const normalizedBaseRef = normalizeBaseRef(baseRef);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { kind: "branch", baseRef: normalizedBaseRef },
            },
            branchBaseRefByThreadKey: {
              ...state.branchBaseRefByThreadKey,
              [threadKey]: normalizedBaseRef,
            },
          };
        }),
      selectToolCall: (ref, target) =>
        set((state) => ({
          byThreadKey: {
            ...state.byThreadKey,
            [scopedThreadKey(ref)]: { kind: "tool-call", ...target },
          },
        })),
      selectTurn: (ref, turnId, filePath) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          // Git reports paths with their edge whitespace; only a blank one means no file.
          const requestedPath = filePath !== undefined && filePath.trim() !== "" ? filePath : null;
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: {
                kind: "turn",
                turnId,
                filePath: requestedPath,
                revealRequestId: previous?.kind === "turn" ? previous.revealRequestId + 1 : 1,
                // A requested file may sit outside the repository the view was narrowed to.
                ...(requestedPath === null &&
                previous?.kind === "turn" &&
                previous.repository !== undefined
                  ? { repository: previous.repository }
                  : {}),
              },
            },
          };
        }),
      selectTurnRepository: (ref, turnId, repository) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: {
                kind: "turn",
                turnId,
                filePath: null,
                revealRequestId: previous?.kind === "turn" ? previous.revealRequestId : 0,
                ...(repository === null ? {} : { repository }),
              },
            },
          };
        }),
      selectCommit: (ref, sha, repositoryPath) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const baseRef = branchBaseRef(state, threadKey);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { kind: "commit", sha, baseRef },
            },
            branchBaseRefByThreadKey: { ...state.branchBaseRefByThreadKey, [threadKey]: baseRef },
            gitRepositoryPathByThreadKey: withGitRepositoryPath(
              state.gitRepositoryPathByThreadKey,
              threadKey,
              repositoryPath,
            ),
          };
        }),
      selectGitRepository: (ref, repositoryPath) =>
        set((state) => ({
          gitRepositoryPathByThreadKey: withGitRepositoryPath(
            state.gitRepositoryPathByThreadKey,
            scopedThreadKey(ref),
            repositoryPath,
          ),
        })),
      reconcileTurnSelection: (ref, availableTurnIds) => {
        const state = get();
        const threadKey = scopedThreadKey(ref);
        const previous = state.byThreadKey[threadKey];
        const latestTurnId = availableTurnIds[0];
        if (previous?.kind !== "turn" || availableTurnIds.includes(previous.turnId)) return;
        if (latestTurnId === undefined) {
          set(withScope(state, ref, state.defaultScope));
          return;
        }
        set({
          byThreadKey: {
            ...state.byThreadKey,
            [threadKey]: { ...previous, turnId: latestTurnId },
          },
        });
      },
      removeThread: (ref) => {
        const threadKey = scopedThreadKey(ref);
        set((state) => {
          if (
            !(threadKey in state.byThreadKey) &&
            !(threadKey in state.branchBaseRefByThreadKey) &&
            !(threadKey in state.gitRepositoryPathByThreadKey)
          ) {
            return state;
          }
          return withoutThread(state, threadKey);
        });
        diffPanelPersistence.pruneStored(
          (stored) =>
            threadKey in stored.byThreadKey ||
            threadKey in stored.branchBaseRefByThreadKey ||
            threadKey in stored.gitRepositoryPathByThreadKey
              ? withoutThread(stored, threadKey)
              : stored,
          { keys: [threadKey] },
        );
      },
    }),
    {
      name: DIFF_PANEL_STORAGE_KEY,
      version: DIFF_PANEL_STORAGE_VERSION,
      storage: diffPanelPersistence.storage,
      partialize: partializeDiffPanelState,
      migrate: migratePersistedDiffPanelState,
      merge: (persistedState, currentState) => {
        if (!persistedState) return currentState;
        return { ...currentState, ...migratePersistedDiffPanelState(persistedState) };
      },
    },
  ),
);

diffPanelPersistence.connect({
  getCurrentPersistedState: () => partializeDiffPanelState(useDiffPanelStore.getState()),
  applyExternalState: (nextPersisted) => {
    useDiffPanelStore.setState(nextPersisted);
  },
});

function stripEnvironmentFromDiffState(
  state: PersistedDiffPanelState,
  environmentId: EnvironmentId,
): PersistedDiffPanelState {
  const strip = <Value>(byThreadKey: Record<string, Value>): Record<string, Value> =>
    Object.fromEntries(
      Object.entries(byThreadKey).filter(
        ([threadKey]) => parseScopedThreadKey(threadKey)?.environmentId !== environmentId,
      ),
    );
  return {
    byThreadKey: strip(state.byThreadKey),
    defaultScope: state.defaultScope,
    branchBaseRefByThreadKey: strip(state.branchBaseRefByThreadKey),
    gitRepositoryPathByThreadKey: strip(state.gitRepositoryPathByThreadKey),
  };
}

export function clearDiffPanelEnvironment(environmentId: EnvironmentId): void {
  useDiffPanelStore.setState((state) => stripEnvironmentFromDiffState(state, environmentId));
  diffPanelPersistence.pruneStored(
    (stored) => stripEnvironmentFromDiffState(stored, environmentId),
    { environmentIds: [environmentId] },
  );
  const scopePrefix = `${environmentId}:`;
  useDiffPanelSessionStore.setState((state) => {
    const entries = Object.entries(state.collapsedFileKeysByScopeKey);
    const filtered = entries.filter(([scopeKey]) => !scopeKey.startsWith(scopePrefix));
    if (filtered.length === entries.length) return state;
    return {
      collapsedFileKeysByScopeKey: Object.fromEntries(filtered),
      knownFileKeysByScopeKey: Object.fromEntries(
        Object.entries(state.knownFileKeysByScopeKey).filter(
          ([scopeKey]) => !scopeKey.startsWith(scopePrefix),
        ),
      ),
    };
  });
}

interface DiffPanelSessionStoreState {
  collapsedFileKeysByScopeKey: Record<string, ReadonlySet<string>>;
  // Every file present at a fold change; a file outside it starts folded as the default says.
  knownFileKeysByScopeKey: Record<string, ReadonlySet<string>>;
  updateCollapsedFileKeys: (
    scopeKey: string,
    fileKeys: ReadonlyArray<string>,
    defaults: ReadonlySet<string>,
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
  // Null follows the diffIgnoreWhitespace setting until the panel toggle is used.
  ignoreWhitespace: boolean | null;
  setIgnoreWhitespace: (ignoreWhitespace: boolean) => void;
}

// Session-only so folds and the whitespace toggle survive right-panel switches without
// changing reload defaults.
export const useDiffPanelSessionStore = create<DiffPanelSessionStoreState>()((set) => ({
  collapsedFileKeysByScopeKey: {},
  knownFileKeysByScopeKey: {},
  updateCollapsedFileKeys: (scopeKey, fileKeys, defaults, update) =>
    set((state) => {
      const current = withNewFilesFolded(
        state.collapsedFileKeysByScopeKey[scopeKey],
        state.knownFileKeysByScopeKey[scopeKey],
        defaults,
      );
      const next = update(current);
      if (next === current) return state;
      const known = state.knownFileKeysByScopeKey[scopeKey] ?? [];
      return {
        collapsedFileKeysByScopeKey: { ...state.collapsedFileKeysByScopeKey, [scopeKey]: next },
        knownFileKeysByScopeKey: {
          ...state.knownFileKeysByScopeKey,
          [scopeKey]: new Set([...known, ...fileKeys]),
        },
      };
    }),
  ignoreWhitespace: null,
  setIgnoreWhitespace: (ignoreWhitespace) => set({ ignoreWhitespace }),
}));

export function selectThreadDiffPanelSelection(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "defaultScope">,
  ref: ScopedThreadRef | null | undefined,
): DiffPanelSelection {
  const fallback = DEFAULT_SELECTIONS[state.defaultScope] ?? DEFAULT_SELECTIONS.branch;
  if (!ref) return fallback;
  return state.byThreadKey[scopedThreadKey(ref)] ?? fallback;
}

export function selectThreadBranchBaseRef(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): string | null {
  return ref ? branchBaseRef(state, scopedThreadKey(ref)) : null;
}

export function selectThreadGitRepositoryPath(
  state: Pick<DiffPanelStoreState, "gitRepositoryPathByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): string | null {
  return ref ? (state.gitRepositoryPathByThreadKey[scopedThreadKey(ref)] ?? null) : null;
}

export function resolveToolCallDiffTarget(
  target: ToolCallDiffTarget,
  items: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): ToolCallDiffTarget {
  const row = items.find(
    (row) => row.sourceThreadId === target.threadId && row.sourceItemId === target.itemId,
  );
  if (row?.item.type !== "file_change") return target;
  const revision = turnItemDetailRevision(row.item);
  return revision === target.revision ? target : { ...target, revision };
}
