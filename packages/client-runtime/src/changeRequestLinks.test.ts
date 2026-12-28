import {
  EnvironmentId,
  ProjectId,
  type RepositoryIdentity,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  composerPullRequestLookup,
  findProjectOnChangeRequestHost,
  matchesComposerPullRequestProject,
  projectChangeRequestUrl,
  projectPullRequestRepository,
  pullRequestCheckoutProject,
  resolvePullRequestCheckout,
  pullRequestReferenceHostTarget,
  resolveChangeRequestLinkTarget,
  resolvePullRequestPreviewTarget,
} from "./changeRequestLinks.ts";

describe("findProjectOnChangeRequestHost", () => {
  const project = (id: string, identity: Record<string, unknown>) =>
    ({ id, repositoryIdentity: identity }) as never;
  const frontend = project("frontend", {
    canonicalKey: "github.com/acme/frontend",
    provider: "github",
    owner: "acme",
    name: "frontend",
  });
  const backend = project("backend", {
    canonicalKey: "github.com/acme/backend",
    provider: "github",
    owner: "acme",
    name: "backend",
  });

  it("prefers the project checked out from the link's own repository", () => {
    expect(
      findProjectOnChangeRequestHost([frontend, backend], {
        host: "github.com",
        repository: "acme/backend",
        number: 7,
      }),
    ).toBe(backend);
  });
});

describe("resolveChangeRequestLinkTarget", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const project = (id: string, environmentId: EnvironmentId, canonicalKey: string) => ({
    id: ProjectId.make(id),
    environmentId,
    repositoryIdentity: {
      canonicalKey,
      provider: SourceControlProviderKind.make(
        canonicalKey.startsWith("git.cafe") ? "gitcafe" : "github",
      ),
      displayName: canonicalKey.split("/").slice(1).join("/"),
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${canonicalKey}` },
    } satisfies RepositoryIdentity,
  });
  const mirrored = project("mirrored", local, "git.cafe/acme/app");
  const sibling = project("sibling", local, "github.com/acme/tools");
  const elsewhere = project("elsewhere", remote, "github.com/acme/app");
  const projects = [mirrored, sibling, elsewhere];
  const loaded = () => true;
  const url = "https://github.com/acme/app/pull/7";

  it("keeps the server's tracked project and folder together and rejects a borrowed checkout", () => {
    const root = "/ws/studio";
    const workspace = {
      id: ProjectId.make("workspace"),
      environmentId: local,
      workspaceRoot: "/ws",
      trackedFolders: [{ path: root }],
    };
    const candidates = [{ ...sibling, workspaceRoot: "/other" }, workspace];
    const detail = {
      projectId: workspace.id,
      workspaceRoot: root,
      checkoutAvailable: true,
      url,
    };
    expect(resolvePullRequestCheckout(candidates, local, detail)).toEqual({
      projectId: workspace.id,
      workspaceRoot: root,
    });
    expect(resolvePullRequestCheckout(candidates, remote, detail)).toBeNull();
    expect(resolvePullRequestCheckout(candidates, local, null)).toBeNull();
    expect(
      resolvePullRequestCheckout(candidates, local, { ...detail, workspaceRoot: "/removed" }),
    ).toBeNull();
    const borrowed = { projectId: sibling.id, workspaceRoot: "/other", url };
    expect(resolvePullRequestCheckout(candidates, local, borrowed)).toBeNull();
    expect(
      resolvePullRequestCheckout(candidates, local, { ...borrowed, checkoutAvailable: false }),
    ).toBeNull();
  });

  it("opens a mirror's link in its own environment under a project on the link's host", () => {
    expect(
      resolveChangeRequestLinkTarget({
        url,
        projects,
        configLoaded: loaded,
        environmentId: local,
        projectId: mirrored.id,
        lendHostProject: true,
      }),
    ).toEqual({ project: sibling, host: "github.com", repository: "acme/app", number: 7 });
  });

  it("opens and previews the requested fork checkout even with a same-host sibling and another copy", () => {
    const upstream = project("studio", local, "github.com/pingdotgg/t3code");
    const fork = {
      ...upstream,
      repositoryIdentity: {
        ...upstream.repositoryIdentity,
        origin: { canonicalKey: "github.com/Acme/App" },
      },
    };
    const input = {
      projects: [sibling, fork, elsewhere],
      configLoaded: loaded,
      environmentId: local,
      projectId: fork.id,
      lendHostProject: true,
      pullRequestsEnabled: true,
      url,
    };
    const repository = projectPullRequestRepository(fork.repositoryIdentity);
    expect(repository).toBe("acme/app");
    const entry = { projectId: fork.id, number: 7, repository: "Acme/App", title: "Fix search" };
    const upstreamEntry = { ...entry, repository: "pingdotgg/t3code" };
    const matches = [upstreamEntry, entry, { ...entry, projectId: sibling.id }].filter((row) =>
      matchesComposerPullRequestProject(row, fork.id, repository),
    );
    expect(matches).toEqual([entry]);
    const ref = { ...entry, host: "github.com", projectId: sibling.id };
    expect(pullRequestCheckoutProject(input.projects, local, ref)).toBe(fork);
    expect(pullRequestCheckoutProject(input.projects, remote, ref)).toBe(elsewhere);
    expect(
      pullRequestCheckoutProject(input.projects, local, { ...ref, repository: "org/public" }),
    ).toBe(sibling);
    expect(
      composerPullRequestLookup(fork.id, repository, 7, [
        upstreamEntry,
        { ...entry, projectId: sibling.id },
      ]),
    ).toEqual({ projectId: fork.id, repository: "acme/app", number: 7 });
    expect(composerPullRequestLookup(fork.id, repository, 7, [entry])).toBeNull();
    expect(resolveChangeRequestLinkTarget({ ...input, projectId: sibling.id })?.project).toBe(fork);
    expect(
      resolvePullRequestPreviewTarget({
        ...input,
        projects: [project("copy", local, "github.com/acme/app"), ...input.projects],
      })?.input,
    ).toEqual({ projectId: fork.id, host: "github.com", repository: "acme/app", number: 7 });
    expect(
      resolvePullRequestPreviewTarget({
        ...input,
        url: "https://github.com/pingdotgg/t3code/pull/7",
      })?.input.repository,
    ).toBe("pingdotgg/t3code");
  });

  it("finds the checked-out repository in any environment that reads change requests", () => {
    expect(
      resolveChangeRequestLinkTarget({
        url,
        projects,
        configLoaded: loaded,
        primaryEnvironmentId: local,
        lendHostProject: false,
      })?.project,
    ).toBe(elsewhere);
    expect(
      resolveChangeRequestLinkTarget({
        url,
        projects,
        configLoaded: (environmentId) => environmentId !== remote,
        lendHostProject: false,
      }),
    ).toBeNull();
  });
});

describe("resolvePullRequestPreviewTarget", () => {
  const environmentId = EnvironmentId.make("env-1");
  const project = {
    id: ProjectId.make("project-1"),
    environmentId,
    repositoryIdentity: {
      canonicalKey: "github.com/acme/web",
      provider: SourceControlProviderKind.make("github"),
      displayName: "acme/web",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@github.com:acme/web" },
    } satisfies RepositoryIdentity,
  };

  it("previews a pull request only under the project that holds its repository", () => {
    const target = (url: string) =>
      resolvePullRequestPreviewTarget({
        environmentId,
        projects: [project],
        pullRequestsEnabled: true,
        url,
      });
    expect(target("https://github.com/acme/web/pull/7")).toEqual({
      environmentId,
      input: { projectId: project.id, host: "github.com", repository: "acme/web", number: 7 },
    });
    expect(target("https://github.com/acme/other/pull/7")).toBeNull();
  });

  it("previews a pull request under the link's own multi-repo folder project, which has no remote", () => {
    const folder = { id: ProjectId.make("folder"), environmentId, repositoryIdentity: null };
    const target = (projectId: ProjectId | undefined) =>
      resolvePullRequestPreviewTarget({
        environmentId,
        projects: [folder],
        pullRequestsEnabled: true,
        url: "https://github.com/acme/other/pull/7",
        projectId,
      });
    expect(target(folder.id)).toEqual({
      environmentId,
      input: { projectId: folder.id, host: "github.com", repository: "acme/other", number: 7 },
    });
    expect(target(undefined)).toBeNull();
  });
});

describe("projectChangeRequestUrl", () => {
  const identity = (provider: string): RepositoryIdentity => ({
    canonicalKey: "github.com/acme/default",
    provider: SourceControlProviderKind.make(provider),
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:acme/default",
    },
  });

  it("builds the requested repository's URL on the project's host", () => {
    expect(projectChangeRequestUrl(identity("github"), "acme/other", 42)).toBe(
      "https://github.com/acme/other/pull/42",
    );
  });

  it("builds the project's own Azure repository from its full path, not its short selector", () => {
    const azure: RepositoryIdentity = {
      canonicalKey: "dev.azure.com/org/project/_git/web",
      provider: SourceControlProviderKind.make("azure-devops"),
      owner: "org",
      name: "web",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://dev.azure.com/org/project/_git/web",
      },
    };
    expect(projectChangeRequestUrl(azure, "web", 42)).toBe(
      "https://dev.azure.com/org/project/_git/web/pullrequest/42",
    );
  });
});

describe("pullRequestReferenceHostTarget", () => {
  // regression: a Source PR in a GitHub checkout offered "Open on GitHub" at a GitHub URL
  it("opens a reference on its own host, not the project's", () => {
    const github = {
      canonicalKey: "github.com/pingdotgg/t3code",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/pingdotgg/t3code.git",
      },
      provider: SourceControlProviderKind.make("github"),
    } as const;
    const pr = { repository: "pingdotgg/t3code", number: 49038 };
    expect(pullRequestReferenceHostTarget({ ...pr, host: "source.tanstack.com" }, github)).toEqual({
      provider: "tanstack-source",
      url: "https://source.tanstack.com/@pingdotgg/t3code/pull/49038",
    });
    expect(pullRequestReferenceHostTarget(pr, github)).toEqual({
      provider: "github",
      url: "https://github.com/pingdotgg/t3code/pull/49038",
    });
    expect(pullRequestReferenceHostTarget({ ...pr, host: "github.com" }, github).provider).toBe(
      "github",
    );
    // A self-hosted host has no public definition and stays the project's.
    const gitlab = {
      canonicalKey: "gitlab.acme.dev/team/web",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://gitlab.acme.dev/team/web.git",
      },
      provider: SourceControlProviderKind.make("gitlab"),
    } as const;
    expect(
      pullRequestReferenceHostTarget(
        { ...pr, repository: "team/web", host: "gitlab.acme.dev" },
        gitlab,
      ).provider,
    ).toBe("gitlab");
  });
});
