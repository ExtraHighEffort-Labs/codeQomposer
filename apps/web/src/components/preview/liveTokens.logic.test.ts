import type { ProjectReadFileResult } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { readTokenScopes, replaceToken, saveToken, tokenFileCandidates } from "./liveTokens.logic";

const CSS = [
  '@import "tailwindcss";',
  "/* :root { --no: 1px; } */",
  "@theme inline {",
  "  --color-brand: oklch(60% 0.2 30); /* brand; main */",
  "}",
  "@layer base {",
  "  :root, :host {",
  "\t--accent:#2f6feb/* keep */;",
  "    --radius :  8px !important;",
  '    --icon: url("data:image/svg+xml;utf8,<svg/>}");',
  "    --radius: 6px;",
  "    --font-body: Georgia, serif",
  "  }",
  "  .dark { --accent: #000; }",
  "}",
  "@media (prefers-color-scheme: dark) { :root:not(.light) { --accent: #111; } }",
  ".card { --radius: 2px; }",
  ":root .card { --radius: 3px; }",
  ":root.dark .card, html[data-theme] > .card { --radius: 4px; }",
  ':root[data-theme="high contrast"].dark { --turn: 45deg; --column: 1fr; --half: calc(1turn / 2); --gap: calc(1rem * 2); }',
  "",
].join("\r\n");
const BASE = "@layer base › :root, :host";

const scopesOf = (css: string) =>
  readTokenScopes(css).map(({ label, tokens }) => [
    label,
    tokens.map(({ name, value, kind }) => `${name} ${kind} ${value}`),
  ]);

describe("the variables in a project's CSS", () => {
  it("lists each theme block apart, without a component's own variables", () => {
    expect(scopesOf(CSS)).toEqual([
      ["@theme inline", ["--color-brand color oklch(60% 0.2 30)"]],
      [BASE, ["--accent color #2f6feb", "--radius length 6px", "--font-body font Georgia, serif"]],
      ["@layer base › .dark", ["--accent color #000"]],
      ["@media (prefers-color-scheme: dark) › :root:not(.light)", ["--accent color #111"]],
      [':root[data-theme="high contrast"].dark', ["--gap length calc(1rem * 2)"]],
    ]);
  });

  it("changes one value and no other byte", () => {
    expect(replaceToken(CSS, { scope: BASE, name: "--accent" }, "#fff")).toBe(
      CSS.replace("#2f6feb", "#fff"),
    );
    expect(replaceToken(CSS, { scope: BASE, name: "--radius" }, "0px")).toBe(
      CSS.replace("6px", "0px"),
    );
    expect(replaceToken(CSS, { scope: "@layer base › .dark", name: "--accent" }, "red")).toBe(
      CSS.replace("#000", "red"),
    );
    expect(replaceToken(":root{--a:1px!important}", { scope: ":root", name: "--a" }, "2px")).toBe(
      ":root{--a:2px!important}",
    );
  });

  it("refuses a value that would swallow what follows", () => {
    for (const value of ["url(", '"', "1px /*", "1px\\", "1px; --b: 2px", ""])
      expect(replaceToken(CSS, { scope: BASE, name: "--accent" }, value), value).toBeNull();
  });

  it("puts tokens.css first and leaves out dependencies", () => {
    expect(
      tokenFileCandidates(
        [
          { path: "src/styles/tokens.css", kind: "file" },
          { path: "src/tokens.css.ts", kind: "file" },
          { path: "node_modules/kit/tokens.css", kind: "file" },
        ],
        [{ path: "app/globals.css" }, { path: "main.css" }, { path: "src/styles/tokens.css" }],
      ),
    ).toEqual(["src/styles/tokens.css", "main.css", "app/globals.css"]);
  });
});

/** A file that `meanwhile` changes between the read and the write, as an agent would. */
function disk(contents: string, meanwhile: Array<(css: string) => string> = []) {
  const state = { css: contents, writes: 0, writable: true };
  return {
    state,
    operations: {
      canPersist: () => state.writable,
      read: async (): Promise<ProjectReadFileResult> => ({
        relativePath: "tokens.css",
        contents: state.css,
        byteLength: state.css.length,
        truncated: false,
      }),
      write: async (next: string, expected: string) => {
        state.css = meanwhile.shift()?.(state.css) ?? state.css;
        if (state.css !== expected) return "conflict" as const;
        state.css = next;
        state.writes += 1;
        return "saved" as const;
      },
    },
  };
}

describe("saving a value while someone else edits the file", () => {
  const css = ":root { --radius: 8px; --gap: 4px; }\n";
  const radius = { scope: ":root", name: "--radius" };

  it("keeps their other changes and saves on top of them", async () => {
    const file = disk(css, [(text) => `/* theirs */\n${text.replace("4px", "6px")}`]);
    expect(await saveToken(file.operations, radius, "12px", ["8px"])).toMatchObject({
      status: "saved",
      previous: "8px",
    });
    expect(file.state.css).toBe("/* theirs */\n:root { --radius: 12px; --gap: 6px; }\n");
  });

  it("leaves a value the person has not seen, and reports it", async () => {
    const theirs = (text: string) => text.replace("8px", "20px");
    const file = disk(css, [theirs]);
    expect(await saveToken(file.operations, radius, "12px", ["8px"])).toEqual({
      status: "changed",
      current: "20px",
    });
    expect(file.state).toMatchObject({ css: theirs(css), writes: 0 });
    expect(await saveToken(file.operations, radius, "12px", ["20px"])).toMatchObject({
      status: "saved",
    });
  });

  it("writes nothing for a variable that is gone, a lost permission or a refused file", async () => {
    const gone = disk(":root { --gap: 4px; }");
    expect(await saveToken(gone.operations, radius, "12px", ["8px"])).toEqual({
      status: "missing",
    });
    const locked = disk(css);
    locked.state.writable = false;
    expect(await saveToken(locked.operations, radius, "12px", ["8px"])).toEqual({
      status: "readonly",
    });
    const refused = { ...disk(css).operations, write: async () => "conflict" as const };
    expect(await saveToken(refused, radius, "12px", ["8px"])).toEqual({ status: "failed" });
  });
});
