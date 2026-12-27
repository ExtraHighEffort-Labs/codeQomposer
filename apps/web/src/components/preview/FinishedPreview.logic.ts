import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import type {
  OrchestrationV2Run,
  PreviewRuntime,
  PreviewSessionSnapshot,
  PreviewVersion,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import type { ThreadPreviewState } from "~/previewStateStore";
import { fileRoute, previewPage, samePreviewFile } from "./previewSiteIdentity";

export interface SiteChange {
  root: string;
  html: string | null;
  standalone?: boolean;
  liveServer?: string;
}

type LivePage = { kind: "file"; path: string } | { kind: "server"; url: string };

export type FinishedTarget =
  | { kind: "file"; path: string; url: string }
  | { kind: "server"; url: string };

export type RunStage = "working" | "completed" | "stopped";

/** Cancelled and rolled-back runs leave no edit behind, so they have no stage. */
export function runStage(status: OrchestrationV2Run["status"]): RunStage | null {
  switch (status) {
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
      return "working";
    case "completed":
      return "completed";
    case "failed":
    case "interrupted":
      return "stopped";
    default:
      return null;
  }
}

function relativeFile(cwd: string, path: string): string | null {
  const base = cwd.replaceAll("\\", "/").replace(/\/?$/u, "/");
  const absolute = path.replaceAll("\\", "/");
  const inside = /^[a-z]:\//iu.test(base)
    ? absolute.toLowerCase().startsWith(base.toLowerCase())
    : absolute.startsWith(base);
  const file = inside ? absolute.slice(base.length) : absolute.replace(/^\.\//u, "");
  if (
    /[:\u0000-\u001f]/u.test(file) ||
    file.split("/").some((part) => !part || part.startsWith("."))
  )
    return null;
  return file;
}

const ignored =
  /(?:^|\/)(?:node_modules|dist|build|coverage|tests?|__tests__|e2e|backend|server|api|docs)(?:\/|$)|\.(?:test|spec|stories|config|d)\.|(?:^|\/)(?:server|deploy|build|vite)\.[cm]?[jt]s$/iu;
const frontEndFolder = /^(?:(.+?)\/)?(?:src|app|pages|components|styles|public|assets|css|js)\//iu;

type Edit = { path: string; kind: string };
const deleted = /^(?:D|deleted?|removed?)$/iu;
const directory = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

export function savedPreviewFile(root: string, route: string): string | null {
  try {
    const path = (root ? root + "/" : "") + decodeURIComponent(route.slice(1));
    return /\.html?$/iu.test(path) && fileRoute(path, root) === route ? path : null;
  } catch {
    return null;
  }
}

export function changedSite(
  cwd: string,
  paths: readonly (string | Edit)[],
  reply = "",
  live: LivePage | null = null,
): SiteChange | null {
  const roots = new Map<string, string | null>();
  const pages = new Set<string>();
  const added = new Set<string>();
  const liveRoot = live?.kind === "file" ? directory(live.path) : "";
  let removedLivePage = false;
  let liveAsset = false;
  for (const input of paths) {
    const { path: raw, kind } = typeof input === "string" ? { path: input, kind: "" } : input;
    const path = relativeFile(cwd, raw);
    if (!path || ignored.test(path)) continue;
    const pageScript =
      live?.kind === "file" &&
      directory(path) === (liveRoot ? liveRoot + "/scripts" : "scripts") &&
      /\.(?:mjs|js)$/iu.test(path);
    if (!pageScript && /(?:^|\/)scripts\//iu.test(path)) continue;
    if (deleted.test(kind)) {
      if (live?.kind === "file" && live.path === path) removedLivePage = true;
      continue;
    }
    const folder = frontEndFolder.exec(path);
    if (/\.html?$/iu.test(path)) {
      pages.add(path);
      if (/^(?:A|add(?:ed)?|created?|new)$/iu.test(kind)) added.add(path);
      const root = directory(path);
      if (!roots.get(root) || /(?:^|\/)index\.html?$/iu.test(path)) roots.set(root, path);
    } else if (
      live &&
      (/\.(?:mjs|js)$/iu.test(path) || (live.kind === "file" && /\.css$/iu.test(path))) &&
      (pageScript || directory(path) === liveRoot || (folder && (folder[1] ?? "") === liveRoot))
    ) {
      liveAsset = true;
      if (!roots.has(liveRoot)) roots.set(liveRoot, null);
    } else if (
      /\.(?:[jt]sx|astro|vue|svelte|css|scss|less)$/iu.test(path) ||
      (folder && /\.(?:js|ts|mjs|svg|png|jpe?g|webp|avif|glb|gltf|woff2?)$/iu.test(path)) ||
      /^(?:main|app|script|index)\.[jt]s$/iu.test(path)
    ) {
      const root = folder?.[1] ?? "";
      if (!roots.has(root)) roots.set(root, null);
    }
  }
  if (roots.size !== 1) return null;
  if (liveAsset && !pages.size && live) {
    if (removedLivePage) return null;
    return live.kind === "file"
      ? { root: liveRoot, html: live.path, standalone: true }
      : { root: liveRoot, html: null, liveServer: live.url };
  }
  const [root, html] = roots.entries().next().value!;
  if (added.size === 1) {
    const page = added.values().next().value!;
    return /(?:^|\/)index\.html?$/iu.test(page)
      ? { root, html: page }
      : { root, html: page, standalone: true };
  }
  if (pages.size > 1) {
    // A reply can rank this run's edits, never supply another path to open.
    for (const [mention] of reply.matchAll(/[\p{L}\p{N}_.:/\\-]+/gu)) {
      const file = relativeFile(cwd, mention.replace(/[.:]+$/u, ""));
      if (!file) continue;
      if (pages.has(file)) return { root, html: file };
      if (root && !file.includes("/") && pages.has(`${root}/${file}`))
        return { root, html: `${root}/${file}` };
    }
  }
  return { root, html };
}

const applied = new Set(["completed"]);
// A change waiting for approval or still being written shows intent; a declined or failed one does not.
const started = new Set(["pending", "running", "waiting", "completed"]);

function changedPaths(
  projection: Pick<ThreadStructure, "visibleTurnItems">,
  runId: OrchestrationV2Run["id"],
  statuses: ReadonlySet<string>,
): Edit[] {
  return projection.visibleTurnItems.flatMap(({ item, visibility }) => {
    if (
      visibility !== "local" ||
      item.runId !== runId ||
      item.type !== "file_change" ||
      !statuses.has(item.status)
    )
      return [];
    return item.changes?.length
      ? item.changes.map(({ path, operation }) => ({ path, kind: operation }))
      : [{ path: item.fileName, kind: "" }];
  });
}

export function finishedSite(
  projection: Pick<ThreadStructure, "checkpoints" | "visibleTurnItems">,
  run: Pick<OrchestrationV2Run, "status" | "id" | "checkpointId">,
  cwd: string,
  reply = "",
  live: LivePage | null = null,
): SiteChange | null {
  if (run.status !== "completed") return null;
  const checkpoint = projection.checkpoints.find(
    (c) => c.id === run.checkpointId && c.runId === run.id,
  );
  const paths =
    checkpoint?.status === "ready" ? checkpoint.files : changedPaths(projection, run.id, applied);
  const site = changedSite(cwd, paths, reply, live);
  // A command can write an untracked HTML file without producing a file_change item.
  const rendered = projection.visibleTurnItems.findLast(
    ({ item, visibility }) =>
      visibility === "local" &&
      item.runId === run.id &&
      item.type === "dynamic_tool" &&
      item.status === "completed" &&
      htmlRenderFromToolItem(item) !== undefined,
  )?.item;
  const input = rendered?.type === "dynamic_tool" ? rendered.input : null;
  if (input && typeof input === "object" && "path" in input && typeof input.path === "string") {
    const path = relativeFile(cwd, input.path);
    if (
      path &&
      /\.html?$/iu.test(path) &&
      !ignored.test(path) &&
      !/(?:^|\/)scripts\//iu.test(path) &&
      !paths.some((edit) => deleted.test(edit.kind) && relativeFile(cwd, edit.path) === path) &&
      (!site?.html || site.html === path)
    )
      return { root: directory(path), html: path, standalone: true };
  }
  return site;
}

/** The site a run is changing or changed, from its first web edit on. */
export function editedSite(
  projection: Pick<ThreadStructure, "checkpoints" | "visibleTurnItems">,
  run: Pick<OrchestrationV2Run, "status" | "id" | "checkpointId">,
  cwd: string,
  reply = "",
  live: LivePage | null = null,
): SiteChange | null {
  const stage = runStage(run.status);
  if (stage === "completed") return finishedSite(projection, run, cwd, reply, live);
  return stage ? changedSite(cwd, changedPaths(projection, run.id, started), "", live) : null;
}

/**
 * Saved versions of this site directory on the thread's branch in the browser that will show
 * it, newest first. Versions count up per site, so the next number comes from these.
 */
export function siteVersions(
  versions: readonly PreviewVersion[],
  site: {
    root: string;
    branch: string | null;
    runtime: PreviewRuntime;
    threadId?: string;
    activeTabId?: string | null;
    standalone?: boolean;
    liveServer?: string;
  },
): PreviewVersion[] {
  const server = site.liveServer ? previewPage(site.liveServer) : null;
  const matches = versions.filter(
    (version) =>
      (!site.threadId || version.threadId === site.threadId) &&
      version.root === site.root &&
      version.runtime === site.runtime &&
      version.branch === site.branch &&
      (!site.standalone || version.port === null) &&
      (!server ||
        (server.kind === "web" &&
          server.loopback &&
          server.port === version.port &&
          server.pathname === version.route)),
  );
  const active = site.activeTabId && matches.find((v) => v.tabId === site.activeTabId);
  if (active) return matches.filter((v) => v.siteKey === active.siteKey);
  // Without a live tab, a directory alone cannot disambiguate routes and profiles.
  return matches.every((v) => v.siteKey === matches[0]?.siteKey) ? matches : [];
}

export interface PageMark {
  readonly updatedAt: string;
  readonly desktop: object | null;
}

type PageState = Pick<ThreadPreviewState, "sessions" | "desktopByTabId" | "suppressedTabIds">;

export function markPage(state: PageState, tabId: string): PageMark | null {
  const session = state.sessions[tabId];
  return session
    ? { updatedAt: session.updatedAt, desktop: state.desktopByTabId[tabId] ?? null }
    : null;
}

export type PageLoad =
  | { readonly status: "loading" }
  | { readonly status: "closed" }
  | { readonly status: "missing" }
  | { readonly status: "failed"; readonly description: string }
  | {
      readonly status: "loaded";
      readonly url: string;
      readonly runtime: PreviewRuntime;
      readonly profileId: string | null;
    };

function pageNav(state: PageState, tabId: string) {
  const session = state.sessions[tabId];
  if (!session) return null;
  // The server renders its own tabs; a desktop webview can leave stale state behind for one.
  const server = session.runtime === "server";
  const desktop = server ? null : (state.desktopByTabId[tabId] ?? null);
  const nav = desktop && desktop.navStatus._tag !== "Idle" ? desktop.navStatus : session.navStatus;
  return { session, server, desktop, nav };
}

const navUrl = (nav: PreviewSessionSnapshot["navStatus"]) => (nav._tag === "Idle" ? null : nav.url);

export function livePreviewPage(
  state: PageState & Pick<ThreadPreviewState, "activeTabId">,
  cwd: string,
  httpBaseUrl: string | undefined,
  runtime: PreviewRuntime,
): LivePage | null {
  const id = state.activeTabId;
  if (!id || state.suppressedTabIds.has(id)) return null;
  const tab = pageNav(state, id);
  if (
    !tab ||
    tab.session.reveal === false ||
    tab.session.profileId === INCOGNITO_BROWSER_PROFILE_ID ||
    tab.session.automationOwner !== undefined ||
    (tab.session.runtime ?? "desktop") !== runtime ||
    (state.desktopByTabId[id]?.controller ?? "none") !== "none" ||
    tab.nav._tag === "Idle"
  )
    return null;
  const { url } = tab.nav;
  const address = URL.parse(url);
  if (!address || address.username || address.password) return null;
  const page = previewPage(url);
  if (page?.kind === "web") return page.loopback ? { kind: "server", url } : null;
  if (
    !page?.root ||
    !httpBaseUrl ||
    address.origin !== URL.parse(httpBaseUrl)?.origin ||
    !/\.html?$/iu.test(page.path) ||
    relativeFile(cwd, page.root + "/" + page.path) !== page.path
  )
    return null;
  return { kind: "file", path: page.path };
}

/**
 * A reused tab keeps reporting its old result until a reload reaches it, so a page counts
 * only after the tab reports something new since `before`.
 */
export function pageLoad(
  state: PageState,
  tabId: string,
  before: PageMark | null,
  streamControlled = false,
): PageLoad {
  if (state.suppressedTabIds.has(tabId)) return { status: "closed" };
  const page = pageNav(state, tabId);
  if (!page) return { status: "missing" };
  const { session, server, desktop, nav } = page;
  if (
    session.automationOwner !== undefined ||
    (state.desktopByTabId[tabId]?.controller ?? "none") !== "none"
  )
    return { status: "closed" };
  const reported =
    !before || session.updatedAt > before.updatedAt || (!server && before.desktop !== desktop);
  // A guarded reload can be declined after the request was acknowledged.
  if (server && !reported && streamControlled) return { status: "closed" };
  // A save checks a desktop tab against the status the desktop last reported to the server.
  const agreed =
    server || (session.navStatus._tag === nav._tag && navUrl(session.navStatus) === navUrl(nav));
  if (!reported || !agreed || desktop?.loading || nav._tag === "Idle" || nav._tag === "Loading")
    return { status: "loading" };
  if (nav._tag === "LoadFailed") return { status: "failed", description: nav.description };
  return {
    status: "loaded",
    url: nav.url,
    runtime: server ? "server" : "desktop",
    profileId: session.profileId ?? null,
  };
}

/**
 * Changes when the tab navigates, so a capture waits for the page to hold still. Titles and
 * subframes are left out: a page that keeps updating them would never settle.
 */
export function pageReport(state: PageState, tabId: string): string {
  const nav = pageNav(state, tabId)?.nav;
  return JSON.stringify([
    tabId,
    state.suppressedTabIds.has(tabId),
    nav?._tag ?? null,
    nav && nav._tag !== "Idle" ? nav.url : null,
  ]);
}

/**
 * What a version records: the page the tab loaded, which may be an inner page of the site.
 * A tab that has left the site records nothing.
 */
export function versionTarget(target: FinishedTarget, page: string): FinishedTarget | null {
  const address = URL.parse(page);
  if (!address || address.username || address.password) return null;
  if (target.kind === "file" && !samePreviewFile(page, target.url)) return null;
  if (target.kind === "server") {
    const expected = previewPage(target.url);
    if (
      expected?.kind !== "web" ||
      !expected.loopback ||
      address.pathname.startsWith("/api/assets/")
    )
      return null;
    if (expected.page !== "/" && expected.page !== address.pathname + address.search + address.hash)
      return null;
  }
  return sameSite(page, target.url) ? { ...target, url: page } : null;
}

const reasonOf = (value: unknown) =>
  typeof value === "object" && value !== null && "reason" in value ? value.reason : undefined;

/** Version errors carry one sentence written for the user; a save wraps the server's as its cause. */
export function versionFailure(error: unknown): { saved: boolean; message: string | null } {
  const reason = reasonOf(error) ?? (error instanceof Error ? reasonOf(error.cause) : undefined);
  return {
    saved: reason === "conflict",
    message: error instanceof Error && error.message.trim() ? error.message : null,
  };
}

// Never interpolate package scripts, chat text, or file names into a shell command.
export function devServerCommand(manifest: string): string | null {
  let dev: unknown;
  try {
    dev = JSON.parse(manifest)?.scripts?.dev;
  } catch {
    return null;
  }
  if (typeof dev !== "string") return null;
  if (/^vite(?: dev)?(?: --host (?:localhost|127\.0\.0\.1))?$/u.test(dev.trim()))
    return "node ./node_modules/vite/bin/vite.js --host 127.0.0.1";
  if (/^next dev(?: --hostname (?:localhost|127\.0\.0\.1))?$/u.test(dev.trim()))
    return "node ./node_modules/next/dist/bin/next dev --hostname 127.0.0.1";
  if (/^astro dev(?: --host (?:localhost|127\.0\.0\.1))?$/u.test(dev.trim()))
    return "node ./node_modules/astro/astro.js dev --host 127.0.0.1";
  return null;
}

interface ServerOwner {
  url: string;
  processName: string | null;
  terminal: { threadId: string; terminalId: string } | null;
  agent?: { threadId: string } | null;
}
export function matchingServer<T extends ServerOwner>(
  servers: readonly T[],
  threadId: string,
  terminalId: string | null,
): T | null {
  const matches = servers.filter((port) => {
    const address = URL.parse(port.url);
    if (!address || !/^https?:$/u.test(address.protocol) || !isLoopbackHost(address.hostname))
      return false;
    if (terminalId !== null)
      return port.terminal?.threadId === threadId && port.terminal.terminalId === terminalId;
    // Discovery includes binary services too. Don't navigate to an arbitrary listener.
    if (
      !/^(?:node(?:js)?|bun|deno|vite|next-server|astro|http-server|python(?:3(?:\.\d+)?)?)(?:\.exe)?$/iu.test(
        port.processName ?? "",
      )
    )
      return false;
    return port.terminal?.threadId === threadId || port.agent?.threadId === threadId;
  });
  return matches.length === 1 ? matches[0]! : null;
}

export function sameSite(current: string, target: string): boolean {
  const page = URL.parse(current);
  const origin = URL.parse(target);
  if (
    !page ||
    !origin ||
    !/^https?:$/u.test(page.protocol) ||
    page.protocol !== origin.protocol ||
    page.port !== origin.port
  )
    return false;
  return (
    page.hostname === origin.hostname ||
    (isLoopbackHost(page.hostname) && isLoopbackHost(origin.hostname))
  );
}
