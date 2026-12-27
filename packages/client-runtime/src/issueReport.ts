import { ISSUE_REPORT_REPOSITORY } from "@t3tools/contracts";
import {
  codeQomposerVersionName,
  isCodeQomposerBuild,
  reportedVersion,
} from "@t3tools/shared/releaseResource";

const REPOSITORY_URL = `https://github.com/${ISSUE_REPORT_REPOSITORY}`;

/** A file in `.github/ISSUE_TEMPLATE` whose one field has the id `report`. */
export const ISSUE_REPORT_TEMPLATE = "in-app-report.yml";
export const ISSUE_REPORT_FORM_URL = `${REPOSITORY_URL}/issues/new?template=${ISSUE_REPORT_TEMPLATE}`;
export const ISSUE_REPORT_SECURITY_URL = `${REPOSITORY_URL}/security/advisories/new`;

/** Every issue an account opened there, to look for a report that may be among them. */
export const issueReportsByUrl = (account: string) =>
  `${REPOSITORY_URL}/issues?${new URLSearchParams({ q: `is:issue author:${account}` })}`;

/** GitHub answers 414 past a length it does not document. */
export const ISSUE_REPORT_URL_MAX_LENGTH = 6_000;
/** Windows refuses to hand a longer address from the desktop app to the browser. */
export const ISSUE_REPORT_WINDOWS_APP_URL_MAX_LENGTH = 2_000;

/** What the app knows about itself. Each value still has to match its own pattern to be used. */
export interface IssueReportDiagnostics {
  readonly appVersion: string;
  readonly buildCommit?: string | undefined;
  readonly client: "desktop" | "browser" | "phone";
  readonly os: string;
  readonly osVersion?: string | undefined;
  readonly engine?: string | undefined;
  readonly engineMajor?: string | undefined;
  readonly serverOs?: string | undefined;
}

const APP_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,5}(?:-nightly\.\d{8}\.\d{1,6})?$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
// Three parts at most, so an IP address never passes for a version.
const OS_VERSION = /^\d{1,3}(?:\.\d{1,6}){0,2}$/;
const MAJOR = /^\d{1,4}$/;
const CLIENTS = new Map<string, string>([
  ["desktop", "Desktop app"],
  ["browser", "Browser"],
  ["phone", "Phone browser"],
]);
const SYSTEMS = new Set<string>(["macOS", "Windows", "Linux", "iOS", "Android", "ChromeOS"]);
const SERVER_SYSTEMS = new Map<string, string>([
  ["darwin", "macOS"],
  ["linux", "Linux"],
  ["windows", "Windows"],
]);
const ENGINES = new Set<string>([
  "Electron",
  "Chrome",
  "Edge",
  "Firefox",
  "Opera",
  "Safari",
  "Samsung Internet",
]);

const matching = (pattern: RegExp, value: string | undefined) =>
  value !== undefined && pattern.test(value) ? value : undefined;

/**
 * The lines a report may carry about this app and computer, in English for the maintainers. A
 * value outside its allowlist drops out instead of being cleaned up.
 */
export function issueReportDiagnosticLines(
  known: IssueReportDiagnostics,
  branded = isCodeQomposerBuild,
): ReadonlyArray<string> {
  const lines: Array<string> = [];
  const version = matching(APP_VERSION, known.appVersion);
  if (version !== undefined) {
    const commit = matching(COMMIT, known.buildCommit);
    const release = codeQomposerVersionName(version, branded);
    const build = [
      ...(release === undefined ? [reportedVersion(version, branded)] : []),
      ...(commit === undefined ? [] : [`build ${commit}`]),
    ].join(", ");
    lines.push(`App: codeQomposer ${release ?? "unreleased"}${build && ` (${build})`}`);
  }
  const client = CLIENTS.get(known.client);
  if (client !== undefined) lines.push(`Client: ${client}`);
  if (SYSTEMS.has(known.os)) {
    const osVersion = matching(OS_VERSION, known.osVersion);
    lines.push(`System: ${known.os}${osVersion === undefined ? "" : ` ${osVersion}`}`);
  }
  if (known.engine !== undefined && ENGINES.has(known.engine)) {
    const major = matching(MAJOR, known.engineMajor);
    lines.push(`Engine: ${known.engine}${major === undefined ? "" : ` ${major}`}`);
  }
  const serverOs = SERVER_SYSTEMS.get(known.serverOs ?? "");
  if (serverOs !== undefined && serverOs !== known.os) lines.push(`Server system: ${serverOs}`);
  return lines;
}

/** The public text of a report, the same for a post and for GitHub's own form. */
export function issueReportBody(report: {
  readonly happened: string;
  readonly steps: string;
  readonly diagnostics: ReadonlyArray<string>;
}): string {
  const steps = report.steps.trim();
  return [
    `## What happened\n\n${report.happened.trim()}`,
    ...(steps === "" ? [] : [`## Steps to reproduce\n\n${steps}`]),
    ...(report.diagnostics.length === 0
      ? []
      : [`## Diagnostics\n\n${report.diagnostics.map((line) => `- ${line}`).join("\n")}`]),
  ].join("\n\n");
}

/**
 * People and teams GitHub may notify, in the order they appear. An email address is neither. A
 * package such as npm/@types is listed too: a needless warning costs less than a missed one.
 */
export function issueReportMentions(body: string): ReadonlyArray<string> {
  const found = body.matchAll(/(?<![\w`])@[a-z\d](?:-?[a-z\d]){0,38}(?:\/[\w-]+)?/gi);
  return [...new Set(Array.from(found, ([mention]) => mention))];
}

/**
 * GitHub's own form with the report filled in. A report that does not fit is left out whole, so
 * nobody posts half of one; `filled` and `titled` say what they still have to paste.
 */
export function issueReportFormUrl(report: {
  readonly title: string;
  readonly body: string;
  readonly maxLength: number;
}): { readonly url: string; readonly filled: boolean; readonly titled: boolean } {
  const address = (fields: Record<string, string>) =>
    `${ISSUE_REPORT_FORM_URL}&${new URLSearchParams(fields)}`;
  const full = address({ title: report.title, report: report.body });
  if (full.length <= report.maxLength) return { url: full, filled: true, titled: true };
  const titled = address({ title: report.title });
  return titled.length <= report.maxLength
    ? { url: titled, filled: false, titled: true }
    : { url: ISSUE_REPORT_FORM_URL, filled: false, titled: false };
}
