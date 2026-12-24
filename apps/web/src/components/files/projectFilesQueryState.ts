import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { msg, useMessages } from "gt-react";
import {
  type EnvironmentId,
  type ProjectListEntriesResult,
  ProjectReadFileError,
  type ProjectReadFileResult,
  T3_PROJECT_FILE_NAME,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext, useEffect, useState } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import type { OptimisticProjectFile } from "@t3tools/client-runtime/state/projects";
import { useProjectPathSearch } from "~/state/queries";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";

const EMPTY_PROJECT_FILE_PATH = "";
const EMPTY_PROJECT_ENTRIES_QUERY_ATOM = Atom.make(
  AsyncResult.initial<ProjectListEntriesResult, never>(false),
);
const EMPTY_PROJECT_FILE_QUERY_ATOM = Atom.make(
  AsyncResult.initial<ProjectReadFileResult, never>(false),
).pipe(Atom.withLabel("project-file-query:empty"));
export function optimisticFileAtom(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
) {
  return projectEnvironment.optimisticFile({ environmentId, cwd, relativePath });
}

// Dirty contents must survive a closed preview, including failed or unauthorized saves.
const unsavedFileMounts = new Map<ReturnType<typeof optimisticFileAtom>, () => void>();
const unsavedFileListeners = new Set<() => void>();

function notifyUnsavedFileListeners(): void {
  for (const listener of unsavedFileListeners) listener();
}

function releaseUnsavedFile(atom: ReturnType<typeof optimisticFileAtom>): void {
  const unmount = unsavedFileMounts.get(atom);
  const removed = unsavedFileMounts.delete(atom);
  unmount?.();
  if (removed && unsavedFileMounts.size === 0) {
    notifyUnsavedFileListeners();
  }
}

export function hasUnsavedProjectFiles(): boolean {
  return unsavedFileMounts.size > 0;
}

export function subscribeUnsavedProjectFiles(listener: () => void): () => void {
  unsavedFileListeners.add(listener);
  return () => {
    unsavedFileListeners.delete(listener);
  };
}

interface ProjectQueryState<A> {
  readonly data: A | null;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly refresh: () => void;
}

interface ProjectFileQueryState extends ProjectQueryState<ProjectReadFileResult> {
  readonly sourceContents: string | null;
  readonly readError: ProjectReadFileError | null;
  readonly isNotFile: boolean;
  readonly isFile: boolean;
}

function getProjectEntriesQueryAtom(
  environmentId: EnvironmentId,
  cwd: string,
  directoryPath?: string,
) {
  return projectEnvironment.listEntries({
    environmentId,
    input: { cwd, ...(directoryPath !== undefined ? { directoryPath } : {}) },
  });
}

export function getProjectFileQueryAtom(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
) {
  return projectEnvironment.readFile({
    environmentId,
    input: {
      cwd,
      relativePath: relativePath ?? EMPTY_PROJECT_FILE_PATH,
      ...(relativePath === T3_PROJECT_FILE_NAME ? { allowMissing: true } : {}),
    },
  });
}

/** `shown` is the text that the edit was made in, which is what its save may replace on disk. */
export function setProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
  shown: string,
): void {
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  const previous = appAtomRegistry.get(atom);
  if (!unsavedFileMounts.has(atom)) {
    const wasEmpty = unsavedFileMounts.size === 0;
    unsavedFileMounts.set(atom, appAtomRegistry.mount(atom));
    if (wasEmpty) {
      notifyUnsavedFileListeners();
    }
  }
  appAtomRegistry.set(atom, {
    ...(previous?.saved === false
      ? previous
      : { saved: false, replaces: [fileContentRevision(shown)], changedOnDisk: false }),
    data: {
      relativePath,
      contents,
      byteLength: new TextEncoder().encode(contents).byteLength,
      truncated: false,
    },
  });
}

export function getOptimisticProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): ProjectReadFileResult | null {
  return appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath))?.data ?? null;
}

export function getProjectFileContents(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): string | undefined {
  const optimistic = getOptimisticProjectFileQueryData(environmentId, cwd, relativePath);
  if (optimistic) return optimistic.contents;
  const result = appAtomRegistry.get(getProjectFileQueryAtom(environmentId, cwd, relativePath));
  const data = Option.getOrUndefined(AsyncResult.value(result));
  return data?.exists === false ? undefined : data?.contents;
}

type UnsavedProjectFile = OptimisticProjectFile & { readonly saved: false };

export function getUnsavedProjectFile(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): UnsavedProjectFile | null {
  const optimistic = appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath));
  return optimistic?.saved === false ? optimistic : null;
}

export function confirmProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
): boolean {
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  const optimisticFile = appAtomRegistry.get(atom);
  if (optimisticFile?.data.contents !== contents) {
    // A newer draft now replaces what this save left on disk.
    if (optimisticFile?.saved === false) {
      appAtomRegistry.set(atom, {
        ...optimisticFile,
        replaces: [fileContentRevision(contents)],
        changedOnDisk: false,
      });
    }
    return false;
  }

  const queryAtom = getProjectFileQueryAtom(environmentId, cwd, relativePath);
  appAtomRegistry.set(atom, {
    data: optimisticFile.data,
    saved: true,
    confirmingQuery: queryAtom,
  });
  // Refresh first: it restarts the idle read's TTL, so the read never outlives this overlay.
  appAtomRegistry.refresh(queryAtom);
  releaseUnsavedFile(atom);
  return true;
}

export function resolveProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
  data: ProjectReadFileResult | null,
): ProjectReadFileResult | null {
  if (relativePath === null) return data;
  return appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath))?.data ?? data;
}

export function clearProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): void {
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  appAtomRegistry.set(atom, null);
  releaseUnsavedFile(atom);
}

function failureCause<A>(result: AsyncResult.AsyncResult<A, unknown>): unknown {
  return result._tag === "Failure" ? Cause.squash(result.cause) : null;
}

function errorMessage(cause: unknown, resolve: MessageResolver): string | null {
  if (cause === null) return null;
  return thrownErrorMessage(cause, resolve) ?? resolve(msg("Workspace query failed."));
}

const isProjectReadFileError = Schema.is(ProjectReadFileError);

/** `revision` is the workspace mutation id; a new one refetches the listing. */
export function useProjectEntriesQuery(
  environmentId: EnvironmentId,
  cwd: string,
  directoryPath?: string,
  revision?: string | null,
  providedResolve?: MessageResolver,
): ProjectQueryState<ProjectListEntriesResult> {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  const fileAccess = useFilesystemReadAccess(environmentId, resolve);
  const { canReadFiles } = fileAccess;
  const atom = canReadFiles
    ? getProjectEntriesQueryAtom(environmentId, cwd, directoryPath)
    : EMPTY_PROJECT_ENTRIES_QUERY_ATOM;
  const result = useAtomValue(revisionedQuery(atom, canReadFiles ? revision : undefined));
  const refreshAtom = useAtomRefresh(atom);
  const refresh = () => refreshAtom();
  return {
    data: AsyncResult.getOrElse(result, () => null),
    error: fileAccess.isPending
      ? null
      : canReadFiles
        ? errorMessage(failureCause(result), resolve)
        : (fileAccess.error ?? resolve(msg("This connection cannot read host files."))),
    isPending: fileAccess.isPending || result.waiting,
    refresh,
  };
}

/** Empty queries return frecency-ranked files without transferring the full workspace listing. */
export function useProjectFilePickerQuery(
  environmentId: EnvironmentId,
  cwd: string,
  query: string,
  limit: number,
  options?: { readonly imageOnly?: boolean },
  providedResolve?: MessageResolver,
) {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  const search = useProjectPathSearch(
    {
      environmentId,
      cwd,
      query,
      kind: "file",
      ...(options?.imageOnly ? { imageOnly: true } : {}),
    },
    limit,
    { allowEmptyQuery: true },
    resolve,
  );

  return {
    // Kept entries answer the earlier query, so pickers must not open one while this is pending.
    entries: search.entries,
    error: search.error,
    isPending: search.isPending,
    matchedQuery: search.searchedQuery,
  };
}

export function useProjectFileQuery(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
  enabled = true,
  providedResolve?: MessageResolver,
  noteRequest?: string,
): ProjectFileQueryState {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  // Read media-like paths too; a failed read is how folders with those names are detected.
  const fileAccess = useFilesystemReadAccess(environmentId, resolve);
  const { canReadFiles } = fileAccess;
  const isQueryEnabled = enabled;
  const atom =
    enabled && canReadFiles
      ? getProjectFileQueryAtom(environmentId, cwd, relativePath)
      : EMPTY_PROJECT_FILE_QUERY_ATOM;
  const result = useAtomValue(atom);
  const refreshAtom = useAtomRefresh(atom);
  const request =
    enabled && canReadFiles && noteRequest !== undefined
      ? JSON.stringify([environmentId, cwd, relativePath, noteRequest])
      : null;
  const registry = useContext(RegistryContext);
  const [checked, setChecked] = useState<string | null>(null);
  if (checked !== null && checked !== request) setChecked(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an explicit note jump must recheck disk even within the file cache's fresh interval
  useEffect(() => {
    if (request === null) return;
    const controller = new AbortController();
    registry.refresh(atom);
    void executeAtomQuery(registry, atom, { signal: controller.signal, reportFailure: false }).then(
      () => {
        if (!controller.signal.aborted) setChecked(request);
      },
    );
    return () => controller.abort();
  }, [request, registry, atom]);
  const checking = request !== null && (request !== checked || result.waiting);
  const refresh = () => refreshAtom();
  const cause = failureCause(result);
  const readError = isProjectReadFileError(cause) ? cause : null;
  // The host rejected this path (gone, renamed, now a folder); a save of kept contents would recreate it.
  const readData = readError ? null : AsyncResult.getOrElse(result, () => null);
  const isMissing = readData?.exists === false;
  const optimisticResult = useAtomValue(
    optimisticFileAtom(environmentId, cwd, relativePath ?? EMPTY_PROJECT_FILE_PATH),
  );
  const optimisticFile =
    !enabled || relativePath === null || (readError !== null && optimisticResult?.saved)
      ? null
      : optimisticResult;
  const unverified = request !== null && (checking || cause !== null);
  const data = !canReadFiles
    ? null
    : unverified
      ? optimisticFile?.saved === false
        ? optimisticFile.data
        : null
      : (optimisticFile?.data ?? (isMissing ? null : readData));
  const isNotFile = readError?.failure === "path_not_file";

  return {
    data,
    sourceContents: canReadFiles && !unverified && !isMissing ? (readData?.contents ?? null) : null,
    error:
      !isQueryEnabled || fileAccess.isPending || checking
        ? null
        : canReadFiles
          ? isMissing && !optimisticFile
            ? resolve(msg`'${{ path: relativePath }}' does not exist.`)
            : errorMessage(cause, resolve)
          : (fileAccess.error ?? resolve(msg("This connection cannot read host files."))),
    isPending: isQueryEnabled && (fileAccess.isPending || result.waiting || checking),
    readError,
    isNotFile,
    isFile: !isNotFile && (data !== null || readError?.failure === "binary_file"),
    refresh,
  };
}
