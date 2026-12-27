import {
  ProjectReleaseReview,
  ProjectReleaseVersion,
  SourceControlProviderKind,
  TrimmedNonEmptyString,
  type ProjectId,
  type ProjectReleaseArtifact,
  type ProjectReleaseStartInput,
} from "@t3tools/contracts";
import type { GitHubDriverInstance } from "@t3tools/source-control-github/server/driver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import { VcsProcess, WORKSPACE_GIT_HARDENED_CONFIG_ARGS } from "../vcs/VcsProcess.ts";
import { makeReleasePackage } from "./ProjectReleasePackage.ts";
import { WorkflowInputError } from "./Workflows.ts";

const Head = ProjectReleaseReview.fields.head;
const isHead = Schema.is(Head);
const isVersion = Schema.is(ProjectReleaseVersion);

export const ReleasePlan = Schema.Struct({
  projectId: ProjectReleaseReview.fields.projectId,
  cwd: TrimmedNonEmptyString,
  head: Head,
  base: Schema.NullOr(Head),
  repository: Schema.NullOr(TrimmedNonEmptyString),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  version: ProjectReleaseVersion,
  changes: TrimmedNonEmptyString,
  changelog: TrimmedNonEmptyString,
});
type ReleasePlan = typeof ReleasePlan.Type;

const nextVersion = (tag: string) => {
  const match = /^(v?\d+\.\d+\.)(\d+)/.exec(tag);
  if (!match) return "v0.1.0";
  const patch = match[2]!;
  return match[1]! + String(Number(patch) + 1).padStart(patch.length, "0");
};

const github = SourceControlProviderKind.make("github");
const accountProblem = () =>
  new WorkflowInputError({
    problem:
      "Check your connection and select a signed-in GitHub CLI account with write access to this repository. Enable github.com and remove token overrides before preparing a release.",
  });

export const makeReleaseActions = Effect.fn("ProjectRelease.actions")(function* (
  workspace: (id: ProjectId) => Effect.Effect<string, WorkflowInputError>,
  stateDir: string,
) {
  const vcs = yield* VcsProcess;
  const drivers = yield* SourceControlDrivers;
  const releases = Effect.fn("ProjectRelease.github")(function* () {
    const driver: GitHubDriverInstance | null = yield* drivers.get(github);
    if (!driver?.gitHubReleases) return yield* accountProblem();
    return driver.gitHubReleases;
  });
  const git = Effect.fn("ProjectRelease.git")(function* (cwd: string, ...args: string[]) {
    const result = yield* vcs
      .run({
        operation: "ProjectRelease.execute",
        cwd,
        command: "git",
        args: ["--no-pager", ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS, ...args],
        shell: false,
        env: {
          GIT_NO_LAZY_FETCH: "1",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        maxOutputBytes: 256_000,
        timeoutMs: 120_000,
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.logDebug("Release Git check failed", { category: error._tag }),
        ),
        Effect.mapError(
          () =>
            new WorkflowInputError({
              problem: "The local Git check failed. Check the project and release inputs.",
            }),
        ),
      );
    if (result.exitCode !== 0 || result.stdoutInvalidUtf8 || result.stdoutTruncated) {
      return yield* new WorkflowInputError({ problem: "Release output was incomplete." });
    }
    return result.stdout.trim();
  });
  const packages = yield* makeReleasePackage(stateDir, git);

  const destination = Effect.fn("ProjectRelease.destination")(function* (cwd: string) {
    const origin = yield* git(cwd, "remote", "get-url", "origin").pipe(
      Effect.orElseSucceed(() => ""),
    );
    const match =
      /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+?)(?:\.git)?$/.exec(
        origin,
      );
    if (!match?.[1] || /\/\.{1,2}$/.test(match[1])) {
      return yield* new WorkflowInputError({
        problem: "Use a GitHub origin for this project or turn off GitHub actions.",
      });
    }
    return match[1];
  });

  const target = Effect.fn("ProjectRelease.target")(function* (cwd: string) {
    const repository = yield* destination(cwd);
    const driver = yield* releases();
    const account = yield* driver.account(repository).pipe(Effect.mapError(accountProblem));
    return { repository, account };
  });

  const plan = Effect.fn("ProjectRelease.plan")(function* (input: ProjectReleaseStartInput) {
    const cwd = yield* workspace(input.projectId);
    const head = yield* git(cwd, "rev-parse", "--verify", "HEAD^{commit}");
    if (!isHead(head) || (yield* git(cwd, "rev-parse", "--show-prefix")) !== "") {
      return yield* new WorkflowInputError({
        problem: "Choose a Git project root with a committed revision.",
      });
    }
    const previous = yield* git(cwd, "describe", "--tags", "--abbrev=0", "--always", head);
    const tag = /^[0-9a-f]{4,64}$/.test(previous) ? null : previous;
    const base = tag ? yield* git(cwd, "rev-parse", "--verify", `refs/tags/${tag}^{commit}`) : null;
    if (base === head || (base !== null && !isHead(base))) {
      return yield* new WorkflowInputError({
        problem: "There are no new commits since the last tag.",
      });
    }
    const version = input.version ?? nextVersion(tag ?? "");
    if (!isVersion(version) || (yield* git(cwd, "tag", "--list", version))) {
      return yield* new WorkflowInputError({ problem: "Choose an unused release version." });
    }
    const range = base ? `${base}..${head}` : head;
    const count = yield* git(cwd, "rev-list", "--count", range);
    const entries = yield* git(
      cwd,
      "log",
      "--no-show-signature",
      "--no-color",
      "--format=%h %s",
      input.stages.analyze ? "-50" : "-1",
      range,
      "--",
    );
    const commits = entries.split("\n").map((line) => line.trim().slice(0, 300));
    if (!/^[1-9]\d*$/.test(count) || commits.some((line) => !/^[0-9a-f]+ \S/.test(line))) {
      return yield* new WorkflowInputError({ problem: "Missing release commit evidence." });
    }
    const changes = `${count} commits since ${tag ?? "the first commit"} · showing ${commits.length}\n${commits.join("\n")}`;
    const changelog = `## ${version}\n\n${commits.map((line) => `- ${line}`).join("\n")}`;
    return {
      projectId: input.projectId,
      cwd,
      head,
      base,
      version,
      changes,
      changelog,
      ...(input.stages.publish || input.stages.websitePr
        ? yield* target(cwd)
        : { repository: null }),
    };
  });

  const readiness = Effect.fn("ProjectRelease.readiness")(function* ({
    cwd,
    head,
    base,
  }: ReleasePlan) {
    const range = base ? `${base}..${head}` : head;
    const issues = yield* git(
      cwd,
      "log",
      "--check",
      "--no-show-signature",
      "--format=",
      "--no-ext-diff",
      "--no-textconv",
      range,
      "--",
    );
    if (issues)
      return yield* new WorkflowInputError({
        problem: "Resolve Git whitespace errors or conflict markers before release.",
      });
    const tree = yield* git(cwd, "rev-parse", "--verify", `${head}^{tree}`);
    if (!isHead(tree))
      return yield* new WorkflowInputError({ problem: "Missing Git tree evidence." });
    return `Verified tree ${tree}.\nNo whitespace errors or conflict markers in ${range}. Project scripts were not run.`;
  });

  const website = Effect.fn("ProjectRelease.website")(function* ({
    cwd,
    head,
    version,
    changelog,
  }: ReleasePlan) {
    const file = `website/releases/${version}.md`;
    if (yield* git(cwd, "ls-tree", head, "--", file)) {
      return yield* new WorkflowInputError({
        problem: "This website release page already exists.",
      });
    }
    const lines = changelog.split("\n");
    return [
      `diff --git a/${file} b/${file}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${file}`,
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((line) => `+${line}`),
    ].join("\n");
  });

  const launch = Effect.fn("ProjectRelease.launch")(function* ({
    cwd,
    head,
    version,
    changelog,
  }: ReleasePlan) {
    const files = yield* git(cwd, "ls-tree", "-r", head, "--", "release-media");
    const clips = files
      .split("\n")
      .filter((line) => /^100644 blob [0-9a-f]+\trelease-media\/.+\.(?:mp4|webm|mov)$/i.test(line));
    const highlights = changelog.split("\n").slice(2, 5).join("\n");
    return [
      `What's new in ${version}\n${highlights}`,
      `Clip plan for ${version}\nOpen on the changed feature, demonstrate the first change, then show the result and version.`,
      clips.length
        ? `Local clip references at ${head}\n${clips.join("\n")}`
        : "No recorded walkthroughs in release-media/.",
    ].join("\n\n");
  });

  const verifyTarget = Effect.fn("ProjectRelease.verifyTarget")(function* (candidate: ReleasePlan) {
    const { cwd, head, repository } = candidate;
    if (
      (yield* workspace(candidate.projectId)) !== cwd ||
      (yield* git(cwd, "rev-parse", "--verify", "HEAD^{commit}")) !== head ||
      (repository !== null && (yield* destination(cwd)) !== repository)
    ) {
      return yield* new WorkflowInputError({
        problem: "The project or target changed. Prepare a new release.",
      });
    }
  });

  const verify = Effect.fn("ProjectRelease.verify")(function* (
    candidate: ReleasePlan,
    artifacts: readonly ProjectReleaseArtifact[],
  ) {
    const { cwd, head, version } = candidate;
    yield* verifyTarget(candidate);
    if (yield* git(cwd, "tag", "--list", version)) {
      return yield* new WorkflowInputError({ problem: "The release tag is already in use." });
    }
    const installer = artifacts.find((artifact) => artifact.stage === "installers");
    if (installer) {
      const evidence = yield* packages.verify(installer.detail);
      if (evidence.version !== version || evidence.head !== head) {
        return yield* new WorkflowInputError({
          problem: "The package belongs to a different release.",
        });
      }
    }
  });

  const publish = Effect.fn("ProjectRelease.publish")(function* (
    { version, head, repository, account }: ReleasePlan,
    body: string,
    packageDetail?: string,
  ) {
    if (!repository || !account) return yield* accountProblem();
    const evidence = packageDetail ? yield* packages.verify(packageDetail) : undefined;
    return yield* (yield* releases())
      .publish({
        repository,
        account,
        version,
        head,
        body,
        ...(evidence ? { asset: { file: evidence.file, sha256: evidence.sha256 } } : {}),
      })
      .pipe(
        Effect.mapError((error) =>
          error === "account"
            ? accountProblem()
            : new WorkflowInputError({
                problem:
                  error === "tag"
                    ? "GitHub did not confirm an unused tag. Check the release before retrying."
                    : "GitHub did not confirm publication. Check for an existing draft, file or release before retrying.",
              }),
        ),
      );
  });

  const openWebsitePr = Effect.fn("ProjectRelease.openWebsitePr")(function* (
    plan: ReleasePlan,
    patch: string,
  ) {
    const { version, head, repository, account, changelog } = plan;
    if (!repository || !account) return yield* accountProblem();
    yield* verifyTarget(plan);
    if ((yield* website(plan)) !== patch) {
      return yield* new WorkflowInputError({
        problem: "The website patch changed. Prepare a new release.",
      });
    }
    return yield* (yield* releases())
      .website({ repository, account, version, head, body: changelog })
      .pipe(
        Effect.mapError((error) =>
          error === "account"
            ? accountProblem()
            : new WorkflowInputError({
                problem:
                  "GitHub did not confirm the website PR. Check the default branch, release-notes branch and existing PRs before retrying.",
              }),
        ),
      );
  });
  return {
    workspace,
    target,
    plan,
    readiness,
    installer: packages.build,
    launch,
    website,
    verify,
    publish,
    openWebsitePr,
  };
});
