import { describe, expect, it } from "vite-plus/test";
import type { ProjectEntry } from "@t3tools/contracts";

import type { HarborConnection, HarborEvidence } from "./HarborTypes";
import {
  buildAwayCounts,
  buildChangedStatusMap,
  buildCodeWindow,
  buildVisibleTreeEntries,
  formatByteSize,
  formatRouteStatus,
  isSafePreviewDataUrl,
  resolveActiveWorkspaceTab,
  resolveSelectedWorkspaceFile,
  resolveSourceLanguage,
  tokenizeSourceLine,
} from "./HarborWorkspace.logic";

function connectionFixture(overrides?: Partial<HarborConnection>): HarborConnection {
  return {
    offlineClockMs: null,
    routes: [],
    selected: null,
    select: () => {},
    useRoute: () => {},
    probe: () => {},
    retry: () => {},
    canRetry: false,
    busy: false,
    attempt: null,
    maxAttempts: null,
    retrySeconds: null,
    activeLatencyMs: null,
    error: null,
    ...overrides,
  };
}

function evidenceFixture(overrides?: Partial<HarborEvidence>): HarborEvidence {
  return {
    agent: "",
    activity: "",
    lastFile: null,
    messages: [],
    command: null,
    approval: null,
    decide: () => {},
    deciding: false,
    error: null,
    loaded: true,
    ...overrides,
  };
}

describe("HarborWorkspace.logic", () => {
  it("tokenizes JSX syntax and carries block comments across lines", () => {
    const first = tokenizeSourceLine("/* start comment", "ts", false);
    expect(first.inBlockComment).toBe(true);
    expect(first.tokens).toEqual([{ kind: "cmt", text: "/* start comment", start: 0 }]);

    const second = tokenizeSourceLine(
      "still comment */ export const card = <FerryCard pier={2} />;",
      "ts",
      true,
    );
    expect(second.inBlockComment).toBe(false);
    expect(second.tokens.map(({ kind, text }) => ({ kind, text }))).toEqual([
      { kind: "cmt", text: "still comment */" },
      { kind: "plain", text: " " },
      { kind: "kw", text: "export" },
      { kind: "plain", text: " " },
      { kind: "kw", text: "const" },
      { kind: "plain", text: " card = " },
      { kind: "tag", text: "<FerryCard" },
      { kind: "plain", text: " " },
      { kind: "attr", text: "pier" },
      { kind: "plain", text: "={" },
      { kind: "num", text: "2" },
      { kind: "plain", text: "} />;" },
    ]);
  });

  it("does not treat equality operators as JSX attributes", () => {
    const result = tokenizeSourceLine("if (value === 10) return true;", "ts", false);
    expect(result.tokens.some((token) => token.kind === "attr")).toBe(false);
    expect(result.tokens.filter((token) => token.kind === "kw").map((t) => t.text)).toEqual([
      "if",
      "return",
      "true",
    ]);
  });

  it("windows large files around the selected line while preserving block comment state", () => {
    const source = [
      "/* header",
      ...Array.from({ length: 10 }, (_, idx) => `line ${idx + 2}`),
      "*/",
      "export const after = 42;",
      "const end = 99;",
    ].join("\n");

    const windowed = buildCodeWindow(source, "ts", 11, 5);
    expect(windowed.totalLines).toBe(14);
    expect(windowed.truncatedTop).toBe(true);
    expect(windowed.truncatedBottom).toBe(true);
    expect(windowed.startLine).toBe(9);
    expect(windowed.lines[0]?.number).toBe(9);
    expect(windowed.lines[0]?.tokens).toEqual([{ kind: "cmt", text: "line 9", start: 0 }]);
    const closingLine = windowed.lines.find((line) => line.number === 12);
    expect(closingLine?.tokens).toEqual([{ kind: "cmt", text: "*/", start: 0 }]);
    const codeLine = windowed.lines.find((line) => line.number === 13);
    expect(codeLine?.tokens[0]).toEqual({ kind: "kw", text: "export", start: 0 });
  });

  it("normalizes selected files, rejects traversal, and falls back when file is null", () => {
    expect(
      resolveSelectedWorkspaceFile({ path: "./src\\booking\\Card.tsx", line: 42 }, null, "/repo"),
    ).toEqual({ path: "src/booking/Card.tsx", line: 42 });

    expect(
      resolveSelectedWorkspaceFile(
        { path: "../outside.ts", line: 3 },
        { path: "src/fallback.ts", line: 8 },
        "/repo",
      ),
    ).toBeNull();

    expect(
      resolveSelectedWorkspaceFile(null, { path: "/repo/src/fallback.ts", line: -1 }, "/repo"),
    ).toEqual({ path: "src/fallback.ts", line: null });
  });

  it("orders directories before files and hides descendants of collapsed folders", () => {
    const entries: ProjectEntry[] = [
      { path: "vite.config.ts", kind: "file" },
      { path: "src/booking/FerryCard.tsx", kind: "file" },
      { path: "src", kind: "directory" },
      { path: "src/lib", kind: "directory" },
      { path: "src/lib/time.ts", kind: "file" },
      { path: "src/booking", kind: "directory" },
      { path: "package.json", kind: "file" },
    ];
    const visible = buildVisibleTreeEntries(
      entries,
      (dir) => dir === "src" || dir === "src/booking",
    );
    expect(visible.map((entry) => entry.path)).toEqual([
      "src",
      "src/booking",
      "src/booking/FerryCard.tsx",
      "src/lib",
      "package.json",
      "vite.config.ts",
    ]);
  });

  it("marks conflicted staging entries ahead of modified files", () => {
    const flags = buildChangedStatusMap(
      [{ path: "src/a.ts" }, { path: "src/b.ts" }],
      [
        { path: "src\\b.ts", staged: true, unstaged: true, conflicted: true },
        { path: "src/c.ts", staged: true, unstaged: false, conflicted: false },
      ],
    );
    expect(flags.get("src/a.ts")).toBe("M");
    expect(flags.get("src/b.ts")).toBe("!");
    expect(flags.get("src/c.ts")).toBe("M");
  });

  it("allows only base64 raster data URLs for the preview thumbnail", () => {
    const valid = "data:image/png;base64,iVBORw0KGgo=";
    expect(isSafePreviewDataUrl(valid)).toBe(valid);
    expect(isSafePreviewDataUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(isSafePreviewDataUrl("data:text/html;base64,PHNjcmlwdD4=")).toBeNull();
    expect(isSafePreviewDataUrl("https://example.com/shot.png")).toBeNull();
    expect(isSafePreviewDataUrl(null)).toBeNull();
  });

  it("maps tools, language labels, route status, byte sizes, and away counts", () => {
    expect(resolveActiveWorkspaceTab("preview")).toBe("preview");
    expect(resolveActiveWorkspaceTab("terminal")).toBe("terminal");
    expect(resolveActiveWorkspaceTab("files")).toBe("files");
    expect(resolveActiveWorkspaceTab("agent")).toBe("files");

    expect(resolveSourceLanguage("src/booking/FerryCard.tsx")).toEqual({
      lang: "ts",
      labelId: "tsx",
    });
    expect(resolveSourceLanguage("scripts/check.ps1")).toEqual({
      lang: "hash",
      labelId: "powershell",
    });
    expect(resolveSourceLanguage("README")).toEqual({
      lang: "plain",
      labelId: "text",
    });

    expect(
      formatRouteStatus(
        connectionFixture({
          selected: {
            id: "ts",
            name: "Tailscale",
            status: "Connected",
            note: "",
            tone: "ok",
            latencyMs: 24,
            usable: true,
          },
        }),
        "LAN",
        true,
      ),
    ).toBe("Tailscale · 24 ms");
    expect(formatRouteStatus(connectionFixture(), "LAN", false)).toBe("LAN");
    expect(formatRouteStatus(connectionFixture(), "", false)).toBeNull();

    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(2048)).toBe("2.0 KB");
    expect(formatByteSize(14 * 1024)).toBe("14 KB");

    const previous = evidenceFixture({
      command: { id: "prior", title: "test", status: "Done", finished: true, output: "", atMs: 10 },
    });
    expect(buildAwayCounts(previous, 10).hasCommand).toBe(true);
    expect(buildAwayCounts(previous, 11)).toEqual({
      messageCount: 0,
      hasCommand: false,
      hasApproval: false,
      hasAny: false,
    });
    expect(
      buildAwayCounts(
        evidenceFixture({
          messages: [{ id: "m1", atMs: 1, text: "done" }],
          approval: { id: "a1", title: "Run?", detail: "", atMs: 2, canDecide: true },
        }),
        1,
      ),
    ).toEqual({
      messageCount: 1,
      hasCommand: false,
      hasApproval: true,
      hasAny: true,
    });
  });
});
