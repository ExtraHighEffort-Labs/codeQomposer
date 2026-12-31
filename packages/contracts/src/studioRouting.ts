import type { ProjectRole } from "./roles.ts";

export type StudioRecipientError = "unknown" | "ambiguous" | "empty" | "multiple" | "unavailable";
export type StudioRecipient =
  | { readonly role: ProjectRole; readonly text: string }
  | { readonly error: StudioRecipientError };

const code = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
const url = /https?:\/\/\S+/gi;
// Latin only, so an address is skipped while a mention right after Chinese or Japanese text counts.
const insideWord = /[\p{Script=Latin}\p{N}_]$/u;
const nameContinues = /^(?:[\p{L}\p{M}\p{N}_]|[-.][\p{L}\p{N}_])/u;
const packageScope = /^@[\w.~-]+\/\w/;

type Match = { readonly end: number; readonly found: ProjectRole | StudioRecipientError };

/** The longest name or slug at `at`, so "@Lead Dev" never reaches a role called "Lead". */
function matchRole(roles: readonly ProjectRole[], text: string, at: number): Match | null {
  let length = 0;
  let matches: { readonly role: ProjectRole; readonly slug: boolean }[] = [];
  for (const role of roles) {
    for (const label of new Set([role.name.normalize("NFC"), role.name, role.slug])) {
      if (label.length < length) continue;
      const end = at + 1 + label.length;
      const written = text.slice(at + 1, end);
      if (written.toLowerCase() !== label.toLowerCase()) continue;
      if (nameContinues.test(text.slice(end, end + 3))) continue;
      if (label.length > length) matches = [];
      length = label.length;
      matches.push({ role, slug: written === role.slug });
    }
  }
  if (matches.length === 0) return null;
  const end = at + 1 + length;
  const active = matches.filter(({ role }) => !role.archived);
  if (active.length === 0) return { end, found: "unavailable" };
  // Names can repeat but slugs cannot, so an exact slug still reaches one of two namesakes.
  const [first, second] = [...new Set(active.map(({ role }) => role))];
  const exact = active.find(({ slug }) => slug)?.role ?? (second ? undefined : first);
  return { end, found: exact ?? "ambiguous" };
}

function withoutMention(text: string, start: number, end: number) {
  const before = text.slice(0, start);
  const after = text.slice(end);
  if (before.trim() === "") return after.replace(/^\s*[,:]?/, "").trim();
  // "@Reviewer's notes" needs the name to stay readable.
  if (/^['’]\p{L}/u.test(after)) return (before + text.slice(start + 1)).trim();
  return (/^(?:\s|[,.;:!?]|$)/.test(after) ? before.replace(/[ \t]$/, "") : before)
    .concat(after)
    .trim();
}

/**
 * The one role a team message goes to, and the message without the mention that chose it.
 * Any mention that is not clearly one active role is an error, never a guess. Code and links are not
 * read for mentions. A read-only role is reached only by name.
 */
export function resolveStudioRecipient(
  roles: readonly ProjectRole[],
  text: string,
): StudioRecipient {
  const prose = text
    .replace(code, (span) => " ".repeat(span.length))
    .replace(url, (link) => " ".repeat(link.length));
  let chosen: { readonly role: ProjectRole; readonly start: number; readonly end: number } | null =
    null;
  let several = false;
  for (let at = prose.indexOf("@"); at >= 0; at = prose.indexOf("@", at + 1)) {
    if (insideWord.test(prose.slice(Math.max(0, at - 2), at))) continue;
    const match = matchRole(roles, prose, at);
    if (!match) {
      const rest = prose.slice(at, at + 256);
      if (/^@[\p{L}\p{N}_]/u.test(rest) && !packageScope.test(rest)) return { error: "unknown" };
      continue;
    }
    if (typeof match.found === "string") return { error: match.found };
    if (chosen && chosen.role !== match.found) several = true;
    chosen ??= { role: match.found, start: at, end: match.end };
    at = match.end - 1;
  }
  if (several) return { error: "multiple" };
  if (chosen) {
    const rest = withoutMention(text, chosen.start, chosen.end);
    return rest ? { role: chosen.role, text: rest } : { error: "empty" };
  }
  const rest = text.trim();
  if (!rest) return { error: "empty" };
  const writable = roles.filter((role) => !role.archived && role.permissionMode !== "read-only");
  const role = writable.find(({ slug }) => slug === "lead-dev") ?? writable[0];
  return role ? { role, text: rest } : { error: "unavailable" };
}

/** What to write after "@" to reach `role`: its name, or its slug when another role shares the name. */
export function studioMentionName(roles: readonly ProjectRole[], role: ProjectRole): string {
  const sent = resolveStudioRecipient(roles, `@${role.name} .`);
  return "role" in sent && sent.role.id === role.id && sent.text === "." ? role.name : role.slug;
}
