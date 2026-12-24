import { EnvironmentId, ProjectId, type AgentSessionProjectCandidate } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  changeImportSelection,
  findAddedProjectId,
  groupOnboardingProjects,
  isNewOnboardingProject,
  nameImportFolders,
  onboardingProjectKey,
  partitionOnboardingProjects,
  rememberDefaultPicks,
  resolveImportPicks,
  resolveOnboardingProjectId,
  welcomeFolderProblem,
  welcomeWorkspaceKey,
} from "./projectImport.logic";
import { StoredWelcomeImportSelection } from "./welcomeState";

const now = Date.parse("2026-08-22T12:00:00.000Z");
const decodeSelection = Schema.decodeUnknownSync(StoredWelcomeImportSelection);

function candidate(
  path: string,
  overrides: Partial<AgentSessionProjectCandidate> = {},
): AgentSessionProjectCandidate {
  return {
    title: path.split("/").at(-1) ?? path,
    path,
    sources: ["codex"],
    threadCount: 3,
    lastActiveAt: "2026-08-20T12:00:00.000Z",
    alreadyImported: false,
    git: { remoteKey: null, repository: null },
    ...overrides,
  };
}

const github = (repository: string) => ({
  remoteKey: `github.com/${repository.toLowerCase()}`,
  repository,
});

describe("partitionOnboardingProjects", () => {
  it("keeps projects older than 30 days out of the default selection", () => {
    const recent = candidate("/projects/recent");
    const older = candidate("/projects/older", {
      lastActiveAt: "2026-07-01T12:00:00.000Z",
    });

    expect(partitionOnboardingProjects([recent, older], now)).toEqual({
      available: [recent, older],
      recent: [recent],
    });
  });
});

describe("groupOnboardingProjects", () => {
  it("groups clones by origin, keeps local repos separate, and folds non-git folders away", () => {
    const main = candidate("/code/t3code", {
      git: github("pingdotgg/t3code"),
      threadCount: 79,
      lastActiveAt: "2026-08-21T12:00:00.000Z",
    });
    const clone = candidate("/code/clones/t3code-2", {
      git: github("pingdotgg/t3code"),
      threadCount: 13,
      lastActiveAt: "2026-08-10T12:00:00.000Z",
    });
    const older = candidate("/code/fleet", {
      git: github("t3dotgg/fleet"),
      threadCount: 295,
      lastActiveAt: "2026-08-22T00:00:00.000Z",
    });
    const local = candidate("/code/scratch-repo", { title: "scratch-repo" });
    const folder = candidate("/tmp/notes", { git: null });

    const grouped = groupOnboardingProjects([main, clone, older, local, folder]);

    expect(grouped.other).toEqual([folder]);
    expect(
      grouped.repositories.map((group) => ({
        label: group.label,
        paths: group.candidates.map((item) => item.path),
        threadCount: group.threadCount,
        lastActiveAt: group.lastActiveAt,
      })),
    ).toEqual([
      {
        label: "t3dotgg/fleet",
        paths: ["/code/fleet"],
        threadCount: 295,
        lastActiveAt: "2026-08-22T00:00:00.000Z",
      },
      {
        label: "pingdotgg/t3code",
        paths: ["/code/t3code", "/code/clones/t3code-2"],
        threadCount: 92,
        lastActiveAt: "2026-08-21T12:00:00.000Z",
      },
      {
        label: "scratch-repo",
        paths: ["/code/scratch-repo"],
        threadCount: 3,
        lastActiveAt: "2026-08-20T12:00:00.000Z",
      },
    ]);
  });
});

describe("resolveOnboardingProjectId", () => {
  const localEnvironmentId = EnvironmentId.make("local");
  const remoteEnvironmentId = EnvironmentId.make("remote");
  const localProjectId = ProjectId.make("local-project");

  it("finds an existing project by normalized root in the target environment", () => {
    const projects = [
      {
        id: ProjectId.make("remote-project"),
        environmentId: remoteEnvironmentId,
        workspaceRoot: "C:\\Work\\Repo",
      },
      {
        id: localProjectId,
        environmentId: localEnvironmentId,
        workspaceRoot: "C:\\Work\\Repo\\",
      },
    ];
    expect(
      resolveOnboardingProjectId(projects, localEnvironmentId, candidate("c:/work/repo")),
    ).toBe(localProjectId);
    expect(isNewOnboardingProject(projects)(localEnvironmentId, candidate("c:/work/repo"))).toBe(
      false,
    );
  });

  it("uses a replacement at the scanned root only when the live project is newer", () => {
    const oldId = ProjectId.make("old-project");
    const scanned = {
      ...candidate("c:/work/repo", { projectId: oldId, alreadyImported: true }),
      scannedAt: "2026-08-20T12:00:00.000Z",
    };
    const live = {
      id: localProjectId,
      environmentId: localEnvironmentId,
      workspaceRoot: "C:\\Work\\Repo",
      updatedAt: "2026-08-20T12:00:01.000Z",
    };
    expect(resolveOnboardingProjectId([live], localEnvironmentId, scanned)).toBe(localProjectId);
    expect(
      resolveOnboardingProjectId([live], localEnvironmentId, {
        ...scanned,
        scannedAt: "2026-08-20T12:00:02.000Z",
      }),
    ).toBe(oldId);
  });

  it("does not reuse a project from another environment", () => {
    const projects = [
      {
        id: ProjectId.make("remote-project"),
        environmentId: remoteEnvironmentId,
        workspaceRoot: "/projects/repo",
      },
    ];
    expect(
      resolveOnboardingProjectId(projects, localEnvironmentId, candidate("/projects/repo")),
    ).toBeNull();
    expect(isNewOnboardingProject(projects)(localEnvironmentId, candidate("/projects/repo"))).toBe(
      true,
    );
  });
});
describe("findAddedProjectId", () => {
  const host = EnvironmentId.make("desktop");
  const added = ProjectId.make("added");
  const other = ProjectId.make("other");
  const folder = "C:\\Work\\Repo";
  const live = (environmentId: string, workspaceRoot: string) => ({
    id: other,
    environmentId: EnvironmentId.make(environmentId),
    workspaceRoot,
  });

  it.each([
    ["the rescan names it", folder, [], [candidate("c:/work/repo/", { projectId: added })], added],
    ["the live list caught up", folder, [live("desktop", "c:/work/repo")], [], other],
    ["neither has caught up", folder, [], [candidate(folder)], null],
    [
      "only other folders and hosts match",
      folder,
      [live("laptop", folder), live("desktop", "C:\\Work\\Repo-wt")],
      [candidate("C:\\Work", { projectId: added })],
      null,
    ],
    [
      "POSIX folders differ in case",
      "/work/Repo",
      [live("desktop", "/work/repo")],
      [candidate("/work/repo", { projectId: added })],
      null,
    ],
  ])("resolves a refused folder when %s", (_case, path, projects, rescanned, expected) => {
    expect(findAddedProjectId(projects, host, path, rescanned)).toBe(expected);
  });
});

describe("picks across rescans", () => {
  const host = EnvironmentId.make("desktop");
  const key = (path: string, environmentId = "desktop") =>
    onboardingProjectKey(environmentId, path);
  const keys = (...paths: ReadonlyArray<string>) => new Set(paths.map((path) => key(path)));
  const decided = (known: ReadonlyArray<string>, picked: ReadonlyArray<string>) =>
    changeImportSelection(null, keys(...known), keys(...picked));

  it.each([
    ["a pick that left", ["/a"], [], decided(["/a", "/b"], ["/a", "/b"]), ["/a"], ["/b"]],
    ["a default that left", ["/a"], ["/a", "/b"], null, ["/a"], ["/b"]],
    ["a pick that returned", ["/a", "/b"], [], decided(["/a", "/b"], ["/b"]), ["/b"], []],
    ["a deselected default that left", ["/a"], ["/a", "/b"], decided(["/a", "/b"], []), [], []],
    ["a new default", ["/a", "/b"], ["/b"], decided(["/a"], []), ["/b"], []],
    [
      "other Windows spellings",
      ["c:/work/repo/", "//server/share/repo"],
      [],
      decided(["C:\\Work\\Repo"], ["C:\\Work\\Repo", "\\\\SERVER\\Share\\Repo\\"]),
      ["C:\\Work\\Repo", "\\\\SERVER\\Share\\Repo"],
      [],
    ],
    ["POSIX case", ["/work/Repo"], [], decided(["/work/repo"], ["/work/repo"]), [], ["/work/repo"]],
  ])("sorts out %s", (_case, listed, defaults, selection, selected, missing) => {
    expect(
      resolveImportPicks({
        environmentId: host,
        listedKeys: keys(...listed),
        defaultKeys: keys(...defaults),
        selection,
      }),
    ).toEqual({ selectedKeys: keys(...selected), missingKeys: [...keys(...missing)] });
  });

  it("reports nothing missing after opting out, or for another host's picks", () => {
    const resolve = (selection: Parameters<typeof changeImportSelection>[0]) =>
      resolveImportPicks({
        environmentId: host,
        listedKeys: keys("/a"),
        defaultKeys: keys("/b"),
        selection,
      }).missingKeys;
    expect(resolve(changeImportSelection(null, [], keys("/c"), true))).toEqual([]);
    expect(
      resolve(changeImportSelection(null, keys("/b"), [key("/c", "laptop"), "unreadable"])),
    ).toEqual([]);
  });

  it("remembers an unchecked folder while a scan does not list it", () => {
    const unchecked = decided(["/a", "/b"], ["/a"]);
    const whileAway = changeImportSelection(unchecked, keys("/a"), keys("/a"));
    expect(
      resolveImportPicks({
        environmentId: host,
        listedKeys: keys("/a", "/b"),
        defaultKeys: keys("/a", "/b"),
        selection: whileAway,
      }).selectedKeys,
    ).toEqual(keys("/a"));
  });

  it("keeps defaults that left the scan, and drops listed ones that stopped being defaults", () => {
    const first = rememberDefaultPicks(new Set(), keys("/a", "/b"), keys("/a", "/b"));
    expect(rememberDefaultPicks(first, keys("/a", "/b"), keys("/b", "/a"))).toBe(first);
    expect(rememberDefaultPicks(first, keys("/a"), keys())).toEqual(keys("/b"));
  });
});

describe("nameImportFolders", () => {
  it("falls back to full paths only where names collide", () => {
    expect(nameImportFolders(["C:\\Work\\App", "/srv/api", "D:\\Old\\App"])).toEqual([
      "C:\\Work\\App",
      "api",
      "D:\\Old\\App",
    ]);
  });
});

describe("projects on multiple computers", () => {
  it("keeps Windows picks and deselections across rescans and earlier stored selections", () => {
    const host = EnvironmentId.make("desktop");
    const folder = "C:\\Work\\Repo";
    const unc = "\\\\SERVER\\Share\\Other";
    const key = onboardingProjectKey(host, "c:/WORK/repo/");
    const other = onboardingProjectKey(host, "//server/share/other/");
    expect(onboardingProjectKey(host, folder)).toBe(key);
    expect(onboardingProjectKey(host, unc)).toBe(other);
    const oldKey = (path: string) => JSON.stringify([host, path]);
    const restored = decodeSelection({
      knownKeys: [oldKey(folder), oldKey(unc)],
      keys: [oldKey(unc)],
      optedOut: false,
    });
    expect(restored).toEqual({ knownKeys: [key, other], keys: [other], optedOut: false });
    expect(onboardingProjectKey(EnvironmentId.make("laptop"), folder)).not.toBe(key);
  });

  // regression: #10465 multi-computer onboarding mixed up which computer a project came from
});

describe("welcomeFolderProblem", () => {
  it("asks for a full path on any platform, and names a connection that cannot add projects", () => {
    expect(welcomeFolderProblem("", false)).toBeNull();
    expect(welcomeFolderProblem("  ", true)).toBeNull();
    expect(welcomeFolderProblem("code/northwind", true)).toBe("relative");
    expect(welcomeFolderProblem("~/code/northwind", true)).toBe("relative");
    expect(welcomeFolderProblem("/Users/sam/northwind", true)).toBeNull();
    expect(welcomeFolderProblem("C:\\Users\\sam\\Northwind", true)).toBeNull();
    expect(welcomeFolderProblem("\\\\server\\share\\northwind", true)).toBeNull();
    expect(welcomeFolderProblem("/Users/sam/northwind", false)).toBe("permission");
  });
});

describe("welcomeWorkspaceKey", () => {
  const desktop = EnvironmentId.make("desktop");
  const laptop = EnvironmentId.make("laptop");

  it("treats another spelling of the same folder as the same workspace, but not on another machine", () => {
    const key = welcomeWorkspaceKey(desktop, "C:\\Users\\sam\\Northwind", true);
    expect(key).not.toBeNull();
    expect(welcomeWorkspaceKey(desktop, "c:/users/sam/northwind/", true)).toBe(key);
    expect(welcomeWorkspaceKey(laptop, "C:\\Users\\sam\\Northwind", true)).not.toBe(key);
  });

  it("has no workspace while the folder is empty, relative or cannot be added", () => {
    expect(welcomeWorkspaceKey(desktop, "", true)).toBeNull();
    expect(welcomeWorkspaceKey(desktop, "northwind", true)).toBeNull();
    expect(welcomeWorkspaceKey(desktop, "/srv/northwind", false)).toBeNull();
  });
});
