import { describe, expect, it } from "vite-plus/test";

import { versionTargetMismatch } from "./PreviewVersionCapture.ts";

// The claims AssetAccess signs into a workspace page's URL; the signature itself isn't read here.
const assetUrl = (baseRelativePath: string, file: string, kind = "workspace-file") => {
  const claims = { version: 1, kind, workspaceRoot: "/repo", baseRelativePath, expiresAt: 1 };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `http://localhost:3773/api/assets/${payload}.c2lnbmF0dXJl/${file}`;
};

const DIFFERENT_SERVER = "The Preview tab shows a different local server.";
const DIFFERENT_PAGE = "The Preview tab shows a different page of this site.";
const NOT_THE_FILE = "The Preview tab is not showing this workspace file.";
const DIFFERENT_FILE = "The Preview tab shows a different file.";

describe("versionTargetMismatch", () => {
  it("matches a dev server by its loopback port and page, whatever query or slash it shows", () => {
    const cases: ReadonlyArray<readonly [string, string, number, string | null]> = [
      ["http://localhost:5173/", "/", 5173, null],
      ["http://127.0.0.1:5173/?tab=1#pricing", "/", 5173, null],
      ["http://[::1]:5173/", "/", 5173, null],
      ["http://app.localhost:5173/", "/", 5173, null],
      ["http://localhost/", "/", 80, null],
      ["https://localhost/", "/", 443, null],
      ["http://localhost:5173/docs/", "/docs", 5173, null],
      ["http://localhost:8080/index.html", "/", 8080, null],
      ["http://localhost:5173/caf%C3%A9", "/caf%C3%A9", 5173, null],
      ["http://localhost:5174/", "/", 5173, DIFFERENT_SERVER],
      ["http://192.168.1.5:5173/", "/", 5173, DIFFERENT_SERVER],
      ["https://example.com:5173/", "/", 5173, DIFFERENT_SERVER],
      ["http://localhost:5173/login", "/", 5173, DIFFERENT_PAGE],
      ["http://localhost:5173/Docs", "/docs", 5173, DIFFERENT_PAGE],
      ["about:blank", "/", 5173, "The Preview tab is not showing this site."],
      ["chrome-error://chromewebdata/", "/", 5173, "The Preview tab is not showing this site."],
    ];

    expect(
      cases.map(([url, route, port]) =>
        versionTargetMismatch(url, { root: "", route, port }, "linux"),
      ),
    ).toEqual(cases.map(([, , , expected]) => expected));
  });

  it("matches a workspace file by the page its signed URL serves, not by the URL", () => {
    const cases: ReadonlyArray<readonly [string, string, string, NodeJS.Platform, string | null]> =
      [
        [assetUrl("site", "index.html"), "site", "/index.html", "linux", null],
        [assetUrl(".", "index.html"), "", "/index.html", "linux", null],
        // A relative link keeps the opened page's token and changes the path after it.
        [assetUrl("site", "about.html"), "site", "/about.html", "linux", null],
        [assetUrl("site", "pages/caf%C3%A9.html"), "site", "/pages/caf%C3%A9.html", "linux", null],
        [assetUrl("Site", "Index.html"), "site", "/index.html", "win32", null],
        [assetUrl("Site", "Index.html"), "site", "/index.html", "linux", DIFFERENT_FILE],
        [assetUrl("site", "about.html"), "site", "/index.html", "linux", DIFFERENT_FILE],
        [assetUrl("other", "index.html"), "site", "/index.html", "linux", DIFFERENT_FILE],
        [assetUrl("site", ""), "site", "/index.html", "linux", NOT_THE_FILE],
        [
          assetUrl("site", "index.html", "workspace-file-exact"),
          "site",
          "/index.html",
          "linux",
          NOT_THE_FILE,
        ],
        [
          "http://localhost:3773/api/assets/not-a-token/index.html",
          "site",
          "/index.html",
          "linux",
          NOT_THE_FILE,
        ],
        ["http://localhost:5173/index.html", "site", "/index.html", "linux", NOT_THE_FILE],
      ];

    expect(
      cases.map(([url, root, route, platform]) =>
        versionTargetMismatch(url, { root, route, port: null }, platform),
      ),
    ).toEqual(cases.map(([, , , , expected]) => expected));
  });
});
