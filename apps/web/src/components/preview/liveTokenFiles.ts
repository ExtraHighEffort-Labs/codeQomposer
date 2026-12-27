import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { deriveWorkspaceMutationId } from "@t3tools/client-runtime/state/threads";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  EnvironmentId,
  ProjectWriteFileError,
  type ProjectReadFileResult,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import {
  useProject,
  useQuietThreadVisibleTurnItems,
  useThreadCheckpointSummaries,
  useThreadWorkspace,
} from "~/state/entities";
import { projectContentSearch, projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import type { FileSaveOperations } from "../files/fileSaveCoordinator";
import type { FileSaveTarget } from "../files/fileSaveSessions";
import { TOKEN_FILE_LIMIT, TOKEN_FILE_NAME, tokenFileCandidates } from "./liveTokens.logic";

export type TokenProject = Omit<FileSaveTarget, "relativePath">;

/** Where the chat's project files are. Null when this client can't change them. */
export function useTokenProject({ environmentId, threadId }: ScopedThreadRef): TokenProject | null {
  const workspace = useThreadWorkspace({ environmentId, threadId });
  const project = useProject(
    workspace ? scopeProjectRef(environmentId, workspace.projectId) : null,
  );
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const cwd = workspace?.worktreePath ?? project?.workspaceRoot;
  return cwd !== undefined &&
    canRead &&
    canWrite &&
    config?.environment.capabilities.conditionalFileWrite === true
    ? { environmentId, cwd }
    : null;
}

export interface TokenFile {
  readonly path: string;
  readonly read: ProjectReadFileResult;
}

export interface TokenFiles {
  readonly files: readonly TokenFile[];
  /** Nothing is known yet. A later look keeps the files already found. */
  readonly loading: boolean;
  readonly failure: Cause.Cause<unknown> | null;
  /** The project has more stylesheets than are read. */
  readonly cut: boolean;
}

const readTokenFileAtom = ({ environmentId, cwd, relativePath }: FileSaveTarget) =>
  projectEnvironment.readFile({ environmentId, input: { cwd, relativePath } });

const tokenFilesFamily = Atom.family((key: string) => {
  const [environment, cwd] = JSON.parse(key) as [string, string];
  const environmentId = EnvironmentId.make(environment);
  const named = projectEnvironment.searchEntries({
    environmentId,
    input: { cwd, query: TOKEN_FILE_NAME, limit: 50, kind: "file" },
  });
  const matched = projectContentSearch({
    environmentId,
    input: {
      cwd,
      query: "*.css (:root|@theme)",
      limit: 500,
      caseSensitive: false,
      wholeWord: false,
      useRegex: true,
    },
  });
  return Atom.readable(
    (get): TokenFiles => {
      const searches = [get(named), get(matched)] as const;
      const paths = tokenFileCandidates(
        AsyncResult.getOrElse(searches[0], () => null)?.entries ?? [],
        AsyncResult.getOrElse(searches[1], () => null)?.matches ?? [],
      );
      const reads = paths.slice(0, TOKEN_FILE_LIMIT).map((path) => ({
        path,
        result: get(readTokenFileAtom({ environmentId, cwd, relativePath: path })),
      }));
      const results = [...searches, ...reads.map(({ result }) => result)];
      return {
        files: reads.flatMap(({ path, result }) => {
          const read = AsyncResult.getOrElse(result, () => null);
          return read === null || read.truncated || read.readOnly || read.exists === false
            ? []
            : [{ path, read }];
        }),
        loading: results.some(({ _tag }) => _tag === "Initial"),
        failure:
          results.flatMap((result) => (result._tag === "Failure" ? [result.cause] : []))[0] ?? null,
        cut: paths.length > TOKEN_FILE_LIMIT,
      };
    },
    (refresh) => {
      refresh(named);
      refresh(matched);
    },
  );
});

/** The project's stylesheets that can hold variables, best first, as they are on disk. */
export const tokenFilesAtom = ({ environmentId, cwd }: TokenProject) =>
  tokenFilesFamily(JSON.stringify([environmentId, cwd]));

/** One file, read again whenever the chat's agent may have changed it. */
export function useTokenFile(threadRef: ScopedThreadRef, target: FileSaveTarget) {
  const revision = deriveWorkspaceMutationId(
    useQuietThreadVisibleTurnItems(threadRef),
    useThreadCheckpointSummaries(threadRef).at(-1)?.completedAt ?? null,
  );
  const result = useAtomValue(revisionedQuery(readTokenFileAtom(target), revision));
  return AsyncResult.getOrElse(result, () => null);
}

const isWriteFailure = Schema.is(ProjectWriteFileError);

export interface TokenFileAccess {
  /** Reads and conditional writes, as the Files editor makes them. */
  readonly operations: FileSaveOperations;
  /** What the file's readers show now. */
  readonly shown: () => ProjectReadFileResult | null;
  readonly refresh: () => void;
}

export function tokenFileAccess(
  registry: AtomRegistry.AtomRegistry,
  target: FileSaveTarget,
): TokenFileAccess {
  const { environmentId, cwd, relativePath } = target;
  const atom = readTokenFileAtom(target);
  return {
    operations: {
      canPersist: () =>
        readEnvironmentScope(environmentId, AuthFilesystemReadScope) &&
        readEnvironmentScope(environmentId, AuthFilesystemWriteScope),
      read: async () => {
        const result = await executeAtomQuery(registry, atom, {
          refresh: true,
          reportFailure: false,
        });
        return result._tag === "Success" ? result.value : null;
      },
      write: async (contents, expectedContents) => {
        const result = await runAtomCommand(
          registry,
          projectEnvironment.writeFile,
          { environmentId, input: { cwd, relativePath, contents, expectedContents } },
          { reportFailure: false },
        );
        if (result._tag === "Success") return "saved";
        const error = squashAtomCommandFailure(result);
        return isWriteFailure(error) && error.failure === "file_changed" ? "conflict" : "failed";
      },
    },
    shown: () => Option.getOrNull(AsyncResult.value(registry.get(atom))),
    refresh: () => registry.refresh(atom),
  };
}
