import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { pullRequestFilterProjects } from "@t3tools/client-runtime/pull-request-project-filter";

const cups = EnvironmentId.make("env-cups");
const nucbox = EnvironmentId.make("env-nucbox");
const labels = new Map([
  [cups, "cups"],
  [nucbox, "nucbox-1"],
]);

function project(
  id: string,
  environmentId = nucbox,
  canonicalKey: string | null = "github.com/acme/t3code",
) {
  return {
    id: ProjectId.make(id),
    environmentId,
    title: "t3code",
    workspaceRoot: `/work/${id}`,
    repositoryIdentity: canonicalKey === null ? null : { canonicalKey },
    faviconPath: `${id}/favicon.png`,
  };
}

describe("pull request project filter choices", () => {
  it("collapses three checkouts on one server without dropping another server's copy", () => {
    const projects = [
      project("main"),
      project("worktree-1"),
      project("worktree-2"),
      project("main", cups),
      project("upstream", nucbox, "github.com/PingDotGG/T3Code"),
      {
        ...project("fork"),
        title: "codeQomposer",
        repositoryIdentity: {
          canonicalKey: "github.com/pingdotgg/t3code",
          origin: { canonicalKey: "github.com/ExampleOrg/CodeQomposer" },
        },
      },
    ];

    const choices = pullRequestFilterProjects(projects, labels);

    expect(choices.map(({ id, environmentId, title }) => ({ id, environmentId, title }))).toEqual([
      { id: "fork", environmentId: nucbox, title: "codeQomposer" },
      { id: "main", environmentId: cups, title: "t3code · cups" },
      { id: "main", environmentId: nucbox, title: "t3code · nucbox-1" },
    ]);
    expect(choices[2]?.workspaceRoot).toBe("/work/main");
    expect(choices[2]?.faviconPath).toBe("main/favicon.png");
    const copies = pullRequestFilterProjects(
      [...projects, project("fork-copy", nucbox, "github.com/exampleorg/codeqomposer")],
      labels,
    );
    expect(copies.map(({ id }) => id).toSorted()).toEqual(["fork", "fork-copy", "main", "main"]);
  });
});
