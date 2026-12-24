import type { OptimisticProjectFile } from "@t3tools/client-runtime/state/projects";
import {
  AuthFilesystemReadScope,
  EnvironmentId,
  type AuthSessionState,
  ProjectReadFileError,
  type ProjectReadFileResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const authorizationMocks = vi.hoisted(() => ({
  sessionAtom: null as Atom.Atom<
    AsyncResult.AsyncResult<Pick<AuthSessionState, "authenticated" | "scopes">, Error>
  > | null,
  phase: "connected" as "connected" | "offline",
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("~/state/session", () => ({
  environmentSession: { sessionStateAtom: () => authorizationMocks.sessionAtom },
}));

vi.mock("~/state/presentation", () => ({
  useEnvironmentConnection: () => ({
    isReady: true,
    connection: { phase: authorizationMocks.phase, error: null },
  }),
}));

const projectMocks = vi.hoisted(() => ({
  listEntries: vi.fn(),
  optimisticFile: vi.fn(),
  readFile: vi.fn(),
}));

const atomHooks = vi.hoisted(() => ({
  registry: null as {
    get(atom: object): unknown;
    refresh(atom: object): void;
  } | null,
}));

const reactHooks = vi.hoisted(() => {
  let cursor = 0;
  let refs: Array<{ current: unknown }> = [];
  const nextIndex = () => cursor++;

  return {
    beginRender() {
      cursor = 0;
    },
    reset() {
      cursor = 0;
      refs = [];
    },
    useCallback<A>(callback: A): A {
      nextIndex();
      return callback;
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void {
      const index = nextIndex();
      const previous = refs[index]?.current as
        | { deps?: readonly unknown[]; cleanup?: () => void }
        | undefined;
      if (previous?.deps && deps?.every((value, i) => value === previous.deps?.[i])) return;
      previous?.cleanup?.();
      refs[index] = { current: { deps, cleanup: effect() } };
    },
    useRef<A>(initialValue: A): { current: A } {
      const index = nextIndex();
      refs[index] ??= { current: initialValue };
      return refs[index] as { current: A };
    },
  };
});

vi.mock("@effect/atom-react", () => ({
  RegistryContext: {},
  useAtomRefresh: (atom: object) => () => {
    atomHooks.registry?.refresh(atom);
  },
  useAtomValue: (atom: object) => atomHooks.registry?.get(atom),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useCallback: reactHooks.useCallback,
    useContext: () => atomHooks.registry,
    useEffect: reactHooks.useEffect,
    useMemo: <A,>(factory: () => A) => factory(),
    useRef: reactHooks.useRef,
    useState: <A,>(initial: A) => {
      const state = reactHooks.useRef(initial);
      return [
        state.current,
        (value: A) => {
          state.current = value;
        },
      ];
    },
  };
});

vi.mock("~/state/projects", () => ({
  projectEnvironment: projectMocks,
}));

vi.mock("~/state/queries", () => ({
  useProjectPathSearch: vi.fn(),
}));

import { useProjectEntriesQuery, useProjectFileQuery } from "./projectFilesQueryState";

const environmentId = EnvironmentId.make("environment-1");

function deferred<A>() {
  let resolve!: (value: A) => void;
  const promise = new Promise<A>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function flushEffects(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function file(contents: string): ProjectReadFileResult {
  return {
    relativePath: "src/preview.ts",
    contents,
    byteLength: contents.length,
    truncated: false,
  };
}

describe("project query refresh", () => {
  beforeEach(() => {
    authorizationMocks.sessionAtom = Atom.make(
      AsyncResult.success({ authenticated: true, scopes: [AuthFilesystemReadScope] }),
    );
    authorizationMocks.phase = "connected";
    projectMocks.listEntries.mockReset();
    projectMocks.optimisticFile.mockReset();
    projectMocks.readFile.mockReset();
    reactHooks.reset();
  });

  it("does not query or expose optimistic file contents without read permission", () => {
    authorizationMocks.sessionAtom = Atom.make(
      AsyncResult.success({ authenticated: true, scopes: [] }),
    );
    const registry = AtomRegistry.make();
    atomHooks.registry = registry;
    projectMocks.optimisticFile.mockReturnValue(Atom.make({ data: file("cached contents") }));
    try {
      const query = useProjectFileQuery(environmentId, "/repo", "src/preview.ts");
      expect(projectMocks.readFile).not.toHaveBeenCalled();
      expect(query.data).toBeNull();
      expect(query.error).toBe("This connection cannot read host files.");
      expect(query.isPending).toBe(false);
      reactHooks.beginRender();
      const note = useProjectFileQuery(
        environmentId,
        "/repo",
        "src/preview.ts",
        true,
        undefined,
        "note:1",
      );
      expect(projectMocks.readFile).not.toHaveBeenCalled();
      expect(note.sourceContents).toBeNull();
      expect(note.data).toBeNull();
      const entries = useProjectEntriesQuery(environmentId, "/repo");
      expect(projectMocks.listEntries).not.toHaveBeenCalled();
      expect(entries.data).toBeNull();
      expect(entries.error).toBe("This connection cannot read host files.");
      expect(entries.isPending).toBe(false);
    } finally {
      registry.dispose();
      atomHooks.registry = null;
    }
  });

  it("drops cached contents once a refreshed read finds the file gone", () => {
    const read = Atom.make<AsyncResult.AsyncResult<ProjectReadFileResult, ProjectReadFileError>>(
      AsyncResult.success(file("cached contents")),
    ).pipe(Atom.keepAlive);
    const optimistic = Atom.make<OptimisticProjectFile | null>(null).pipe(Atom.keepAlive);
    projectMocks.readFile.mockReturnValue(read);
    projectMocks.optimisticFile.mockReturnValue(optimistic);
    const registry = AtomRegistry.make();
    atomHooks.registry = registry;
    try {
      expect(useProjectFileQuery(environmentId, "/repo", "src/preview.ts").data).not.toBeNull();

      // An agent renamed the file; the next read after its turn fails to resolve the path.
      const previous = registry.get(read);
      registry.set(
        read,
        AsyncResult.fail(
          new ProjectReadFileError({
            cwd: "/repo",
            relativePath: "src/preview.ts",
            failure: "operation_failed",
            operation: "realpath-target",
            operationPath: "/repo/src/preview.ts",
          }),
          { previousSuccess: AsyncResult.isSuccess(previous) ? Option.some(previous) : undefined },
        ),
      );

      const query = useProjectFileQuery(environmentId, "/repo", "src/preview.ts");
      expect(query.error).not.toBeNull();
      // Keeping the old contents leaves the editor live, and its autosave recreates the file.
      expect(query.data).toBeNull();
      expect(query.isFile).toBe(false);

      // A confirmed saved overlay kept for a closed preview must not mask the same error.
      registry.set(optimistic, {
        saved: true,
        confirmingQuery: read,
        data: file("saved contents"),
      });
      const savedQuery = useProjectFileQuery(environmentId, "/repo", "src/preview.ts");
      expect(savedQuery.error).not.toBeNull();
      expect(savedQuery.data).toBeNull();
      expect(savedQuery.isFile).toBe(false);

      // An unsaved draft stays visible so the user does not lose edits.
      registry.set(optimistic, {
        saved: false,
        data: file("unsaved draft"),
        replaces: [],
        changedOnDisk: false,
      });
      expect(useProjectFileQuery(environmentId, "/repo", "src/preview.ts").data?.contents).toBe(
        "unsaved draft",
      );

      // An open attachment can have the name of a file with an unsaved draft.
      expect(useProjectFileQuery(environmentId, "/repo", "src/preview.ts", false).data).toBeNull();
    } finally {
      registry.dispose();
      atomHooks.registry = null;
    }
  });

  it("refetches a listing when the workspace mutation changes, not when it is first read", async () => {
    let fetches = 0;
    const listing = Atom.make(() => {
      fetches += 1;
      return AsyncResult.success({ entries: [], truncated: false });
    }).pipe(Atom.keepAlive);
    projectMocks.listEntries.mockReturnValue(listing);
    const registry = AtomRegistry.make();
    atomHooks.registry = registry;
    const read = (mutationId: string | null) =>
      useProjectEntriesQuery(environmentId, "/repo", "src", mutationId);

    try {
      read("mutation-1");
      read("mutation-1");
      expect(fetches).toBe(1);

      read("mutation-2");
      // The refetch runs after the render that read the new revision; a reader that is not
      // subscribed sees it on its next read.
      await Promise.resolve();
      read("mutation-2");
      expect(fetches).toBe(2);
    } finally {
      registry.dispose();
      atomHooks.registry = null;
    }
  });

  it("checks each note reveal against disk without replacing an unsaved edit", async () => {
    const requests: Array<ReturnType<typeof deferred<ProjectReadFileResult>>> = [];
    const readAtom = Atom.make(
      Effect.promise(() => {
        const request = deferred<ProjectReadFileResult>();
        requests.push(request);
        return request.promise;
      }),
    ).pipe(Atom.swr({ staleTime: 30_000, revalidateOnMount: true }));
    const registry = AtomRegistry.make();
    const unmount = registry.mount(readAtom);
    const overlay = Atom.make<{ data: ProjectReadFileResult; saved: false } | null>(null);
    projectMocks.readFile.mockReturnValue(readAtom);
    projectMocks.optimisticFile.mockReturnValue(overlay);
    atomHooks.registry = registry;
    const render = (request?: string) => {
      reactHooks.beginRender();
      return useProjectFileQuery(
        environmentId,
        "/repo",
        "src/preview.ts",
        true,
        undefined,
        request,
      );
    };

    try {
      render();
      requests[0]!.resolve(file("original"));
      await flushEffects();
      expect(render().data?.contents).toBe("original");
      const opening = render("note:1");
      expect(requests).toHaveLength(2);
      expect(opening.data).toBeNull();
      expect(render("note:1").isPending).toBe(true);
      requests[1]!.resolve(file("new\noriginal"));
      await flushEffects();
      expect(render("note:1").data?.contents).toBe("new\noriginal");
      expect(requests).toHaveLength(2);

      registry.set(overlay, { data: file("my edit"), saved: false });
      expect(render("note:2").data?.contents).toBe("my edit");
      expect(requests).toHaveLength(3);
      requests[2]!.resolve(file("two\nnew\noriginal"));
      await flushEffects();
      const checked = render("note:2");
      expect(checked.data?.contents).toBe("my edit");
      expect(checked.sourceContents).toBe("two\nnew\noriginal");
      expect(render("note:3").sourceContents).toBeNull();
      expect(render("note:4").sourceContents).toBeNull();
      requests[4]!.resolve(file("latest"));
      await flushEffects();
      requests[3]!.resolve(file("late reply"));
      await flushEffects();
      const latest = render("note:4");
      expect(latest.sourceContents).toBe("latest");
      expect(latest.data?.contents).toBe("my edit");
    } finally {
      unmount();
      registry.dispose();
      atomHooks.registry = null;
    }
  });
});
