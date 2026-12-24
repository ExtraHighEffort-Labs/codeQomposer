import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  type EnvironmentId,
  ProjectWriteFileError,
} from "@t3tools/contracts";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope } from "~/state/session";
import { useStableCallback } from "~/hooks/useStableCallback";

import {
  saveFileSnapshot,
  type FileSaveOperations,
  type FileSaveResult,
} from "./fileSaveCoordinator";
import {
  clearProjectFileQueryData,
  confirmProjectFileQueryData,
  getProjectFileQueryAtom,
  hasUnsavedProjectFiles,
  setProjectFileQueryData,
} from "./projectFilesQueryState";

export interface FileSaveTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}

type FilePendingListener = (relativePath: string, pending: boolean) => void;

interface FileDraft {
  readonly original: string;
  readonly contents: string;
  readonly status: "modified" | "saving" | Exclude<FileSaveResult, "saved">;
}

interface FileSaveSessionDeps {
  operations: (target: FileSaveTarget) => FileSaveOperations;
  stage: (target: FileSaveTarget, contents: string, original: string) => void;
  confirm: (target: FileSaveTarget, contents: string) => boolean;
  discard: (target: FileSaveTarget) => void;
}

function fileSaveKey({ environmentId, cwd, relativePath }: FileSaveTarget) {
  return JSON.stringify([environmentId, cwd, relativePath]);
}

// Only dirty files outlive their panels. Closing, reconnecting and switching surfaces never write.
export function createFileSaveSessions(deps: FileSaveSessionDeps) {
  const drafts = new Map<string, FileDraft>();
  let dirtyFiles: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  const panels = new Map<string, Set<FilePendingListener>>();
  const snapshot = (target: FileSaveTarget) => drafts.get(fileSaveKey(target));
  const update = (target: FileSaveTarget, draft: FileDraft | undefined) => {
    const key = fileSaveKey(target);
    const wasDirty = drafts.has(key);
    if (draft) drafts.set(key, draft);
    else drafts.delete(key);
    if (wasDirty !== Boolean(draft)) {
      dirtyFiles = new Set(drafts.keys());
      for (const listener of panels.get(key) ?? []) listener(target.relativePath, Boolean(draft));
    }
    for (const listener of listeners) listener();
  };
  return {
    snapshot,
    dirtyFiles: () => dirtyFiles,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    acquire(target: FileSaveTarget, onPendingChange: FilePendingListener) {
      const key = fileSaveKey(target);
      const held = panels.get(key) ?? new Set<FilePendingListener>();
      const listener: FilePendingListener = (path, pending) => onPendingChange(path, pending);
      held.add(listener);
      panels.set(key, held);
      if (drafts.has(key)) listener(target.relativePath, true);
      return () => {
        held.delete(listener);
        if (held.size === 0) panels.delete(key);
      };
    },
    change(target: FileSaveTarget, previous: string, contents: string) {
      if (!panels.has(fileSaveKey(target)) || previous === contents) return;
      const draft = snapshot(target);
      if (draft && draft.contents !== previous) return;
      const original = draft?.original ?? previous;
      if (contents === original && draft?.status === "modified") {
        deps.discard(target);
        update(target, undefined);
        return;
      }
      deps.stage(target, contents, original);
      update(target, { original, contents, status: draft?.status ?? "modified" });
    },
    discard(target: FileSaveTarget, reviewed: FileDraft) {
      if (snapshot(target) !== reviewed || reviewed.status === "saving") return;
      deps.discard(target);
      update(target, undefined);
    },
    async save(target: FileSaveTarget, reviewed: FileDraft, onPendingChange: FilePendingListener) {
      if (snapshot(target) !== reviewed || reviewed.status === "saving") return;
      update(target, { ...reviewed, status: "saving" });
      const result = await saveFileSnapshot(
        deps.operations(target),
        reviewed.original,
        reviewed.contents,
      );
      const latest = snapshot(target);
      if (!latest) return;
      if (result !== "saved") {
        update(target, { ...latest, status: result });
        return;
      }
      if (latest.contents === reviewed.contents && deps.confirm(target, reviewed.contents)) {
        update(target, undefined);
        // A save may finish after navigation released the last panel.
        if (!panels.has(fileSaveKey(target))) onPendingChange(target.relativePath, false);
        return;
      }
      update(target, { ...latest, original: reviewed.contents, status: "modified" });
    },
  };
}

const isWriteFailure = Schema.is(ProjectWriteFileError);
const fileSaveSessions = createFileSaveSessions({
  operations: ({ environmentId, cwd, relativePath }) => ({
    canPersist: () =>
      appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment
        .capabilities.conditionalFileWrite === true &&
      readEnvironmentScope(environmentId, AuthFilesystemReadScope) &&
      readEnvironmentScope(environmentId, AuthFilesystemWriteScope),
    read: async () => {
      const result = await executeAtomQuery(
        appAtomRegistry,
        getProjectFileQueryAtom(environmentId, cwd, relativePath),
        { refresh: true, reportFailure: false },
      );
      return result._tag === "Success" ? result.value : null;
    },
    write: async (contents, expectedContents) => {
      const result = await runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
        environmentId,
        input: { cwd, relativePath, contents, expectedContents },
      });
      if (result._tag === "Success") return "saved";
      const error = squashAtomCommandFailure(result);
      return isWriteFailure(error) && error.failure === "file_changed" ? "conflict" : "failed";
    },
  }),
  stage: ({ environmentId, cwd, relativePath }, contents, original) =>
    setProjectFileQueryData(environmentId, cwd, relativePath, contents, original),
  confirm: ({ environmentId, cwd, relativePath }, contents) =>
    confirmProjectFileQueryData(environmentId, cwd, relativePath, contents),
  discard: ({ environmentId, cwd, relativePath }) => {
    clearProjectFileQueryData(environmentId, cwd, relativePath);
    appAtomRegistry.refresh(getProjectFileQueryAtom(environmentId, cwd, relativePath));
  },
});

export function useDirtyFiles() {
  return useSyncExternalStore(fileSaveSessions.subscribe, fileSaveSessions.dirtyFiles);
}

export function isDirtyFile(files: ReadonlySet<string>, target: FileSaveTarget) {
  return files.has(fileSaveKey(target));
}

export function useFileSaveSession(target: FileSaveTarget, onPendingChange: FilePendingListener) {
  const { environmentId, cwd, relativePath } = target;
  const pending = useStableCallback(onPendingChange);
  const draft = useSyncExternalStore(fileSaveSessions.subscribe, () =>
    fileSaveSessions.snapshot(target),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register this surface for the file's pending tab marker
  useEffect(() => {
    if (!relativePath) return;
    return fileSaveSessions.acquire({ environmentId, cwd, relativePath }, pending);
  }, [environmentId, cwd, relativePath, pending]);
  return {
    draft,
    change: (previous: string, contents: string) =>
      fileSaveSessions.change(target, previous, contents),
    discard: () => {
      if (draft) fileSaveSessions.discard(target, draft);
    },
    save: () => {
      if (draft) void fileSaveSessions.save(target, draft, onPendingChange);
    },
  };
}

// A reload drops edits that are not saved yet. Not on desktop, where a prevented unload keeps the
// window open without a word.
if (typeof window !== "undefined" && window.desktopBridge === undefined) {
  window.addEventListener?.("beforeunload", (event) => {
    if (hasUnsavedProjectFiles()) event.preventDefault();
  });
}
