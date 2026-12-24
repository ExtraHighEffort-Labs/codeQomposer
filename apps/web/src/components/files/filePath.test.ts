import { describe, expect, it } from "vite-plus/test";

import { fileBreadcrumbChildren, fileBreadcrumbs, fileTabTitles, joinHostPath } from "./filePath";

it("uses only the parent directories needed to tell open files apart", () => {
  const paths = [
    "src/api/index.ts",
    "src/app/index.ts",
    "C:\\lib\\api\\index.ts",
    "index.ts",
    "docs/readme.md",
  ];
  expect([...fileTabTitles(paths).values()]).toEqual([
    "src/api/index.ts",
    "app/index.ts",
    "lib/api/index.ts",
    "index.ts",
    "readme.md",
  ]);
  expect([...fileTabTitles(paths.slice(0, 2)).values()]).toEqual(["api/index.ts", "app/index.ts"]);
  expect(fileTabTitles([paths[0]!]).get(paths[0]!)).toBe("index.ts");
});

describe("fileBreadcrumbs", () => {
  it("starts host paths outside the workspace at the filesystem root", () => {
    expect(fileBreadcrumbs("t3code", "/tmp/t3-cleanup/report.md")).toEqual([
      { label: "tmp", path: "/tmp", kind: "directory" },
      { label: "t3-cleanup", path: "/tmp/t3-cleanup", kind: "directory" },
      { label: "report.md", path: "/tmp/t3-cleanup/report.md", kind: "file" },
    ]);
    expect(fileBreadcrumbs("t3code", "C:\\Temp\\report.md")).toEqual([
      { label: "C:", path: "C:\\", kind: "directory" },
      { label: "Temp", path: "C:\\Temp", kind: "directory" },
      { label: "report.md", path: "C:\\Temp\\report.md", kind: "file" },
    ]);
    expect(fileBreadcrumbs("t3code", "\\\\server\\share\\report.md").map((c) => c.path)).toEqual([
      "\\\\server",
      "\\\\server\\share",
      "\\\\server\\share\\report.md",
    ]);
  });
});

describe("literal tilde project folders", () => {
  it("keeps breadcrumb labels plain and project navigation workspace-relative", () => {
    expect(fileBreadcrumbs("project", "./~/notes.txt")).toEqual([
      { label: "project", path: "", kind: "project" },
      { label: "~", path: "~", kind: "directory" },
      { label: "notes.txt", path: "./~/notes.txt", kind: "file" },
    ]);
  });
});

describe("fileBreadcrumbChildren", () => {
  const entries = [
    { path: "README.md", kind: "file" as const },
    { path: "src", kind: "directory" as const },
    { path: "src-old", kind: "directory" as const },
    { path: "src/index.ts", kind: "file" as const },
    { path: "src/lib", kind: "directory" as const },
    { path: "src/lib/file10.ts", kind: "file" as const },
    { path: "src/lib/file2.ts", kind: "file" as const },
    { path: "src-old/index.ts", kind: "file" as const },
  ];

  it("honors segment boundaries and sorts folders before files", () => {
    expect(fileBreadcrumbChildren(entries, "src")).toEqual([
      { path: "src/lib", kind: "directory", label: "lib" },
      { path: "src/index.ts", kind: "file", label: "index.ts" },
    ]);
  });
});

describe("joinHostPath", () => {
  it("joins a slash-spelled Windows drive root with one separator", () => {
    expect(joinHostPath("C:/", "src/index.ts")).toBe("C:\\src\\index.ts");
    expect(joinHostPath("/home/a\\b", "c.ts")).toBe("/home/a\\b/c.ts");
  });
});
