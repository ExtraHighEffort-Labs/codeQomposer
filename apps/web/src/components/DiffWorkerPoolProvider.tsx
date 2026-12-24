import { WorkerPoolContext, useWorkerPool } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker";
import * as Schema from "effect/Schema";
import { T } from "gt-react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { getRenderedAppearance, subscribeRenderedAppearance } from "../hooks/useTheme";
import { resolveDiffThemeName } from "../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../lib/syntaxHighlighting";
import { subscribeToThemeSyntax } from "../themePalette";

export class DiffWorkerError extends Schema.TaggedError<DiffWorkerError>()("DiffWorkerError", {
  operation: Schema.Literals(["create-worker", "get-render-options", "set-render-options"]),
  themeName: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Diff worker operation ${this.operation} failed for theme ${this.themeName}.`;
  }
}

const DIFF_WORKER_IDLE_TTL_MS = 120_000;
function resolveDiffWorkerPoolSize() {
  const cores =
    typeof navigator === "undefined" ? 4 : Math.max(1, navigator.hardwareConcurrency || 4);
  return Math.max(2, Math.min(6, Math.floor(cores / 2)));
}
type PoolKind = "app" | "workspace";
type PoolEntry = {
  readonly pool: WorkerPoolManager;
  readonly unsubscribeTheme: () => void;
  consumers: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
};
const pools: Partial<Record<PoolKind, PoolEntry>> = {};

function applyDiffWorkerTheme(pool: WorkerPoolManager, appearance: "light" | "dark") {
  const themeName = resolveDiffThemeName(appearance);
  let operation: DiffWorkerError["operation"] = "get-render-options";
  void (async () => {
    try {
      const current = pool.getDiffRenderOptions();
      if (current.theme === themeName) return;
      operation = "set-render-options";
      await pool.setRenderOptions({ ...current, theme: themeName });
    } catch (cause) {
      console.error(new DiffWorkerError({ operation, themeName, cause }));
    }
  })();
}

// Highlighted tokens are cached per pool. The ink workspace stays dark even inside a light app.
function createDiffWorkerPool(kind: PoolKind): PoolEntry {
  const workspace = kind === "workspace";
  const themeName = resolveDiffThemeName(workspace ? "dark" : getRenderedAppearance());
  const pool = new WorkerPoolManager(
    {
      workerFactory: () => {
        try {
          return new DiffsWorker();
        } catch (cause) {
          throw new DiffWorkerError({ operation: "create-worker", themeName, cause });
        }
      },
      poolSize: workspace ? 2 : resolveDiffWorkerPoolSize(),
      totalASTLRUCacheSize: workspace ? 80 : 240,
    },
    {
      theme: themeName,
      preferredHighlighter: PREFERRED_HIGHLIGHTER,
      tokenizeMaxLineLength: 1_000,
      useTokenTransformer: true,
    },
  );
  const applyTheme = () => applyDiffWorkerTheme(pool, workspace ? "dark" : getRenderedAppearance());
  const unsubscribeAppearance = workspace ? undefined : subscribeRenderedAppearance(applyTheme);
  const unsubscribeSyntax = subscribeToThemeSyntax(applyTheme);
  return {
    pool,
    unsubscribeTheme: () => {
      unsubscribeAppearance?.();
      unsubscribeSyntax();
    },
    consumers: 0,
    idleTimer: undefined,
  };
}

function acquireDiffWorkerPool(kind: PoolKind) {
  const entry = (pools[kind] ??= createDiffWorkerPool(kind));
  clearTimeout(entry.idleTimer);
  entry.idleTimer = undefined;
  entry.consumers += 1;
  return entry;
}

// Plain-text views do not queue a highlight task that could retry a blank first render.
function DiffWorkerReady({ children }: { children?: ReactNode }) {
  const ready = useDiffWorkerPoolReady(useWorkerPool());
  return ready ? (
    children
  ) : (
    <div
      role="status"
      className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-muted-foreground"
    >
      <T>Loading code...</T>
    </div>
  );
}

export function useDiffWorkerPoolReady(workerPool: WorkerPoolManager | undefined) {
  const [readyPool, setReadyPool] = useState<WorkerPoolManager>();
  const ready = workerPool
    ? readyPool === workerPool || workerPool.isInitialized() || !workerPool.isWorkingPool()
    : typeof window === "undefined";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- initializes the diff worker pool and marks it ready when its async startup settles
  useEffect(() => {
    if (ready || !workerPool) return;

    let mounted = true;
    const finish = () => {
      if (mounted) setReadyPool(workerPool);
    };
    void workerPool.initialize().then(finish, finish);
    return () => {
      mounted = false;
    };
  }, [ready, workerPool]);

  return ready;
}

// Module-level so the subscribe identity is stable: a new one would release and reacquire
// the shared pool on every render.
function subscribeWorkerPool(kind: PoolKind, onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const entry = acquireDiffWorkerPool(kind);
  onStoreChange();
  return () => {
    entry.consumers -= 1;
    if (entry.consumers !== 0) return;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      entry.unsubscribeTheme();
      entry.pool.terminate();
      if (pools[kind] === entry) delete pools[kind];
    }, DIFF_WORKER_IDLE_TTL_MS);
  };
}

const subscribeApp = (notify: () => void) => subscribeWorkerPool("app", notify);
const subscribeWorkspace = (notify: () => void) => subscribeWorkerPool("workspace", notify);

export function useDiffWorkerPool(workspace = false) {
  return useSyncExternalStore(
    workspace ? subscribeWorkspace : subscribeApp,
    () => pools[workspace ? "workspace" : "app"]?.pool,
    () => undefined,
  );
}

export function DiffWorkerPoolProvider({
  children,
  workspace = false,
}: {
  children?: ReactNode;
  workspace?: boolean;
}) {
  const workerPool = useDiffWorkerPool(workspace);

  return (
    <WorkerPoolContext value={workerPool}>
      <DiffWorkerReady>{children}</DiffWorkerReady>
    </WorkerPoolContext>
  );
}
