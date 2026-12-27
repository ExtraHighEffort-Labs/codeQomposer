// oxlint-disable-next-line effecttsgo/node-builtin-import -- Reads the issue form that ships beside the source.
import * as NodeFS from "node:fs";
import { ISSUE_REPORT_FORM_LABEL } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ISSUE_REPORT_TEMPLATE,
  ISSUE_REPORT_URL_MAX_LENGTH,
  type IssueReportDiagnostics,
  issueReportBody,
  issueReportDiagnosticLines,
  issueReportFormUrl,
  issueReportMentions,
} from "./issueReport.ts";

const known: IssueReportDiagnostics = {
  appVersion: "0.1.0",
  buildCommit: "8d98a8fd71b",
  client: "desktop",
  os: "Windows",
  osVersion: "11",
  engine: "Electron",
  engineMajor: "43",
  serverOs: "linux",
};

describe("issueReportDiagnosticLines", () => {
  it("lists only the allowlisted facts", () => {
    expect(issueReportDiagnosticLines(known, true)).toEqual([
      "App: codeQomposer 0.1.0 (build 8d98a8fd71b)",
      "Client: Desktop app",
      "System: Windows 11",
      "Engine: Electron 43",
      "Server system: Linux",
    ]);
    // The same number on a source build is T3 Code's, not a codeQomposer release.
    expect(issueReportDiagnosticLines({ appVersion: "0.1.0", client: "phone", os: "iOS" })).toEqual(
      [
        "App: codeQomposer unreleased (based on T3 Code 0.1.0)",
        "Client: Phone browser",
        "System: iOS",
      ],
    );
    expect(issueReportDiagnosticLines({ ...known, serverOs: "windows" })).toHaveLength(4);
  });

  it.each([
    "C:\\Users\\kai\\secret-project",
    "/home/kai/secret-project",
    "kai",
    "192.168.1.20",
    "https://kai.example.test/?token=abc",
    "0.1.0 /home/kai",
    "0.1.0-kai",
    "11\nkai",
    "constructor",
  ])("drops %j wherever it turns up", (hostile) => {
    const fields = Object.keys(known) as Array<keyof IssueReportDiagnostics>;
    for (const field of fields) {
      const lines = issueReportDiagnosticLines({ ...known, [field]: hostile });
      expect(lines.join("\n"), field).not.toContain(hostile);
      expect(lines.join("\n"), field).not.toMatch(/kai|secret|192\.168/);
    }
    const all = Object.fromEntries(fields.map((field) => [field, hostile]));
    expect(issueReportDiagnosticLines({ ...known, ...all })).toEqual([]);
  });
});

it("fills the form GitHub serves from the repository's own template", () => {
  const template = NodeFS.readFileSync(
    new URL(`../../../.github/ISSUE_TEMPLATE/${ISSUE_REPORT_TEMPLATE}`, import.meta.url),
    "utf8",
  );
  expect(template.match(/^ {4}id: .+$/gm)).toEqual(["    id: report"]);
  expect(template).toContain(`\n      label: ${ISSUE_REPORT_FORM_LABEL}\n`);
  expect(template.match(/^ {2}- type: .+$/gm)).toEqual([
    "  - type: markdown",
    "  - type: textarea",
  ]);

  const title = '50% & "more" + `x` 🚲';
  const body = issueReportBody({
    happened: " It #stopped?\nTwice. ",
    steps: "1. Open\n2. Wait",
    diagnostics: ["Client: Browser"],
  });
  expect(body).toBe(
    "## What happened\n\nIt #stopped?\nTwice.\n\n## Steps to reproduce\n\n1. Open\n2. Wait\n\n## Diagnostics\n\n- Client: Browser",
  );
  const { url, filled } = issueReportFormUrl({
    title,
    body,
    maxLength: ISSUE_REPORT_URL_MAX_LENGTH,
  });
  const parsed = new URL(url);
  expect(filled).toBe(true);
  expect(parsed.origin + parsed.pathname).toBe(
    "https://github.com/ExtraHighEffort-Labs/codeQomposer/issues/new",
  );
  expect([...parsed.searchParams]).toEqual([
    ["template", "in-app-report.yml"],
    ["title", title],
    ["report", body],
  ]);
});

it("leaves a report out of the address whole rather than cutting it", () => {
  const long = issueReportFormUrl({ title: "Long", body: "é".repeat(1_000), maxLength: 6_000 });
  expect(long).toMatchObject({ filled: false, titled: true });
  expect([...new URL(long.url).searchParams.keys()]).toEqual(["template", "title"]);
  const both = issueReportFormUrl({ title: "漢".repeat(256), body: "Short", maxLength: 2_000 });
  expect(both).toMatchObject({ filled: false, titled: false });
  expect([...new URL(both.url).searchParams.keys()]).toEqual(["template"]);
});

it("names the people and teams GitHub would notify, and no email addresses", () => {
  expect(
    issueReportMentions(
      "@kai and (@acme/web) saw kai@example.test, `@code` and @kai again. cc @alice/@bob.@cy --@dee",
    ),
  ).toEqual(["@kai", "@acme/web", "@alice", "@bob", "@cy", "@dee"]);
});
