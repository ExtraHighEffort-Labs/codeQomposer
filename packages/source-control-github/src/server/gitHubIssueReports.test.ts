import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { VcsProcessExitError } from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";

import { driver } from "./driver.ts";

const ISSUES = "https://api.github.com/repos/ExtraHighEffort-Labs/codeQomposer/issues";
const report = {
  reportId: "report-1",
  account: "kai",
  title: 'It said "no" & `rm -rf $HOME` 🚲',
  body: "First line\n\n- `code` \\ $(whoami) 'quoted' \"double\"\n@someone <b>é漢字</b>\n",
};

interface Issue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
}

/** The real GitHub driver over a fake `gh` and a fake API that keeps the issues it is sent. */
const setup = Effect.fn(function* (options?: {
  readonly signedOut?: boolean;
  /** Answers a create in place of the API, after the issue was stored when `stored`. */
  readonly onCreate?: (
    attempt: number,
  ) => { readonly status: number; readonly stored: boolean } | undefined;
  readonly beforeCreateAnswer?: Effect.Effect<void>;
}) {
  const state = { login: "kai" };
  const issues: Array<Issue> = [];
  const creates: Array<{ readonly url: string; readonly body: unknown }> = [];
  const host = TestSourceControlHost.layer({
    process: {
      run: (input) =>
        input.args[0] === "auth" && !options?.signedOut
          ? Effect.succeed(TestSourceControlHost.processOutput("placeholder\n"))
          : input.args[0] === "auth"
            ? Effect.fail(
                new VcsProcessExitError({
                  operation: input.operation,
                  command: input.command,
                  cwd: input.cwd,
                  exitCode: 1,
                  detail: "no oauth token",
                }),
              )
            : Effect.succeed(TestSourceControlHost.processOutput("\n")),
    },
  });
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.gen(function* () {
        const answer = (body: unknown, status = 200) =>
          HttpClientResponse.fromWeb(request, Response.json(body, { status }));
        expect(request.headers.authorization).toBe("Bearer placeholder");
        if (url.href === "https://api.github.com/user") return answer({ login: state.login });
        const target = url.origin + url.pathname;
        expect(target).toBe(ISSUES);
        if (request.method === "GET") {
          expect(url.searchParams.get("creator")).toBe(state.login);
          return answer(issues);
        }
        const sent =
          request.body._tag === "Uint8Array"
            ? JSON.parse(new TextDecoder().decode(request.body.body))
            : undefined;
        creates.push({ url: target, body: sent });
        const override = options?.onCreate?.(creates.length);
        const issue = { number: 40 + creates.length, ...sent };
        if (override?.stored !== false) issues.unshift(issue);
        yield* options?.beforeCreateAnswer ?? Effect.void;
        return override === undefined
          ? answer(issue, 201)
          : answer({ message: "Fake refusal" }, override.status);
      }),
    ),
  );
  const instance = yield* driver.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        // Reading any remote or checkout dies here, so none can pick the destination.
        host,
        http,
        NodeServices.layer,
        NodeCrypto.layer,
        SourceControlRateLimit.layer,
        FeatureFlags.layerTest(),
      ),
    ),
    Effect.provideService(HostProcess.Environment, {
      GH_REPO: "someone/private",
      GH_HOST: "git.example.test",
    }),
  );
  return { reports: instance.issueReports!, state, issues, creates };
});

describe("issue reports", () => {
  it.effect("posts the exact text to codeQomposer's repository, once per report", () =>
    Effect.gen(function* () {
      const { reports, creates } = yield* setup();
      expect(yield* reports.account).toBe("kai");
      const results = yield* Effect.all([reports.submit(report), reports.submit(report)], {
        concurrency: "unbounded",
      });
      const url = "https://github.com/ExtraHighEffort-Labs/codeQomposer/issues/41";
      expect(results).toEqual([{ url }, { url }]);
      expect(creates).toEqual([{ url: ISSUES, body: { title: report.title, body: report.body } }]);

      const edited = yield* Effect.flip(reports.submit({ ...report, body: "Reworded" }));
      expect(edited).toMatchObject({ reason: "already-posted", url });
      expect(creates).toHaveLength(1);
    }),
  );

  it.effect("posts nothing signed out or as another account than the preview named", () =>
    Effect.gen(function* () {
      const signedOut = yield* setup({ signedOut: true });
      expect(yield* signedOut.reports.account).toBeNull();
      expect((yield* Effect.flip(signedOut.reports.submit(report))).reason).toBe("signed-out");

      const changed = yield* setup();
      changed.state.login = "work-account";
      expect((yield* Effect.flip(changed.reports.submit(report))).reason).toBe("account-changed");
      expect([...signedOut.creates, ...changed.creates]).toEqual([]);
    }),
  );

  it.effect.each([
    { status: 502, stored: true, reason: "unconfirmed", creates: 1 },
    { status: 422, stored: false, reason: "failed", creates: 2 },
    { status: 403, stored: false, reason: "refused", creates: 2 },
  ])("retries after a $status without a second issue", ({ status, stored, reason, creates }) =>
    Effect.gen(function* () {
      const fake = yield* setup({
        onCreate: (attempt) => (attempt === 1 ? { status, stored } : undefined),
      });
      expect((yield* Effect.flip(fake.reports.submit(report))).reason).toBe(reason);
      expect(yield* fake.reports.submit(report)).toEqual({
        url: `https://github.com/ExtraHighEffort-Labs/codeQomposer/issues/${40 + creates}`,
      });
      expect(fake.creates).toHaveLength(creates);
    }),
  );

  it.effect("finds a lost post again after the report was reworded", () =>
    Effect.gen(function* () {
      const { reports, creates } = yield* setup({
        onCreate: () => ({ status: 504, stored: true }),
      });
      expect((yield* Effect.flip(reports.submit(report))).reason).toBe("unconfirmed");
      const reworded = yield* Effect.flip(reports.submit({ ...report, body: "Reworded" }));
      expect(reworded.reason).toBe("already-posted");
      expect(reworded.url).toMatch(/\/issues\/41$/);
      expect(creates).toHaveLength(1);
    }),
  );

  it.effect("finds a report already posted through GitHub's own form", () =>
    Effect.gen(function* () {
      const { reports, issues, creates } = yield* setup();
      issues.push({ number: 12, title: report.title, body: `### Report\r\n\r\n${report.body}` });
      expect((yield* reports.submit(report)).url).toMatch(/\/issues\/12$/);
      expect(creates).toEqual([]);
    }),
  );

  it.effect("finishes a post whose client dropped, and hands its link to the retry", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const { reports, creates } = yield* setup({
        beforeCreateAnswer: Deferred.succeed(reached, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        ),
      });
      const dropped = yield* Effect.forkChild(reports.submit(report));
      yield* Deferred.await(reached);
      yield* Fiber.interrupt(dropped);
      yield* Deferred.succeed(release, undefined);
      expect((yield* reports.submit(report)).url).toMatch(/\/issues\/41$/);
      expect(creates).toHaveLength(1);
    }),
  );
});
