import { PreviewVersionError, type PreviewVersionSaveInput } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isLocalLoopbackHost, normalizeHostname } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ASSET_ROUTE_PREFIX } from "../assets/AssetAccess.ts";
import { base64UrlDecodeUtf8 } from "../auth/utils.ts";
import { ServerBrowser } from "./ServerBrowser.ts";

// Only the claims that place an HTML page; AssetAccess mints and verifies the rest.
const decodeWorkspacePage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ kind: Schema.Literal("workspace-file"), baseRelativePath: Schema.String }),
  ),
);

const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
};

/** A page within its site, so `/about/` is `/about` and `/index.html` is `/`. */
const pagePath = (path: string) => path.replace(/(^|\/)index\.html?$/i, "$1").replace(/\/+$/, "");

const isLocalHost = (hostname: string) => {
  const host = normalizeHostname(hostname);
  return isLocalLoopbackHost(host) || host === "0.0.0.0" || host.endsWith(".localhost");
};

/**
 * The workspace file a signed asset URL shows, relative to its workspace. A page reached from
 * the opened one by a relative link keeps the token and changes only the path after it.
 */
const workspaceFileOf = (pathname: string) => {
  if (!pathname.startsWith(`${ASSET_ROUTE_PREFIX}/`)) return null;
  const suffix = pathname.slice(ASSET_ROUTE_PREFIX.length + 1);
  const separator = suffix.indexOf("/");
  if (separator <= 0) return null;
  let claims;
  try {
    claims = decodeWorkspacePage(base64UrlDecodeUtf8(suffix.slice(0, separator).split(".")[0]!));
  } catch {
    return null;
  }
  const file = decoded(suffix.slice(separator + 1));
  if (Option.isNone(claims) || !file) return null;
  const base = claims.value.baseRelativePath;
  return base === "." ? file : `${base}/${file}`;
};

/**
 * Null when the page at `url` is the site page being saved, else why not, as one sentence. A
 * dev server is matched by its loopback port and path; a workspace file by the file its signed
 * asset URL serves, since each URL carries a fresh signature.
 */
export const versionTargetMismatch = (
  url: string,
  target: Pick<PreviewVersionSaveInput, "root" | "route" | "port">,
  platform: NodeJS.Platform,
): string | null => {
  const page = URL.parse(url);
  if (page === null || (page.protocol !== "http:" && page.protocol !== "https:"))
    return "The Preview tab is not showing this site.";
  const route = decoded(target.route) ?? target.route;
  if (target.port !== null) {
    const port = page.port === "" ? (page.protocol === "https:" ? 443 : 80) : Number(page.port);
    if (!isLocalHost(page.hostname) || port !== target.port)
      return "The Preview tab shows a different local server.";
    return pagePath(decoded(page.pathname) ?? page.pathname) === pagePath(route)
      ? null
      : "The Preview tab shows a different page of this site.";
  }
  const shown = workspaceFileOf(page.pathname);
  if (shown === null) return "The Preview tab is not showing this workspace file.";
  const expected = target.root === "" ? route.slice(1) : `${target.root}${route}`;
  // Windows file names ignore case, so a link may name the file in another case.
  const fold = (path: string) =>
    platform === "win32" ? pagePath(path).toLowerCase() : pagePath(path);
  return fold(shown) === fold(expected) ? null : "The Preview tab shows a different file.";
};

/**
 * A fresh frame of the server tab the version is saved from, or with a variant, of its page at
 * that device's size and region. Desktop tabs send their own.
 */
export const capturePreviewVersion = Effect.fn("PreviewVersionCapture.capturePreviewVersion")(
  function* (input: PreviewVersionSaveInput) {
    if (input.runtime !== "server" || input.desktopFrame !== null) {
      return yield* new PreviewVersionError({
        reason: "invalid",
        detail: "Only a server Preview tab is captured on the server.",
      });
    }
    const platform = yield* HostProcess.Platform;
    const browser = yield* ServerBrowser;
    return yield* browser.captureVersionFrame({
      threadId: input.threadId,
      tabId: input.tabId,
      profileId: input.profileId,
      checkTarget: (url) => versionTargetMismatch(url, input, platform),
      variant: input.variant && { device: input.variant.device, region: input.variant.region },
    });
  },
);
