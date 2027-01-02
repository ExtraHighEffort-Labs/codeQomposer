// oxlint-disable effecttsgo/node-builtin-import -- Effect's symlink cannot make a Windows junction.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type DesignEditAction,
  type DesignError,
  type DesignFileName,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as DesignStore from "../../testkit/DesignStore.ts";
import {
  makeMessage,
  makeRun,
  messageUpdatedEvent,
  runEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { DesignSandbox } from "./DesignSandbox.ts";
import { makeInspectWorkspace } from "./designInspection.ts";

const threadId = ThreadId.make("thread-design");
const PAGE = '<!doctype html>\n<p data-od-id="p-1">One</p>';

const layerTest = Layer.merge(DesignStore.layer, WorktreeSetupTracker.layer).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-design-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const scenario = <A, E, R>(test: Effect.Effect<A, E, R>) =>
  DesignStore.putThread(threadId).pipe(
    Effect.andThen(test),
    Effect.scoped,
    Effect.provide(layerTest),
  );

const contentOf = Effect.fn("test.contentOf")(function* (file: DesignFileName) {
  return (yield* (yield* DesignSandbox).read({ threadId, file })).content;
});
const editNow = Effect.fn("test.editNow")(function* (action: DesignEditAction) {
  const sandbox = yield* DesignSandbox;
  const { revision } = yield* sandbox.state(threadId);
  return yield* sandbox.edit({ threadId, expectedRevision: revision, action });
});
const reasonOf = <A, E extends { readonly reason: string }, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(Effect.map((error) => error.reason));

describe("DesignSandbox", () => {
  it.effect("refuses unsafe Git filters and bounds read-only workspace results", () =>
    Effect.gen(function* () {
      const cwd = process.cwd();
      let filters = "filter.lfs.other.process\0";
      let statuses = 0;
      const inspect = yield* makeInspectWorkspace.pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          run: ({ args, env, command, shell, cwd: actual }) => {
            expect(actual).toBe(cwd);
            expect(command).toBe("git");
            expect(shell).toBe(false);
            expect(env?.GIT_WORK_TREE).toBe(cwd);
            expect(env?.GIT_OPTIONAL_LOCKS).toBe("0");
            expect(args).toContain("core.fsmonitor=false");
            expect(args).toContain("core.hooksPath=/dev/null");
            expect(args).toContain("--no-pager");
            let stdout = filters;
            if (args.includes("status")) {
              statuses++;
              stdout = "## main\n" + "?? file\n".repeat(200);
              expect(args).toContain("filter.lfs.process=");
              expect(args).toContain("--ignore-submodules=all");
            } else if (args.includes("log")) {
              stdout = "New design\nInitial version\n";
              expect(args).toContain("--format=%s");
              expect(args).toContain("--no-show-signature");
              expect(args).toContain("--no-patch");
            }
            return Effect.succeed({
              exitCode: ChildProcessSpawner.ExitCode(0),
              stdout,
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            });
          },
        }),
      );
      expect(yield* reasonOf(inspect(cwd, "git_status"))).toBe("unsupported");
      filters = "hook.sample.command\0";
      expect(yield* reasonOf(inspect(cwd, "git_log"))).toBe("unsupported");
      expect(statuses).toBe(0);
      filters = "filter.lfs.process\0filter.lfs.clean\0";
      const result = yield* inspect(cwd, "git_status");
      expect(statuses).toBe(1);
      expect(result.truncated).toBe(true);
      expect(result.lines).toHaveLength(100);
      expect(result.lines[0]).toBe("## main");
      expect((yield* inspect(cwd, "git_log")).lines).toEqual(["New design", "Initial version"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps a writer from replacing a file it has not seen", () =>
    scenario(
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const file = "index.html" as const;
        expect(yield* sandbox.state(threadId)).toMatchObject({ revision: 0, files: [] });
        expect(yield* sandbox.write({ threadId, file, content: "<p>One</p>" })).toMatchObject({
          revision: 1,
          files: [{ file, bytes: PAGE.length }],
        });
        expect(yield* contentOf(file)).toBe(PAGE);

        expect(yield* reasonOf(sandbox.write({ threadId, file, content: "<p>Two</p>" }))).toBe(
          "conflict",
        );
        expect(
          yield* reasonOf(
            sandbox.write({ threadId, file, content: "<p>Two</p>", expectedRevision: 0 }),
          ),
        ).toBe("conflict");
        const edits = [{ oldText: "One", newText: "$&Two" }];
        expect(
          yield* reasonOf(sandbox.replace({ threadId, file, expectedRevision: 0, edits })),
        ).toBe("conflict");
        for (const oldText of ["p", "nowhere", ""]) {
          expect(
            yield* reasonOf(
              sandbox.replace({
                threadId,
                file,
                expectedRevision: 1,
                edits: [...edits, { oldText, newText: "x" }],
              }),
            ),
          ).toBe("invalid");
        }
        expect(yield* contentOf(file)).toBe(PAGE);
        yield* sandbox.replace({ threadId, file, expectedRevision: 1, edits });
        expect(yield* contentOf(file)).toBe(PAGE.replace("One", () => "$&Two"));
        // Quoted as the agent wrote it, without the id the store added, which stays on its element.
        const again = [{ oldText: "<p>$&Two</p>", newText: "<p>Zero</p><p>$&Two</p>" }];
        yield* sandbox.replace({ threadId, file, expectedRevision: 2, edits: again });
        const both = yield* contentOf(file);
        expect(both).toContain('<p data-od-id="p-2">Zero</p><p data-od-id="p-1">$&Two</p>');
        yield* editNow({ _tag: "move", designId: "p-1", place: "before", targetId: "p-2" });
        expect(yield* contentOf(file)).toMatch(/Two<\/p>\s*<p data-od-id="p-2">Zero<\/p>/);
        yield* editNow({ _tag: "undo" });
        expect(yield* contentOf(file)).toBe(both);
        expect(
          yield* reasonOf(
            sandbox.write({ threadId, file: "DESIGN.md", content: "x".repeat(256_001) }),
          ),
        ).toBe("too-large");
      }),
    ),
  );

  it.effect("undoes and redoes edits, a discard and a restore, always at a new revision", () =>
    scenario(
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        yield* sandbox.write({ threadId, file: "index.html", content: "<p>One</p>" });
        const save = (expectedRevision: number) =>
          sandbox.saveSnapshot({
            threadId,
            expectedRevision,
            appearance: "light",
            createdBy: "user",
            runId: null,
          });
        const { id } = yield* save(1);
        expect((yield* save(1)).id).toBe(id);
        yield* editNow({ _tag: "set-text", designId: "p-1", text: "Two" });
        const two = PAGE.replace("One", "Two");

        expect(yield* editNow({ _tag: "undo" })).toMatchObject({ revision: 3, canRedo: true });
        expect(yield* contentOf("index.html")).toBe(PAGE);
        expect(yield* editNow({ _tag: "redo" })).toMatchObject({ revision: 4, canRedo: false });
        expect(yield* contentOf("index.html")).toBe(two);

        expect(yield* editNow({ _tag: "discard" })).toMatchObject({ files: [], revision: 5 });
        expect((yield* sandbox.state(threadId)).snapshots).toHaveLength(1);
        yield* editNow({ _tag: "undo" });
        expect(yield* contentOf("index.html")).toBe(two);
        yield* editNow({ _tag: "restore", snapshotId: id });
        expect(yield* contentOf("index.html")).toBe(PAGE);
        yield* editNow({ _tag: "set-text", designId: "p-1", text: "Three" });
        expect((yield* save((yield* sandbox.state(threadId)).revision)).number).toBe(2);

        for (let index = 0; index < 60; index += 1) {
          yield* editNow({ _tag: "set-text", designId: "p-1", text: `Edit ${index}` });
        }
        let undone = 0;
        while ((yield* sandbox.state(threadId)).canUndo) {
          yield* editNow({ _tag: "undo" });
          undone += 1;
        }
        expect(undone).toBe(50);
        expect(yield* contentOf("index.html")).toContain("Edit 9<");
        expect(yield* reasonOf(editNow({ _tag: "undo" }))).toBe("invalid");
        const { content } = yield* sandbox.read({ threadId, file: "index.html", snapshotId: id });
        expect(content).toBe(PAGE);
      }),
    ),
  );

  it.effect(
    "edits saved designs without reusing numbers or changing the draft and its history",
    () =>
      scenario(
        Effect.gen(function* () {
          const sandbox = yield* DesignSandbox;
          const file = "index.html";
          const content = "<title>Cedar dashboard</title><h1>Orders &amp; <em>returns</em></h1>";
          yield* sandbox.write({ threadId, file, content });
          const save = (expectedRevision: number, name?: string) =>
            sandbox.saveSnapshot({
              threadId,
              expectedRevision,
              appearance: "light",
              createdBy: "user",
              runId: null,
              ...(name === undefined ? {} : { name }),
            });
          const first = yield* save(1);
          expect(first.name).toBe("Orders & returns");
          const second = yield* save(1, "Wide layout");
          expect(second.name).toBe("Wide layout");
          // A pre-deletion manifest has neither generated names nor a saved counter.
          const fs = yield* FileSystem.FileSystem;
          const root = `${(yield* ServerConfig.ServerConfig).stateDir}/design-sandboxes`;
          const [folder] = yield* fs.readDirectory(root);
          const manifest = `${root}/${folder}/state.json`;
          const legacy = JSON.parse(yield* fs.readFileString(manifest)) as {
            lastSnapshotNumber?: number;
            snapshots: Array<{ name?: string }>;
          };
          delete legacy.lastSnapshotNumber;
          delete legacy.snapshots[0]!.name;
          yield* fs.writeFileString(manifest, JSON.stringify(legacy));
          yield* editNow({ _tag: "discard" });
          expect((yield* sandbox.state(threadId)).snapshots).toEqual([first, second]);
          yield* editNow({ _tag: "undo" });
          const renamed = yield* editNow({
            _tag: "rename-snapshot",
            snapshotId: first.id,
            name: "Compact layout",
          });
          expect(renamed).toMatchObject({
            revision: 4,
            draftRevision: 1,
            canRedo: true,
            snapshots: [{ ...first, name: "Compact layout" }, second],
          });
          const action = { _tag: "delete-snapshot", snapshotId: second.id } as const;
          expect(yield* reasonOf(sandbox.edit({ threadId, expectedRevision: 3, action }))).toBe(
            "conflict",
          );
          expect(yield* editNow(action)).toMatchObject({
            revision: 5,
            draftRevision: 1,
            canRedo: true,
          });
          expect(yield* reasonOf(editNow(action))).toBe("not-found");
          expect(yield* reasonOf(sandbox.read({ threadId, file, snapshotId: second.id }))).toBe(
            "not-found",
          );
          expect(yield* fs.readDirectory(`${root}/${folder}/snapshots`)).toEqual([first.id]);
          const third = yield* save(5, "Split view");
          expect(third.number).toBe(3);
          yield* editNow({ _tag: "delete-snapshot", snapshotId: first.id });
          yield* editNow({ _tag: "delete-snapshot", snapshotId: third.id });
          expect((yield* save(7)).number).toBe(4);
          expect(yield* contentOf(file)).toContain("Orders");
          expect((yield* editNow({ _tag: "redo" })).files).toEqual([]);
        }),
      ),
  );

  it.effect("updates a run's own version in place until the user has a hand in it", () =>
    scenario(
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const fs = yield* FileSystem.FileSystem;
        const file = "index.html";
        const run = RunId.make("run-1");
        const request = { threadId, appearance: "light", createdBy: "agent" } as const;
        let pages = 0;
        const save = Effect.fn("test.save")(function* (
          options: { readonly name?: string; readonly newVersion?: boolean } = {},
          runId: RunId | null = run,
        ) {
          yield* TestClock.adjust("1 second");
          pages += 1;
          const { revision } = yield* sandbox.state(threadId);
          const { revision: expectedRevision } = yield* sandbox.write({
            threadId,
            file,
            expectedRevision: revision,
            content: `<h1>Page ${pages}</h1>`,
          });
          return yield* sandbox.saveSnapshot({ ...request, expectedRevision, runId, ...options });
        });
        const pageOf = (snapshotId: string) =>
          sandbox.read({ threadId, file, snapshotId }).pipe(Effect.map(({ content }) => content));
        const versions = sandbox
          .state(threadId)
          .pipe(
            Effect.map(({ snapshots }) =>
              snapshots.map(({ number, name }) => `D${number} ${name}`),
            ),
          );

        const draft = yield* save({ name: "Spend" });
        const fixed = yield* save({ name: "Spend, fixed" });
        expect(yield* versions).toEqual(["D1 Spend, fixed"]);
        expect(yield* pageOf(fixed.id)).toContain("Page 2");
        // Clients keep what they loaded for an ID, so other files need another one.
        expect(fixed.id).not.toBe(draft.id);
        expect(yield* reasonOf(pageOf(draft.id))).toBe("not-found");
        const root = `${(yield* ServerConfig.ServerConfig).stateDir}/design-sandboxes`;
        const [folder] = yield* fs.readDirectory(root);
        expect(yield* fs.readDirectory(`${root}/${folder}/snapshots`)).toEqual([fixed.id]);

        // Another direction keeps the one before it, and is then the one a fix updates.
        yield* save({ newVersion: true });
        yield* save();
        expect(yield* versions).toEqual(["D1 Spend, fixed", "D2 Page 4"]);
        yield* save({}, RunId.make("run-2"));
        yield* save({}, null);
        yield* save({}, null);
        expect((yield* versions).slice(2)).toEqual(["D3 Page 5", "D4 Page 6", "D5 Page 7"]);

        const say = (createdBy: "user" | "agent") =>
          Effect.gen(function* () {
            yield* TestClock.adjust("1 second");
            const id = MessageId.make(`message-${pages}`);
            const message = makeMessage(threadId, id, yield* DateTime.now, {
              role: "user",
              createdBy,
              runId: run,
            });
            yield* store.apply(messageUpdatedEvent(`event-${id}`, message)).pipe(Effect.orDie);
          });
        yield* save({}, run);
        yield* say("agent");
        expect((yield* save()).number, "a server's note is no reply").toBe(6);

        const hands: Record<string, (snapshotId: string) => Effect.Effect<unknown, DesignError>> = {
          "renames it": (snapshotId) =>
            editNow({ _tag: "rename-snapshot", snapshotId, name: "Mine" }).pipe(
              Effect.provideService(DesignSandbox, sandbox),
            ),
          "edits the draft": () =>
            editNow({ _tag: "undo" }).pipe(Effect.provideService(DesignSandbox, sandbox)),
          "saves it as it is": () =>
            sandbox.state(threadId).pipe(
              Effect.flatMap(({ revision: expectedRevision }) =>
                sandbox.saveSnapshot({
                  ...request,
                  expectedRevision,
                  createdBy: "user",
                  runId: null,
                }),
              ),
            ),
          "builds it": (snapshotId) => sandbox.setReference({ threadId, snapshotId }),
          "sends it to a teammate": (snapshotId) =>
            sandbox.ensureKnowledgeNote({
              projectId: DesignStore.designProjectId,
              threadId,
              snapshotId,
            }),
          "answers it": () => say("user"),
        };
        for (const [hand, touch] of Object.entries(hands)) {
          const seen = yield* save();
          const page = yield* pageOf(seen.id);
          yield* touch(seen.id);
          expect((yield* save()).number, hand).toBe(seen.number + 1);
          expect(yield* pageOf(seen.id), hand).toBe(page);
        }
      }),
    ),
  );

  it.effect("answers the version that already holds a run's page, and overwrites no other", () =>
    scenario(
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const save = Effect.fn("test.save")(function* (
          page: string,
          name: string,
          options: { readonly runId?: string; readonly newVersion?: boolean } = {},
        ) {
          const { runId = "run-1", ...rest } = options;
          const { revision } = yield* sandbox.state(threadId);
          const { revision: expectedRevision } = yield* sandbox.write({
            threadId,
            file: "index.html",
            expectedRevision: revision,
            content: `<h1>${page}</h1>`,
          });
          return yield* sandbox.saveSnapshot({
            threadId,
            expectedRevision,
            appearance: "light",
            createdBy: "agent",
            runId: RunId.make(runId),
            name,
            ...rest,
          });
        });
        const versions = sandbox
          .state(threadId)
          .pipe(
            Effect.map(({ snapshots }) =>
              snapshots.map(({ number, name }) => `D${number} ${name}`),
            ),
          );
        const calm = yield* save("Calm", "Calm");
        const named = yield* save("Calm", "Calm list", { newVersion: true });
        expect(named, "the same page is no other direction").toEqual({
          ...calm,
          name: "Calm list",
        });
        yield* save("Bold", "Bold grid", { newVersion: true });

        // Back to the first direction, unchanged and then fixed: neither costs the second one.
        expect(yield* save("Calm", "Calm again")).toEqual(named);
        expect(yield* versions).toEqual(["D1 Calm list", "D2 Bold grid"]);
        yield* save("Calm, fixed", "Calm fixed");
        expect(yield* versions).toEqual(["D1 Calm list", "D2 Bold grid", "D3 Calm fixed"]);

        // A later turn that changes nothing adds nothing and renames nothing.
        const later = yield* save("Calm, fixed", "Final", { runId: "run-2" });
        expect(later).toMatchObject({ number: 3, name: "Calm fixed" });
        expect(yield* versions).toHaveLength(3);
      }),
    ),
  );

  it.effect("protects the latest completed build, pending builds and current reference", () =>
    scenario(
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        yield* sandbox.write({ threadId, file: "index.html", content: PAGE });
        const now = yield* DateTime.now;
        const ids: string[] = [];
        for (const status of ["completed", "completed", "waiting", "queued"] as const) {
          const { id } = yield* sandbox.saveSnapshot({
            threadId,
            expectedRevision: 1,
            name: `Layout ${ids.length}`,
            appearance: "light",
            createdBy: "user",
            runId: null,
          });
          ids.push(id);
          const run = makeRun(threadId, RunId.make(id), now, {
            ordinal: ids.length,
            status,
            design: { mode: "code", referenceSnapshotId: id },
          });
          yield* store.apply(runEvent(`event-${id}`, "run.created", run));
        }
        const remove = (snapshotId: string) => editNow({ _tag: "delete-snapshot", snapshotId });
        yield* sandbox.setReference({ threadId, snapshotId: ids[0]! });
        for (const id of ids) expect(yield* reasonOf(remove(id))).toBe("conflict");
        yield* sandbox.setReference({ threadId, snapshotId: ids[3]! });
        expect((yield* remove(ids[0]!)).snapshots.map(({ number }) => number)).toEqual([2, 3, 4]);
      }),
    ),
  );

  it.effect("gives another chat the exact saved design, which outlives the original", () =>
    scenario(
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const fs = yield* FileSystem.FileSystem;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const builder = ThreadId.make("thread-builder");
        const stranger = ThreadId.make("thread-stranger");
        yield* DesignStore.putThread(builder);
        yield* DesignStore.putThread(stranger, { projectId: ProjectId.make("project-other") });
        const save = (id: ThreadId, expectedRevision: number) =>
          sandbox.saveSnapshot({
            threadId: id,
            expectedRevision,
            appearance: "dark",
            createdBy: "agent",
            runId: RunId.make("run-design"),
          });
        yield* sandbox.write({ threadId, file: "index.html", content: PAGE });
        yield* sandbox.write({
          threadId,
          file: "tokens.css",
          expectedRevision: 1,
          content: ":root { --ink: #123; }",
        });
        const approved = yield* save(threadId, 2);
        // The bytes on disk are what was approved, even where reading them would add ids.
        const root = `${stateDir}/design-sandboxes`;
        const [folder] = yield* fs.readDirectory(root);
        const raw = "<!doctype html>\n<p>Approved</p>";
        yield* fs.writeFileString(`${root}/${folder}/snapshots/${approved.id}/index.html`, raw);
        yield* sandbox.write({
          threadId,
          file: "index.html",
          expectedRevision: 2,
          content: '<p data-od-id="p-1">A later draft</p>',
        });

        // The receiving chat already has a D1 of its own.
        yield* sandbox.write({ threadId: builder, file: "index.html", content: PAGE });
        yield* save(builder, 1);
        const input = {
          sourceThreadId: threadId,
          targetThreadId: builder,
          snapshotId: approved.id,
        };
        const copy = yield* sandbox.copySnapshot(input);
        expect(copy).toEqual({
          ...approved,
          number: 2,
          runId: null,
          source: { threadId, number: 1, name: approved.name },
        });
        expect(yield* sandbox.copySnapshot(input)).toEqual(copy);
        // Sent again, it takes the original's new name, until the receiving chat picks its own.
        const rename = (id: ThreadId, name: string) =>
          Effect.gen(function* () {
            const { revision } = yield* sandbox.state(id);
            yield* sandbox.edit({
              threadId: id,
              expectedRevision: revision,
              action: { _tag: "rename-snapshot", snapshotId: approved.id, name },
            });
          });
        yield* rename(threadId, "Inbox");
        expect(yield* sandbox.copySnapshot(input)).toMatchObject({ name: "Inbox", number: 2 });
        yield* rename(builder, "Mine");
        yield* rename(threadId, "Inbox, final");
        expect(yield* sandbox.copySnapshot(input)).toMatchObject({ name: "Mine", number: 2 });
        const other = (yield* fs.readDirectory(root)).find((name) => name !== folder);
        expect(
          yield* fs.readFileString(`${root}/${other}/snapshots/${approved.id}/index.html`),
        ).toBe(raw);
        expect(yield* reasonOf(sandbox.copySnapshot({ ...input, targetThreadId: stranger }))).toBe(
          "unsupported",
        );

        yield* editNow({ _tag: "delete-snapshot", snapshotId: approved.id });
        const again = { ...input, targetThreadId: ThreadId.make("thread-late") };
        yield* DesignStore.putThread(again.targetThreadId);
        expect(yield* reasonOf(sandbox.copySnapshot(again))).toBe("not-found");
        yield* sandbox.setReference({ threadId: builder, snapshotId: approved.id });
        const tokens = { threadId: builder, file: "tokens.css", snapshotId: approved.id } as const;
        expect((yield* sandbox.read(tokens)).content).toContain("--ink: #123");
      }),
    ),
  );

  it.effect("fills an empty design from each starter and never replaces one that has files", () =>
    scenario(
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const styled = yield* sandbox.requestOpen({ threadId, style: "dashboard" });
        expect(styled.files.map(({ file }) => file)).toEqual(["DESIGN.md", "tokens.css"]);
        yield* editNow({ _tag: "discard" });
        for (const starter of ["default", "warm-editorial", "minimal-saas", "dashboard"] as const) {
          const started = yield* editNow({ _tag: "start", starter });
          expect(started.files.map(({ file }) => file).toSorted()).toEqual([
            "DESIGN.md",
            "index.html",
            "tokens.css",
          ]);
          const accent = started.tokens.find((token) => token.name === "--accent");
          expect(accent?.kind).toBe("color");
          expect((yield* contentOf("DESIGN.md")).toLowerCase()).toContain(accent?.value);
          expect(started.findings.filter(({ severity }) => severity === "error")).toEqual([]);
        }
        expect(yield* reasonOf(sandbox.requestOpen({ threadId, starter: "default" }))).toBe(
          "invalid",
        );
        const first = yield* sandbox.requestOpen({ threadId });
        const second = yield* sandbox.requestOpen({ threadId });
        expect(second.revision).toBe(first.revision);
        expect(second.openRequestId).not.toBe(first.openRequestId);
      }),
    ),
  );

  it.effect("streams the current design and then its changes, not another conversation's", () =>
    scenario(
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const other = ThreadId.make("thread-other");
        yield* DesignStore.putThread(other);
        const states = yield* sandbox.changes(threadId).pipe(
          Stream.tap((state) =>
            state.revision > 0
              ? Effect.void
              : sandbox
                  .write({ threadId: other, file: "DESIGN.md", content: "other" })
                  .pipe(
                    Effect.andThen(sandbox.write({ threadId, file: "DESIGN.md", content: "ours" })),
                  ),
          ),
          Stream.take(2),
          Stream.runCollect,
        );
        expect(states.map(({ threadId: id, revision }) => [id, revision])).toEqual([
          [threadId, 0],
          [threadId, 1],
        ]);
      }),
    ),
  );

  it.effect("removes a deleted conversation's files, and refuses to write them again", () =>
    scenario(
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const fileSystem = yield* FileSystem.FileSystem;
        const sql = yield* SqlClient.SqlClient;
        const root = `${(yield* ServerConfig.ServerConfig).stateDir}/design-sandboxes`;
        const swept = ThreadId.make("thread-swept");
        const unknown = ThreadId.make("thread-unknown");
        yield* DesignStore.putThread(swept);
        yield* DesignStore.putThread(unknown);
        for (const id of [threadId, swept, unknown]) {
          yield* sandbox.write({ threadId: id, file: "DESIGN.md", content: "rules" });
        }
        yield* DesignStore.putThread(threadId, { deleted: true });
        yield* sandbox.remove(threadId);
        expect(yield* fileSystem.readDirectory(root)).toHaveLength(2);
        expect(
          yield* reasonOf(sandbox.write({ threadId, file: "DESIGN.md", content: "rules" })),
        ).toBe("not-found");
        expect(yield* reasonOf(sandbox.read({ threadId, file: "DESIGN.md" }))).toBe("not-found");

        yield* DesignStore.putThread(swept, { deleted: true });
        // As after a restore from an older database, which may bring the conversation back.
        yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ${unknown}`;
        yield* sandbox.sweep;
        expect(yield* fileSystem.readDirectory(root)).toHaveLength(1);
        expect((yield* sandbox.state(unknown)).revision).toBe(1);
      }),
    ),
  );
});

describe("DesignSandbox project style", () => {
  const TOKENS = ":root{--accent:#123456}";
  const inProject = <A, E, R>(test: (repo: string, outside: string) => Effect.Effect<A, E, R>) =>
    scenario(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-design-style-" });
        const repo = path.join(base, "repo");
        const outside = path.join(base, "outside");
        yield* fileSystem.makeDirectory(repo);
        yield* fileSystem.makeDirectory(outside);
        yield* fileSystem.writeFileString(path.join(repo, "tokens.css"), TOKENS);
        yield* DesignStore.putThread(threadId, { worktreePath: repo });
        return yield* test(repo, outside);
      }),
    );

  it.effect("loads into an untouched design once, and clearing it lasts", () =>
    inProject((repo) =>
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.writeFileString(`${repo}/DESIGN.md`, "# Ours\r\n");
        yield* Effect.all([sandbox.state(threadId), sandbox.state(threadId)], {
          concurrency: "unbounded",
        });
        expect(yield* sandbox.state(threadId)).toMatchObject({ revision: 1, canUndo: true });
        expect(yield* contentOf("DESIGN.md")).toBe("# Ours\r\n");

        yield* fileSystem.writeFileString(`${repo}/tokens.css`, ":root{--accent:red}");
        yield* sandbox.state(threadId);
        expect(yield* contentOf("tokens.css")).toBe(TOKENS);
        expect(yield* editNow({ _tag: "undo" })).toMatchObject({ files: [] });
        expect(yield* sandbox.state(threadId)).toMatchObject({ revision: 2, files: [] });
        expect(yield* editNow({ _tag: "redo" })).toMatchObject({ revision: 3 });
        yield* editNow({ _tag: "discard" });
        expect(yield* sandbox.state(threadId)).toMatchObject({ revision: 4, files: [] });
      }),
    ),
  );

  it.effect("waits for the worktree a new conversation asked for", () =>
    inProject((repo, project) =>
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const fileSystem = yield* FileSystem.FileSystem;
        const sql = yield* SqlClient.SqlClient;
        // The project's own folder is on another branch, with another look.
        yield* fileSystem.writeFileString(`${project}/tokens.css`, ":root{--accent:red}");
        yield* sql`UPDATE projection_projects SET workspace_root = ${project}`;
        yield* DesignStore.putThread(threadId);
        const now = yield* DateTime.now;
        const run = makeRun(threadId, RunId.make("run-first"), now, {
          status: "preparing",
          startedAt: null,
          workspacePreparation: { type: "worktree", baseRef: "main" },
        });
        yield* store.apply(runEvent("event-run", "run.created", run));
        yield* tracker.begin({
          threadId,
          branch: null,
          baseRef: "main",
          stages: ["agent"],
          fiber: null,
        });
        expect(yield* reasonOf(sandbox.inspect(threadId, "list_root"))).toBe("unsupported");
        yield* fileSystem.writeFileString(`${repo}/worktree-only`, "");

        // The first state comes before the worktree, and the next once it is there.
        const states = yield* sandbox.changes(threadId).pipe(
          Stream.tap(({ revision }) =>
            revision > 0
              ? Effect.void
              : DesignStore.putThread(threadId, { worktreePath: repo }).pipe(
                  Effect.andThen(tracker.stageStatus(threadId, "agent", "done")),
                ),
          ),
          Stream.take(2),
          Stream.runCollect,
        );
        expect(states.map(({ revision, files }) => [revision, files.length])).toEqual([
          [0, 0],
          [1, 1],
        ]);
        expect(yield* contentOf("tokens.css")).toBe(TOKENS);
        expect(yield* sandbox.inspect(threadId, "list_root")).toEqual({
          operation: "list_root",
          lines: ["tokens.css", "worktree-only"],
          truncated: false,
        });
      }),
    ),
  );

  it.effect("never joins or replaces a draft", () =>
    inProject(() =>
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        yield* sandbox.write({ threadId, file: "DESIGN.md", content: "mine" });
        const state = yield* sandbox.state(threadId);
        expect(state).toMatchObject({ revision: 1, files: [{ file: "DESIGN.md" }] });
        expect(state.files).toHaveLength(1);
      }),
    ),
  );

  it.effect(
    "a starter adds its page to the project's style, unless its own look is asked for",
    () =>
      inProject(() =>
        Effect.gen(function* () {
          const sandbox = yield* DesignSandbox;
          const styled = yield* sandbox.requestOpen({ threadId, style: "dashboard" });
          expect(styled.files.map(({ file }) => file)).toEqual(["tokens.css"]);
          const opened = yield* sandbox.requestOpen({ threadId, starter: "dashboard" });
          expect(opened.files.map(({ file }) => file)).toEqual(["index.html", "tokens.css"]);
          expect(yield* contentOf("tokens.css")).toBe(TOKENS);
          yield* editNow({ _tag: "undo" });
          yield* editNow({ _tag: "start", starter: "default" });
          expect(yield* contentOf("tokens.css")).toBe(TOKENS);
          yield* editNow({ _tag: "undo" });
          yield* sandbox.requestOpen({ threadId, starter: "dashboard", replaceStyle: true });
          expect(yield* contentOf("DESIGN.md")).toContain("# Dashboard");
          expect(yield* contentOf("tokens.css")).not.toBe(TOKENS);
          yield* editNow({ _tag: "undo" });
          yield* editNow({ _tag: "start", starter: "dashboard", replaceStyle: true });
          expect(yield* contentOf("DESIGN.md")).toContain("# Dashboard");
          const undone = yield* editNow({ _tag: "undo" });
          expect(undone.files.map(({ file }) => file)).not.toContain("index.html");
          expect(yield* contentOf("tokens.css")).toBe(TOKENS);
        }),
      ),
  );

  it.effect("leaves out a linked, oversized or unreadable file and keeps the other", () =>
    inProject((repo, outside) =>
      Effect.gen(function* () {
        const sandbox = yield* DesignSandbox;
        const fileSystem = yield* FileSystem.FileSystem;
        const rules = `${repo}/DESIGN.md`;
        const files = () =>
          Effect.map(sandbox.state(threadId), (state) => state.files.map(({ file }) => file));
        yield* fileSystem.remove(`${repo}/tokens.css`);
        yield* fileSystem.writeFileString(rules, "x".repeat(256_001));
        expect(yield* files()).toEqual([]);
        yield* fileSystem.writeFile(rules, new Uint8Array([0x23, 0xff, 0xfe]));
        expect(yield* files()).toEqual([]);

        yield* fileSystem.remove(rules);
        yield* fileSystem.writeFileString(`${outside}/DESIGN.md`, "outside");
        yield* Effect.promise(() => NodeFSP.symlink(outside, rules, "junction"));
        expect(yield* files()).toEqual([]);
        yield* fileSystem.writeFileString(`${repo}/tokens.css`, TOKENS);
        expect(yield* files()).toEqual(["tokens.css"]);
      }),
    ),
  );

  it.effect.skipIf(!symlinksSupported)("leaves out a link to a file outside the project", () =>
    inProject((repo, outside) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.writeFileString(`${outside}/DESIGN.md`, "outside");
        yield* Effect.promise(() => NodeFSP.symlink(`${outside}/DESIGN.md`, `${repo}/DESIGN.md`));
        const { files } = yield* (yield* DesignSandbox).state(threadId);
        expect(files.map(({ file }) => file)).toEqual(["tokens.css"]);
      }),
    ),
  );
});

describe("DesignSandbox.saveToRepo", () => {
  const setUp = Effect.fn("test.setUp")(function* () {
    const sandbox = yield* DesignSandbox;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-design-repo-" });
    const repo = path.join(base, "repo");
    const outside = path.join(base, "outside");
    yield* fileSystem.makeDirectory(repo);
    yield* fileSystem.makeDirectory(outside);
    yield* fileSystem.writeFileString(path.join(outside, "DESIGN.md"), "outside");
    yield* DesignStore.putThread(threadId, { worktreePath: repo });
    yield* sandbox.write({ threadId, file: "DESIGN.md", content: "rules" });
    const { revision } = yield* sandbox.write({
      threadId,
      file: "tokens.css",
      content: ":root{--a:1px}",
      expectedRevision: 1,
    });
    const save = (overwrite: boolean, at = revision) =>
      sandbox.saveToRepo({
        threadId,
        revision: at,
        files: ["DESIGN.md", "tokens.css"],
        overwrite,
      });
    return { fileSystem, path, repo, outside, save };
  });

  it.effect("leaves files the project already has unless told to overwrite them", () =>
    scenario(
      Effect.gen(function* () {
        const { fileSystem, path, repo, save } = yield* setUp();
        const design = path.join(repo, "DESIGN.md");
        yield* fileSystem.writeFileString(design, "mine");
        expect(yield* reasonOf(save(true, 1))).toBe("conflict");
        expect(yield* save(false)).toEqual({ written: ["tokens.css"], conflicts: ["DESIGN.md"] });
        expect(yield* fileSystem.readFileString(design)).toBe("mine");
        expect(yield* save(true)).toEqual({ written: ["tokens.css", "DESIGN.md"], conflicts: [] });
        expect(yield* fileSystem.readFileString(design)).toBe("rules");
        expect((yield* fileSystem.readDirectory(repo)).toSorted()).toEqual([
          "DESIGN.md",
          "tokens.css",
        ]);
      }),
    ),
  );

  it.effect("knows a file it saved from one changed since", () =>
    scenario(
      Effect.gen(function* () {
        const { fileSystem, path, repo, save } = yield* setUp();
        const sandbox = yield* DesignSandbox;
        const isSaved = (changedPath: string, cwd = repo) =>
          sandbox.isSavedCopy({ threadId, cwd, path: changedPath });
        yield* fileSystem.writeFileString(path.join(repo, "DESIGN.md"), "rules");
        yield* fileSystem.makeDirectory(path.join(repo, ".git"));
        expect(yield* isSaved("DESIGN.md")).toBe(false);
        yield* save(false);
        expect(yield* isSaved("DESIGN.md")).toBe(true);
        expect(yield* isSaved("tokens.css")).toBe(true);
        expect(yield* isSaved("app.ts")).toBe(false);
        expect(yield* isSaved("docs/DESIGN.md")).toBe(false);
        yield* fileSystem.writeFileString(path.join(repo, "DESIGN.md"), "edited");
        expect(yield* isSaved("DESIGN.md")).toBe(false);

        // A project inside a larger repository: Git lists paths from the top.
        const app = path.join(repo, "app");
        yield* fileSystem.makeDirectory(app);
        yield* fileSystem.writeFileString(path.join(app, "DESIGN.md"), "rules");
        expect(yield* isSaved("app/DESIGN.md", app)).toBe(true);
        expect(yield* isSaved("DESIGN.md", app)).toBe(false);
      }),
    ),
  );

  const refusesLink = (target: string, type?: "junction") =>
    scenario(
      Effect.gen(function* () {
        const { fileSystem, path, repo, outside, save } = yield* setUp();
        yield* Effect.promise(() =>
          NodeFSP.symlink(path.join(outside, target), path.join(repo, "DESIGN.md"), type),
        );
        for (const overwrite of [false, true]) {
          expect(yield* reasonOf(save(overwrite))).toBe("invalid");
        }
        expect(yield* fileSystem.exists(path.join(repo, "tokens.css"))).toBe(false);
        expect(yield* fileSystem.readDirectory(outside)).toEqual(["DESIGN.md"]);
        expect(yield* fileSystem.readFileString(path.join(outside, "DESIGN.md"))).toBe("outside");
      }),
    );

  it.effect("refuses a linked folder, which Windows lets anyone make", () =>
    refusesLink("", "junction"),
  );

  it.effect.skipIf(!symlinksSupported)("refuses a link to a file, even to a missing one", () =>
    refusesLink("DESIGN.md").pipe(Effect.andThen(refusesLink("missing.md"))),
  );
});
