import {
  projectProductionRepositoryKey,
  ProjectProductionTarget,
  type ProjectProductionFeed,
  type ProjectProductionFeedInput,
  type ProjectProductionInvestigateInput,
  type ProjectProductionInvestigation,
  type ProjectProductionIssue,
  type ProjectId,
} from "@t3tools/contracts";

import type { GitHubDriverInstance } from "@t3tools/source-control-github/server/driver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import { deploymentItem, github, runItem, type Repository } from "./ProjectProductionGitHub.ts";
import { investigate, unavailable } from "./ProjectProductionInvestigation.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

export class ProjectProductionService extends Context.Service<
  ProjectProductionService,
  {
    readonly feed: (input: ProjectProductionFeedInput) => Effect.Effect<ProjectProductionFeed>;
    readonly investigate: (
      input: ProjectProductionInvestigateInput,
    ) => Effect.Effect<ProjectProductionInvestigation>;
  }
>()("t3/project/ProjectProductionService") {}

const isTarget = Schema.is(ProjectProductionTarget);

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;

  const resolve = Effect.fn("ProjectProduction.resolve")(function* (
    projectId: ProjectId,
  ): Effect.fn.Return<Repository, ProjectProductionIssue> {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(() => "unavailable" as const));
    if (
      Option.isNone(project) ||
      project.value.id !== projectId ||
      project.value.deletedAt !== null ||
      project.value.archivedAt != null
    )
      return yield* Effect.fail("project-missing" as const);
    const identity = yield* identities
      .resolve(project.value.workspaceRoot, { refresh: true, originOnly: true })
      .pipe(Effect.mapError(() => "unavailable" as const));
    const key = identity && projectProductionRepositoryKey(identity);
    const [host, owner, name, extra] = key?.split("/") ?? [];
    if (
      identity?.provider !== "github" ||
      !host ||
      !owner ||
      !name ||
      extra !== undefined ||
      !/^[a-z0-9][a-z0-9.-]*(?::\d{1,5})?$/iu.test(host) ||
      !/^[a-z0-9][a-z0-9-]*$/iu.test(owner) ||
      !/^[a-z0-9._-]+$/iu.test(name) ||
      name === "." ||
      name === ".."
    ) {
      return yield* Effect.fail("unsupported-repository" as const);
    }
    const instance: GitHubDriverInstance | null = yield* drivers.get(identity.provider);
    if (!instance?.readGitHubRepository) return yield* Effect.fail("unavailable" as const);
    return { host, repository: owner + "/" + name, read: instance.readGitHubRepository };
  });

  return ProjectProductionService.of({
    feed: Effect.fn("ProjectProduction.feed")(
      function* ({ projectId }): Effect.fn.Return<ProjectProductionFeed, ProjectProductionIssue> {
        const repo = yield* resolve(projectId);
        const [actions, deployments] = yield* Effect.all(
          [
            github.runs(repo).pipe(
              Effect.map((page) => ({
                runs: page.workflow_runs.slice(0, 20).map((run) => runItem(repo, run)),
                runsIssue: null,
              })),
              Effect.catch((runsIssue) => Effect.succeed({ runs: [], runsIssue })),
            ),
            github.deployments(repo, 8).pipe(
              Effect.flatMap((entries) =>
                Effect.forEach(
                  entries.slice(0, 8),
                  (entry) =>
                    github.statuses(repo, entry.id).pipe(
                      Effect.map(([latest]) =>
                        deploymentItem(repo, entry, latest, latest ? null : "missing"),
                      ),
                      Effect.catch((issue) =>
                        Effect.succeed(deploymentItem(repo, entry, undefined, issue)),
                      ),
                    ),
                  { concurrency: 2 },
                ),
              ),
              Effect.map((items) => ({ deployments: items, deploymentsIssue: null })),
              Effect.catch((deploymentsIssue) =>
                Effect.succeed({ deployments: [], deploymentsIssue }),
              ),
            ),
          ],
          { concurrency: 2 },
        );
        return {
          projectId,
          host: repo.host,
          repository: repo.repository,
          ...actions,
          ...deployments,
        };
      },
      (effect, { projectId }) =>
        effect.pipe(
          Effect.catch((issue) =>
            Effect.succeed({
              projectId,
              host: null,
              repository: null,
              runs: [],
              deployments: [],
              runsIssue: issue,
              deploymentsIssue: issue,
            }),
          ),
        ),
    ),
    investigate: Effect.fn("ProjectProduction.investigate")(
      function* ({ projectId, target }) {
        if (!isTarget(target)) return { projectId, host: null, ...unavailable("missing", null) };
        const repo = yield* resolve(projectId);
        return { projectId, host: repo.host, ...(yield* investigate(repo, target)) };
      },
      (effect, { projectId }) =>
        effect.pipe(
          Effect.catch((issue) =>
            Effect.succeed({ projectId, host: null, ...unavailable(issue, null) }),
          ),
        ),
    ),
  });
});

export const layer = Layer.effect(ProjectProductionService, make);
