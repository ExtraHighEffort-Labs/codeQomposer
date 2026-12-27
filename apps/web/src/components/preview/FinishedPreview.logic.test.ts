import { describe, expect, it } from "vite-plus/test";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  MessageId,
  NodeId,
  PreviewVersionError,
  RunId,
  ThreadId,
  type OrchestrationV2TurnItem,
  type PreviewSessionSnapshot,
  type PreviewVersion,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import * as Base64Url from "effect/encoding/Base64Url";
import type { DesktopPreviewOverlay } from "~/previewStateStore";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import {
  changedSite,
  devServerCommand,
  editedSite,
  finishedSite,
  livePreviewPage,
  markPage,
  matchingServer,
  pageLoad,
  pageReport,
  sameSite,
  savedPreviewFile,
  siteVersions,
  versionFailure,
  versionTarget,
} from "./FinishedPreview.logic";
import {
  watchForFinishedSite,
  watchedSiteTurn,
  claimSiteTurn,
  finishSiteTurn,
} from "./finishedSiteTurns";

describe("finished web work", () => {
  it("consumes the local message once and never starts from a different machine or historical message", () => {
    const thread = ThreadId.make("test");
    const ref = scopeThreadRef(EnvironmentId.make("desktop"), thread);
    const id = MessageId.make("new");
    expect(claimSiteTurn(ref, id)).toBe(false);
    watchForFinishedSite(ref, id, "approval-required");
    expect(watchedSiteTurn(ref, id)?.fullAccess).toBe(false);
    expect(claimSiteTurn(scopeThreadRef(EnvironmentId.make("laptop"), thread), id)).toBe(false);
    expect(claimSiteTurn(ref, id)).toBe(true);
    const laptop = scopeThreadRef(EnvironmentId.make("laptop"), thread);
    watchForFinishedSite(laptop, id, "full-access");
    expect(claimSiteTurn(laptop, id)).toBe(true);
    expect(watchedSiteTurn(ref, id)?.fullAccess).toBe(false);
    finishSiteTurn(id, laptop);
    expect(watchedSiteTurn(ref, id)?.claimed).toBe(true);
    watchForFinishedSite(ref, id, "approval-required");
    expect(claimSiteTurn(ref, id)).toBe(false);
    finishSiteTurn(id);
    expect(watchedSiteTurn(ref, id)).toBeUndefined();
  });
  it("uses only the completed run's checkpoint and ignores deleted files", () => {
    const { thread } = makeThreadProjectionFixture();
    const run = {
      id: RunId.make("run"),
      status: "completed" as const,
      checkpointId: CheckpointId.make("latest"),
    };
    const checkpoint = {
      id: run.checkpointId,
      threadId: thread.id,
      scopeId: CheckpointScopeId.make("scope"),
      runId: run.id,
      nodeId: NodeId.make("node"),
      parentCheckpointId: null,
      ordinalWithinScope: 1,
      appRunOrdinal: 1,
      ref: CheckpointRef.make("refs/checkpoint"),
      status: "ready" as const,
      files: [
        { path: "src/Cat.tsx", additions: 1, deletions: 0, kind: "modified" },
        { path: "older/index.html", additions: 0, deletions: 2, kind: "deleted" },
      ],
      capturedAt: thread.createdAt,
    };
    const view = { visibleTurnItems: [], checkpoints: [checkpoint] };
    expect(finishedSite(view, run, "/site")).toEqual({ root: "", html: null });
    expect(editedSite(view, run, "/site")).toEqual({ root: "", html: null });
    const files = [
      { path: "index.html", additions: 3, deletions: 0, kind: "modified" },
      { path: "voxel.html", additions: 120, deletions: 0, kind: "added" },
    ];
    const revision = { ...view, checkpoints: [{ ...checkpoint, files }] };
    expect(editedSite(revision, run, "/site")?.html).toBe("voxel.html");
    files[1]!.kind = "modified";
    expect(
      editedSite(
        revision,
        run,
        "/site",
        "Built `voxel.html` with a Smooth/Voxel switch on both pages.",
      )?.html,
    ).toBe("voxel.html");
    expect(editedSite(revision, run, "/site", "See other/voxel.html")?.html).toBe("index.html");
    expect(editedSite(revision, run, "/site", "See missing.html")?.html).toBe("index.html");
    expect(editedSite(revision, { ...run, id: RunId.make("unrelated") }, "/site")).toBeNull();
    expect(finishedSite(view, { ...run, status: "failed" }, "/site")).toBeNull();
    expect(
      finishedSite(view, { ...run, checkpointId: CheckpointId.make("other") }, "/site"),
    ).toBeNull();
  });
  it("follows a working run from its first web edit and drops declined, undone or unrelated edits", () => {
    const { base, runId, historyRunId } = makeStreamingTimelineFixture();
    const edit = (
      status: OrchestrationV2TurnItem["status"],
      fileName: string,
      run = runId,
    ): OrchestrationV2TurnItem => ({
      ...base(fileName, run, 1),
      status,
      type: "file_change",
      fileName,
    });
    const view = (...items: OrchestrationV2TurnItem[]) => ({
      checkpoints: [],
      visibleTurnItems: items.map((item, position) => ({
        position,
        visibility: "local" as const,
        sourceThreadId: item.threadId,
        sourceItemId: item.id,
        item,
      })),
    });
    const run = { id: runId, status: "running" as const, checkpointId: null };
    const site = { root: "", html: null };
    // Waiting for approval is already reliable intent.
    expect(editedSite(view(edit("waiting", "src/App.tsx")), run, "/site")).toEqual(site);
    expect(editedSite(view(edit("pending", "src/App.tsx")), run, "/site")).toEqual(site);
    expect(editedSite(view(edit("failed", "src/App.tsx")), run, "/site")).toBeNull();
    expect(editedSite(view(edit("cancelled", "src/App.tsx")), run, "/site")).toBeNull();
    expect(editedSite(view(edit("running", "README.md")), run, "/site")).toBeNull();
    expect(editedSite(view(edit("running", "src/App.tsx", historyRunId)), run, "/site")).toBeNull();
    const done = view(edit("completed", "src/App.tsx"));
    expect(editedSite(done, { ...run, status: "interrupted" }, "/site")).toEqual(site);
    expect(editedSite(done, { ...run, status: "rolled_back" }, "/site")).toBeNull();
    expect(editedSite(done, { ...run, status: "cancelled" }, "/site")).toBeNull();
    // Until the checkpoint is ready, a finished run uses only applied edits.
    expect(
      editedSite(view(edit("waiting", "src/App.tsx")), { ...run, status: "completed" }, "/site"),
    ).toBeNull();
    const rendered = (
      path: string,
      run = runId,
    ): Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }> => ({
      ...base("render", run, 2),
      status: "completed",
      type: "dynamic_tool",
      toolName: "t3-code.html_render",
      input: { path },
      output: { htmlRender: { attachmentId: "att-cat", title: "Cat", height: 300 } },
    });
    const completed = { ...run, status: "completed" as const };
    const page = rendered("/site/marmalade.html");
    expect(finishedSite(view(page), completed, "/site")).toEqual({
      root: "",
      html: "marmalade.html",
      standalone: true,
    });
    expect(finishedSite(view(rendered("/other/cat.html")), completed, "/site")).toBeNull();
    expect(
      finishedSite(view(rendered("/site/cat.html", historyRunId)), completed, "/site"),
    ).toBeNull();
    expect(finishedSite(view({ ...page, status: "failed" }), completed, "/site")).toBeNull();
    expect(
      finishedSite(view({ ...page, input: { html: "<p>Cat</p>" } }), completed, "/site"),
    ).toBeNull();
    expect(
      finishedSite(
        view({ ...page, input: { path: "/site/../other/cat.html" } }),
        completed,
        "/site",
      ),
    ).toBeNull();
    expect(
      finishedSite(view({ ...page, output: { isError: true } }), completed, "/site"),
    ).toBeNull();
  });
  it("numbers from the site's own versions, not another branch's or browser's", () => {
    const version = (id: string, root: string, branch: string | null, runtime = "server") =>
      ({ id, root, branch, runtime }) as PreviewVersion;
    const versions = [
      version("v5", "", "main", "desktop"),
      version("v4", "other", "main"),
      version("v3", "", "feature"),
      version("v2", "", null),
      version("v1", "", "main"),
    ];
    const ids = (branch: string | null) =>
      siteVersions(versions, { root: "", branch, runtime: "server" }).map(({ id }) => id);
    expect(ids("main")).toEqual(["v1"]);
    expect(ids(null)).toEqual(["v2"]);
    const rooms = { ...versions[4]!, siteKey: "rooms", route: "/rooms", port: 5173, tabId: "a" };
    const bookings = { ...rooms, siteKey: "bookings", route: "/book", tabId: "b" };
    const file = { ...rooms, siteKey: "file", route: "/index.html", port: null };
    const secondProfile = { ...rooms, siteKey: "other-profile", profileId: "work", tabId: "c" };
    const matches = [file, bookings, secondProfile, rooms];
    const current = {
      root: "",
      branch: "main",
      runtime: "server" as const,
      activeTabId: "a",
      liveServer: "http://localhost:5173/rooms",
    };
    expect(siteVersions(matches, current)).toEqual([rooms]);
    expect(siteVersions(matches, { ...current, liveServer: "http://localhost:5173/book" })).toEqual(
      [bookings],
    );
    expect(siteVersions(matches, { ...current, liveServer: "http://localhost:5173/new" })).toEqual(
      [],
    );
  });
  it("finds the web root in a first build and in later edits, including Windows paths", () => {
    const cwd = "C:\\Dev\\Mochi";
    expect(changedSite(cwd, ["README.md", "package.json", "index.html", "src/main.js"])).toEqual({
      root: "",
      html: "index.html",
    });
    expect(changedSite(cwd, ["C:\\Dev\\Mochi\\src\\cat.ts"])).toEqual({ root: "", html: null });
    expect(changedSite(cwd, ["apps/site/src/App.tsx"])).toEqual({ root: "apps/site", html: null });
    expect(changedSite(cwd, ["postcard/index.html", "postcard/assets/theme.css"])).toEqual({
      root: "postcard",
      html: "postcard/index.html",
    });
  });
  it("ignores non-web work, ambiguous workspaces and paths outside the checkout", () => {
    expect(
      changedSite("/site", [
        "api/server.js",
        "cat-a.js",
        "README.md",
        "src/layout.test.tsx",
        "src/test/foo.css",
        "tsconfig.json",
        "scripts/build.js",
        "dist/index.html",
        "src/backend/db.ts",
        "node_modules/pkg/index.html",
      ]),
    ).toBeNull();
    expect(
      changedSite("/site", [
        "../index.html",
        "/site2/index.html",
        "C:\\Dev\\index.html",
        "src/../../index.html",
      ]),
    ).toBeNull();
    expect(changedSite("/site", ["one/index.html", "two/index.html"])).toBeNull();
    expect(
      changedSite("/site", ["pages/theme.css", "other/index.html"], "", {
        kind: "file",
        path: "pages/a.html",
      }),
    ).toBeNull();
  });
  it.each([
    ["pages\\theme.css"],
    ["C:\\Dev\\Cat\\pages\\js\\cat.js"],
    ["pages/cat.js", "pages/theme.css"],
  ])("keeps the nested live page for edits to %s", (...paths) => {
    const live = { kind: "file" as const, path: "pages/a.html" };
    expect(changedSite("C:\\Dev\\Cat", paths, "", live)).toEqual({
      root: "pages",
      html: live.path,
      standalone: true,
    });
  });
  it("reloads the live HTML entry for a script-only revision, even without index.html", () => {
    const cwd = "C:\\Dev\\Cat";
    const origin = "http://127.0.0.1:3773";
    const url =
      origin +
      "/api/assets/" +
      Base64Url.encode(
        JSON.stringify({
          kind: "workspace-file",
          workspaceRoot: cwd,
          baseRelativePath: ".",
          expiresAt: 1,
        }),
      ) +
      ".sig/marmalade.html";
    const tab: PreviewSessionSnapshot = {
      threadId: "thread",
      tabId: "cat",
      runtime: "server",
      navStatus: { _tag: "Success", title: "Cat", url },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-12-19T00:00:00Z",
    };
    const state = {
      sessions: { cat: tab },
      activeTabId: "cat",
      suppressedTabIds: new Set<string>(),
      desktopByTabId: {},
    };
    const live = { kind: "file" as const, path: "marmalade.html" };
    expect(changedSite(cwd, ["cat-a.js", "preview.png"], "", live)).toEqual({
      root: "",
      html: "marmalade.html",
      standalone: true,
    });
    expect(changedSite(cwd, ["other/cat-a.js"], "", live)).toBeNull();
    expect(changedSite(cwd, ["scripts/booking.js"], "", live)).toEqual({
      root: "",
      html: live.path,
      standalone: true,
    });
    expect(changedSite(cwd, ["scripts/deploy.js"], "", null)).toBeNull();
    expect(changedSite(cwd, ["server.js"], "", live)).toBeNull();
    expect(changedSite(cwd, ["src/api/client.js"], "", live)).toBeNull();
    expect(
      changedSite(cwd, ["cat-a.js", { path: "marmalade.html", kind: "deleted" }], "", live),
    ).toBeNull();
    expect(changedSite(cwd, [{ path: "marmalade.html", kind: "added" }])).toEqual({
      root: "",
      html: "marmalade.html",
      standalone: true,
    });
    expect(changedSite(cwd, ["cat-a.js", "voxel.html"], "", live)?.html).toBe("voxel.html");
    expect(livePreviewPage(state, cwd, origin, "server")).toEqual(live);
    const failed = {
      ...tab,
      navStatus: {
        _tag: "LoadFailed" as const,
        url,
        title: "",
        code: -1,
        description: "Build failed",
      },
    };
    expect(livePreviewPage({ ...state, sessions: { cat: failed } }, cwd, origin, "server")).toEqual(
      live,
    );
    expect(
      livePreviewPage(
        { ...state, desktopByTabId: { cat: { controller: "human" } as DesktopPreviewOverlay } },
        cwd,
        origin,
        "server",
      ),
    ).toBeNull();
    expect(savedPreviewFile("page", "/Cat%20A.html")).toBe("page/Cat A.html");
    expect(savedPreviewFile("page", "/%2e%2e/outside.html")).toBeNull();
    expect(savedPreviewFile("page", "/%.html")).toBeNull();
    const server = { kind: "server" as const, url: "http://localhost:5173/cat" };
    expect(changedSite(cwd, ["cat-a.js"], "", server)).toEqual({
      root: "",
      html: null,
      liveServer: server.url,
    });
    expect(livePreviewPage(state, "C:\\Dev\\Other", origin, "server")).toBeNull();
    expect(livePreviewPage(state, cwd, "http://localhost:1234", "server")).toBeNull();
    expect(
      livePreviewPage(
        { ...state, sessions: { cat: { ...tab, automationOwner: "agent" } } },
        cwd,
        origin,
        "server",
      ),
    ).toBeNull();
  });
  it("only starts recognized local development servers with a fixed loopback command", () => {
    const command = (dev: string) => devServerCommand(JSON.stringify({ scripts: { dev } }));
    expect(command("vite --host 127.0.0.1")).toBe(
      "node ./node_modules/vite/bin/vite.js --host 127.0.0.1",
    );
    expect(command("vite")).toBe(command("vite --host 127.0.0.1"));
    expect(command("next dev")).toContain("--hostname 127.0.0.1");
    for (const script of [
      "vite && echo hello",
      "vite --host 0.0.0.0",
      "vite --config other.config.ts",
      "echo vite",
      "vite\nnpm test",
    ])
      expect(command(script)).toBeNull();
    expect(devServerCommand("not json")).toBeNull();
  });
  it("uses only the conversation's server and waits for the exact terminal it started", () => {
    const server = {
      processName: "node.exe",
      url: "http://127.0.0.1:5173/",
      terminal: { threadId: "t", terminalId: "preview" },
    };
    const unrelated = {
      processName: "node",
      url: "http://127.0.0.1:5174/",
      agent: { threadId: "other" },
      terminal: null,
    };
    const other = { ...unrelated, agent: { threadId: "t" } };
    expect(matchingServer([unrelated, server], "t", null)).toBe(server);
    expect(matchingServer([other, server], "t", null)).toBeNull();
    expect(matchingServer([other], "t", "preview")).toBeNull();
    expect(matchingServer([server, other], "t", "preview")).toBe(server);
    expect(matchingServer([unrelated], "t", null)).toBeNull();
    expect(matchingServer([{ ...server, processName: "postgres.exe" }], "t", null)).toBeNull();
    expect(
      matchingServer([{ ...server, url: "http://elsewhere.test:5173/" }], "t", "preview"),
    ).toBeNull();
  });
  it("reuses a tab on an inner page only for the same server", () => {
    expect(sameSite("http://localhost:5173/cats?pet=true", "http://localhost:5173/")).toBe(true);
    expect(sameSite("http://localhost:5173/cats", "http://127.0.0.1:5173/")).toBe(true);
    expect(sameSite("http://localhost:51730/", "http://localhost:5173/")).toBe(false);
    expect(sameSite("about:blank", "http://localhost:5173/")).toBe(false);
  });
  it("waits for a reused tab's reload to report back before treating its page as loaded", () => {
    const url = "http://127.0.0.1:5173/";
    const shown = { _tag: "Success" as const, url, title: "Inn" };
    const session: PreviewSessionSnapshot = {
      threadId: "t",
      tabId: "tab",
      navStatus: shown,
      canGoBack: false,
      canGoForward: false,
      runtime: "server",
      profileId: "work",
      updatedAt: "2026-12-17T10:00:00.000Z",
    };
    const state = (tab: PreviewSessionSnapshot | null, desktop?: DesktopPreviewOverlay) => ({
      sessions: tab ? { tab } : {},
      desktopByTabId: desktop ? { tab: desktop } : {},
      suppressedTabIds: new Set<string>(),
    });
    const loaded = { status: "loaded", url, runtime: "server", profileId: "work" };
    const before = markPage(state(session), "tab");
    expect(pageLoad(state(session), "tab", before)).toEqual({ status: "loading" });
    const acknowledged = { ...session, updatedAt: "2026-12-17T10:00:01.000Z" };
    const afterRequest = markPage(state(acknowledged), "tab");
    expect(pageLoad(state(session), "tab", afterRequest)).toEqual({ status: "loading" });
    expect(pageLoad(state(acknowledged), "tab", afterRequest, true)).toEqual({ status: "closed" });
    const reloading = { ...session, navStatus: { ...shown, _tag: "Loading" as const } };
    expect(
      pageLoad(state({ ...reloading, updatedAt: "2026-12-17T10:00:01.000Z" }), "tab", before),
    ).toEqual({ status: "loading" });
    const reloaded = { ...session, updatedAt: "2026-12-17T10:00:02.000Z" };
    expect(pageLoad(state(reloaded), "tab", before)).toEqual(loaded);
    expect(pageLoad(state(reloaded), "tab", afterRequest, true)).toEqual(loaded);
    // A new tab has nothing older to wait out.
    expect(pageLoad(state(session), "tab", null)).toEqual(loaded);
    const failed = {
      ...reloaded,
      navStatus: {
        _tag: "LoadFailed" as const,
        url,
        title: "",
        code: -102,
        description: "Refused",
      },
    };
    expect(pageLoad(state({ ...failed, updatedAt: session.updatedAt }), "tab", before)).toEqual({
      status: "loading",
    });
    expect(pageLoad(state(failed), "tab", before)).toEqual({
      status: "failed",
      description: "Refused",
    });
    expect(pageLoad(state(null), "tab", before)).toEqual({ status: "missing" });
    expect(
      pageLoad({ ...state(session), suppressedTabIds: new Set(["tab"]) }, "tab", before),
    ).toEqual({ status: "closed" });

    // A desktop webview reports first; the save checks the copy the server got from it.
    const overlay = {
      navStatus: shown,
      loading: false,
      controller: "none",
    } as DesktopPreviewOverlay;
    const { runtime: _server, ...desktopSession } = session;
    const desktop = { ...desktopSession, navStatus: shown };
    const desktopBefore = markPage(state(desktop, overlay), "tab");
    expect(pageLoad(state(desktop, { ...overlay, loading: true }), "tab", desktopBefore)).toEqual({
      status: "loading",
    });
    expect(
      pageLoad(state(desktop, { ...overlay, controller: "human" }), "tab", desktopBefore),
    ).toEqual({ status: "closed" });
    expect(pageLoad(state({ ...session, automationOwner: "agent" }), "tab", null)).toEqual({
      status: "closed",
    });
    expect(pageLoad(state(desktop, overlay), "tab", desktopBefore)).toEqual({ status: "loading" });
    const lagging = { ...desktop, navStatus: reloading.navStatus };
    expect(pageLoad(state(lagging, { ...overlay }), "tab", desktopBefore)).toEqual({
      status: "loading",
    });
    expect(pageLoad(state(desktop, { ...overlay }), "tab", desktopBefore)).toEqual({
      ...loaded,
      runtime: "desktop",
    });
    // A server tab ignores what a desktop webview left behind for it.
    expect(pageLoad(state(reloading, overlay), "tab", null)).toEqual({ status: "loading" });

    // Only a navigation restarts the wait, not a page retitling itself.
    const retitled = { ...reloaded, navStatus: { ...shown, title: "Inn · 2" } };
    expect(pageReport(state(retitled), "tab")).toBe(pageReport(state(reloaded), "tab"));
    expect(pageReport(state(reloading), "tab")).not.toBe(pageReport(state(reloaded), "tab"));
  });
  it("records the page the tab loaded, only while it still shows the finished site", () => {
    const server = { kind: "server" as const, url: "http://127.0.0.1:5173/" };
    const inner = "http://localhost:5173/rooms?date=today";
    expect(versionTarget(server, inner)).toEqual({ kind: "server", url: inner });
    const booking = { ...server, url: "http://localhost:5173/book" };
    expect(versionTarget(booking, inner)).toBeNull();
    expect(versionTarget(booking, "http://127.0.0.1:5173/book")).not.toBeNull();
    expect(versionTarget(server, "http://localhost:5173/api/assets/bad.sig/index.html")).toBeNull();
    expect(versionTarget(server, "http://127.0.0.1:5174/rooms")).toBeNull();
    expect(versionTarget(server, "https://example.com/")).toBeNull();
    expect(versionTarget(server, "http://user:password@localhost:5173/")).toBeNull();
    const asset = (root: string, signature: string, name: string) =>
      `http://127.0.0.1:3773/api/assets/${Base64Url.encode(
        JSON.stringify({
          kind: "workspace-file",
          workspaceRoot: root,
          baseRelativePath: "postcard",
          expiresAt: 1,
        }),
      )}.${signature}/${name}`;
    const file = {
      kind: "file" as const,
      path: "postcard/index.html",
      url: asset("/repo", "new", "index.html"),
    };
    const reused = asset("/repo", "old", "index.html");
    expect(versionTarget(file, reused)).toEqual({ ...file, url: reused });
    expect(versionTarget(file, asset("/other", "old", "index.html"))).toBeNull();
    expect(versionTarget(file, asset("/repo", "old", "voxel.html"))).toBeNull();
    expect(versionTarget(file, "http://127.0.0.1:5173/index.html")).toBeNull();
  });
  it("shows a version error's own sentence and treats a run that already saved as done", () => {
    const conflict = new PreviewVersionError({ reason: "conflict", detail: "Already saved." });
    expect(versionFailure(conflict)).toEqual({ saved: true, message: "Already saved." });
    // The save hook rethrows the server's error as the cause of a plain Error.
    expect(versionFailure(new Error("Already saved.", { cause: conflict }))).toEqual({
      saved: true,
      message: "Already saved.",
    });
    const overlay = new PreviewVersionError({
      reason: "not-ready",
      detail: "The page shows a build error.",
    });
    expect(versionFailure(overlay)).toEqual({
      saved: false,
      message: "The page shows a build error.",
    });
    expect(versionFailure("offline")).toEqual({ saved: false, message: null });
  });
});
