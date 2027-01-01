import {
  DEFAULT_BROWSER_PROFILE_ID,
  PreviewVersion,
  type PreviewRuntime,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import type { ThreadPreviewState } from "~/previewStateStore";

import { previewBridge } from "./previewBridge";

const ASSET_PATH = "/api/assets/";
const SIGNATURE_GRACE_MS = 5 * 60 * 1000;

// The server signs these claims without encrypting them. Only the signature and expiry change
// between two URLs for the same file, so the claims name its checkout, folder and path.
const SignedFileClaims = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("workspace-file"),
      workspaceRoot: Schema.String,
      baseRelativePath: Schema.String,
      expiresAt: Schema.Number,
    }),
    Schema.Struct({
      kind: Schema.Literal("workspace-file-exact"),
      workspaceRoot: Schema.String,
      relativePath: Schema.String,
      expiresAt: Schema.Number,
    }),
    Schema.Struct({
      kind: Schema.Literal("media-file-exact"),
      filePath: Schema.String,
      expiresAt: Schema.Number,
    }),
  ]),
);
const decodeSignedFileClaims = Schema.decodeUnknownOption(SignedFileClaims);
const isVersionRoute = Schema.is(PreviewVersion.fields.route);

/** What a tab shows, in terms that survive a fresh file signature or a restarted server. */
export type PreviewPage =
  | {
      readonly kind: "file";
      /** The checkout the signature grants; empty for a file outside every workspace. */
      readonly root: string;
      /** Below `root`: the folder a page may load other files from, and the file itself. */
      readonly folder: string;
      readonly path: string;
      readonly expiresAt: number;
    }
  | {
      readonly kind: "web";
      /** Scheme and host, with every loopback alias as one host. */
      readonly host: string;
      readonly port: number;
      readonly loopback: boolean;
      readonly pathname: string;
      /** Path, query and fragment: hash routers keep their route in the fragment. */
      readonly page: string;
    };

const segments = (path: string) =>
  path
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");

function decodedSegments(names: readonly string[]): string[] | null {
  try {
    const decoded = names.map((name) => decodeURIComponent(name));
    return decoded.every((name) => name !== "" && !name.startsWith(".")) ? decoded : null;
  } catch {
    return null;
  }
}

function signedFile(url: URL): PreviewPage | null {
  if (!url.pathname.startsWith(ASSET_PATH)) return null;
  const [token = "", ...rest] = url.pathname.slice(ASSET_PATH.length).split("/");
  const json = Base64Url.decodeString(token.split(".", 1)[0] ?? "");
  const claims = Result.isSuccess(json)
    ? Option.getOrNull(decodeSignedFileClaims(json.success))
    : null;
  const names = decodedSegments(rest);
  if (!claims || !names?.length) return null;
  const file = (root: string, folder: readonly string[], path: readonly string[]) =>
    ({
      kind: "file",
      root,
      folder: folder.join("/"),
      path: path.join("/"),
      expiresAt: claims.expiresAt,
    }) as const;
  switch (claims.kind) {
    case "workspace-file": {
      const folder = segments(claims.baseRelativePath);
      return file(claims.workspaceRoot, folder, [...folder, ...names]);
    }
    // A single-file grant serves nothing beside it, so the file is its own folder.
    case "workspace-file-exact": {
      const path = segments(claims.relativePath);
      return file(claims.workspaceRoot, path, path);
    }
    case "media-file-exact": {
      const path = segments(claims.filePath);
      return file("", path, path);
    }
  }
}

export function previewPage(url: string): PreviewPage | null {
  const parsed = URL.parse(url);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  const file = signedFile(parsed);
  if (file) return file;
  const loopback = isLoopbackHost(parsed.hostname);
  return {
    kind: "web",
    host: `${parsed.protocol}//${loopback ? "loopback" : parsed.hostname}`,
    port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)),
    loopback,
    pathname: parsed.pathname,
    page: parsed.pathname + parsed.search + parsed.hash,
  };
}

/** A page of a server on this machine, without the query and hash, which can hold a secret. */
export function unsavedLocalPage(url: string) {
  const page = previewPage(url);
  return page?.kind === "web" && page.loopback
    ? { version: null, root: "", route: page.pathname, port: page.port }
    : null;
}

function sameSite(a: PreviewPage, b: PreviewPage): boolean {
  return a.kind === "file"
    ? b.kind === "file" && a.root === b.root && a.folder === b.folder
    : b.kind === "web" && a.host === b.host && a.port === b.port;
}

function samePage(a: PreviewPage, b: PreviewPage): boolean {
  return a.kind === "file"
    ? b.kind === "file" && a.root === b.root && a.path === b.path
    : b.kind === "web" && a.host === b.host && a.port === b.port && a.page === b.page;
}

export function samePreviewFile(first: string, second: string): boolean {
  const a = previewPage(first);
  const b = previewPage(second);
  return (
    a?.kind === "file" &&
    b?.kind === "file" &&
    new URL(first).origin === new URL(second).origin &&
    samePage(a, b)
  );
}

export function sameBaselinePage(saved: string, current: string): boolean {
  if (saved === current) return true;
  if (!samePreviewFile(saved, current)) return false;
  const before = new URL(saved);
  const after = new URL(current);
  return before.search === after.search && before.hash === after.hash;
}

const sameUrl = (a: string, b: string | null) =>
  b !== null && (a === b || URL.parse(a)?.href === URL.parse(b)?.href);

/** `from`'s page where `to` serves the same site now: on its port, or behind its new signature. */
function movePage(from: string, to: string): string {
  const source = new URL(from);
  const target = new URL(to);
  if (!source.pathname.startsWith(ASSET_PATH)) {
    if (source.port === target.port) return from;
    source.port = target.port;
    return source.href;
  }
  const token = target.pathname.slice(ASSET_PATH.length).split("/", 1)[0];
  const rest = source.pathname.slice(ASSET_PATH.length).split("/").slice(1).join("/");
  target.pathname = `${ASSET_PATH}${token}/${rest}`;
  target.search = source.search;
  target.hash = source.hash;
  return target.href;
}

function routeBelow(path: readonly string[], root: string): string | null {
  const base = segments(root);
  if (path.length <= base.length || base.some((name, index) => path[index] !== name)) return null;
  const route = `/${path.slice(base.length).map(encodeURIComponent).join("/")}`;
  return isVersionRoute(route) ? route : null;
}

/**
 * The route a version records for `page` in the site at `root`: a server page's path, or the
 * file's path below `root` with each name percent-encoded. Null for a page outside the site.
 */
export function previewRoute(page: PreviewPage, root: string): string | null {
  if (page.kind === "web") return isVersionRoute(page.pathname) ? page.pathname : null;
  return routeBelow(page.path.split("/"), root);
}

/** A project-relative file path as a route below `root`; null for an absolute path. */
export function fileRoute(path: string, root: string): string | null {
  if (/^(?:[a-z]:|[\\/])/iu.test(path)) return null;
  const names = segments(path);
  return names.includes("..") ? null : routeBelow(names, root);
}

/** The page at `route` of the site at `root`, served where `url` serves that site now. */
export function previewRouteAt(url: string, root: string, route: string): string | null {
  const page = previewPage(url);
  const target = URL.parse(url);
  if (!page || !target) return null;
  target.search = "";
  target.hash = "";
  if (page.kind === "web") {
    target.pathname = route;
    return target.href;
  }
  const names = decodedSegments(route.split("/").slice(1));
  const folder = segments(page.folder);
  const path = [...segments(root), ...(names ?? [])];
  if (!names || path.length <= folder.length || folder.some((name, i) => path[i] !== name))
    return null;
  const token = target.pathname.slice(ASSET_PATH.length).split("/", 1)[0];
  const rest = path.slice(folder.length).map(encodeURIComponent).join("/");
  target.pathname = `${ASSET_PATH}${token}/${rest}`;
  return target.href;
}

function shownUrl(
  state: Pick<ThreadPreviewState, "desktopByTabId">,
  tab: PreviewSessionSnapshot,
): string | null {
  const status = state.desktopByTabId[tab.tabId]?.navStatus ?? tab.navStatus;
  return status._tag === "Idle" ? null : status.url;
}

export interface PreviewTabMatch {
  readonly tab: PreviewSessionSnapshot;
  /** What the tab should load: its page, on a new port or behind a fresh signature. */
  readonly url: string;
}

/**
 * An open tab for `url` in the same runtime and profile that nobody is driving. A link wants a
 * tab on its own page. A file revision can also navigate the prior capture's unmodified tab.
 * A running server keeps the tab's own page, even after an unambiguous port change.
 */
export function findPreviewTab(input: {
  readonly state: Pick<
    ThreadPreviewState,
    "sessions" | "desktopByTabId" | "suppressedTabIds" | "activeTabId"
  >;
  readonly url: string;
  readonly runtime: PreviewRuntime;
  readonly profileId: string;
  readonly match: "page" | "site" | "revision";
  readonly reportControlled?: boolean;
  readonly previous?:
    | (Pick<PreviewVersion, "tabId" | "port"> & Partial<Pick<PreviewVersion, "root" | "route">>)
    | null;
}): PreviewTabMatch | { ambiguous: true } | { controlled: true } | null {
  const { state, previous } = input;
  const target = previewPage(input.url);
  if (!target) return null;
  let controlled = false;
  const open = Object.values(state.sessions).flatMap((tab) => {
    const url = shownUrl(state, tab);
    const page = url === null ? null : previewPage(url);
    if (
      url === null ||
      page?.kind !== target.kind ||
      state.suppressedTabIds.has(tab.tabId) ||
      tab.reveal === false ||
      (tab.runtime ?? "desktop") !== input.runtime ||
      (tab.profileId ?? DEFAULT_BROWSER_PROFILE_ID) !== input.profileId
    )
      return [];
    if (
      tab.automationOwner !== undefined ||
      (state.desktopByTabId[tab.tabId]?.controller ?? "none") !== "none"
    ) {
      if (
        input.reportControlled &&
        (target.kind === "file" ? samePreviewFile(url, input.url) : sameSite(page, target))
      )
        controlled = true;
      return [];
    }
    return [{ tab, url, page }];
  });
  const pick = (tabs: typeof open) =>
    tabs.find(({ tab }) => tab.tabId === previous?.tabId) ??
    tabs.find(({ tab }) => tab.tabId === state.activeTabId) ??
    tabs[0];
  if (input.match === "revision" && target.kind === "file") {
    const origin = new URL(input.url).origin;
    const files = open.filter(({ page, url }) => {
      const shown = new URL(url);
      return sameSite(page, target) && shown.origin === origin && !shown.search && !shown.hash;
    });
    const candidate =
      pick(files.filter(({ page }) => samePage(page, target))) ??
      files.find(
        ({ tab, page }) =>
          tab.tabId === previous?.tabId &&
          previous.root !== undefined &&
          previewRoute(page, previous.root) === previous.route,
      );
    return candidate
      ? { tab: candidate.tab, url: input.url }
      : controlled
        ? { controlled: true }
        : null;
  }
  const same = pick(
    open.filter(({ page }) =>
      input.match === "page" ? samePage(page, target) : sameSite(page, target),
    ),
  );
  if (same) {
    const url =
      input.match === "page" && target.kind === "file" ? input.url : movePage(same.url, input.url);
    return { tab: same.tab, url };
  }
  if (controlled) return { controlled: true };
  if (
    input.match === "page" ||
    target.kind !== "web" ||
    !target.loopback ||
    !previous?.port ||
    previous.port === target.port
  )
    return null;
  const moved = open.filter(
    ({ page }) => page.kind === "web" && page.host === target.host && page.port === previous.port,
  );
  const tab =
    moved.find((entry) => entry.tab.tabId === previous.tabId) ??
    (moved.length === 1 ? moved[0] : undefined);
  if (!tab && moved.length > 1) return { ambiguous: true };
  return tab ? { tab: tab.tab, url: movePage(tab.url, input.url) } : null;
}

/** Loads `url` in an open tab; false when this runtime can't put that URL there. */
export async function showInPreviewTab(input: {
  readonly threadRef: ScopedThreadRef;
  readonly state: Pick<ThreadPreviewState, "desktopByTabId" | "serverEpoch">;
  readonly tab: PreviewSessionSnapshot;
  readonly url: string;
  readonly reloadServerTab: (tab: PreviewSessionSnapshot) => Promise<boolean>;
}): Promise<boolean> {
  const { state, tab, url } = input;
  const shown = shownUrl(state, tab);
  if (tab.runtime === "server" && !state.desktopByTabId[tab.tabId]) {
    // Only the tab's own surface navigates a streamed tab, so it reloads what it shows: fine for
    // a file whose older signature still has a while to run, not for a server on a new port.
    const page = shown === null ? null : previewPage(shown);
    const reloadable =
      sameUrl(url, shown) ||
      (page?.kind === "file" &&
        shown !== null &&
        samePreviewFile(shown, url) &&
        page.expiresAt - Date.now() > SIGNATURE_GRACE_MS);
    return reloadable && input.reloadServerTab(tab);
  }
  if (!previewBridge) return false;
  const runtimeTabId = previewRuntimeTabId(input.threadRef, state.serverEpoch, tab.tabId);
  try {
    if (sameUrl(url, shown)) await previewBridge.refresh(runtimeTabId);
    else await previewBridge.navigate(runtimeTabId, url);
  } catch {
    return false;
  }
  return true;
}
