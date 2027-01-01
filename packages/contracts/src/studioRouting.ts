import type { ProjectRole, RoleTeam, StudioSendInput } from "./roles.ts";

export type StudioRecipientError = "unknown" | "ambiguous" | "empty" | "unavailable";
export type StudioRecipient =
  | { readonly role: ProjectRole; readonly text: string }
  | { readonly error: StudioRecipientError };

const nameContinues = /^(?:[\p{L}\p{M}\p{N}_]|[-.][\p{L}\p{N}_])/u;
const packageScope = /^@[\w.~-]+\/\w/;
const possessive = /^['’]\p{L}/u;

/** Part of a name, such as "lead" or "designer". Any run of its words counts. */
function shortNames({ name, slug }: ProjectRole) {
  const short = new Set<string>();
  for (const label of [name.normalize("NFC"), slug]) {
    const words = label.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
    for (let from = 0; from < words.length; from += 1) {
      for (let to = from + 1; to <= words.length; to += 1) {
        const run = words.slice(from, to);
        if (!run.some((word) => /\p{L}{2}/u.test(word))) continue;
        short.add(run.join(" "));
        short.add(run.join("-"));
      }
    }
  }
  // The built-in lead is called "Lead Dev". People write it out.
  if (slug === "lead-dev") short.add("lead developer").add("lead-developer");
  return short;
}

type Match = { readonly end: number; readonly found: ProjectRole | StudioRecipientError };

/**
 * The longest name at the start of `text`, so "@Lead Dev" never reaches a role called "Lead". A
 * full name or slug comes before a short name of the same length.
 */
function matchRole(roles: readonly ProjectRole[], text: string): Match | null {
  let length = 0;
  let matches: { readonly role: ProjectRole; readonly slug: boolean; readonly full: boolean }[] =
    [];
  const consider = (role: ProjectRole, label: string, full: boolean) => {
    if (label.length < length) return;
    const end = 1 + label.length;
    const written = text.slice(1, end);
    if (written.toLowerCase() !== label.toLowerCase()) return;
    if (nameContinues.test(text.slice(end, end + 3))) return;
    if (label.length > length) matches = [];
    length = label.length;
    matches.push({ role, slug: written === role.slug, full });
  };
  for (const role of roles) {
    for (const label of new Set([role.name.normalize("NFC"), role.name, role.slug])) {
      consider(role, label, true);
    }
    // An archived role keeps its full name, but never makes a short one ambiguous.
    if (!role.archived) for (const label of shortNames(role)) consider(role, label, false);
  }
  if (matches.length === 0) return null;
  const end = 1 + length;
  if (matches.some(({ full }) => full)) matches = matches.filter(({ full }) => full);
  const active = matches.filter(({ role }) => !role.archived);
  if (active.length === 0) return { end, found: "unavailable" };
  // Names can repeat but slugs cannot, so an exact slug still reaches one of two namesakes.
  const [first, second] = [...new Set(active.map(({ role }) => role))];
  const exact = active.find(({ slug }) => slug)?.role ?? (second ? undefined : first);
  return { end, found: exact ?? "ambiguous" };
}

/** The mention a message opens with, or null when it opens with anything else. */
function openingMention(roles: readonly ProjectRole[], text: string): Match | null {
  if (!text.startsWith("@")) return null;
  const match = matchRole(roles, text);
  // "@Reviewer's notes" is about the reviewer.
  if (match) return possessive.test(text.slice(match.end)) ? null : match;
  const start = text.slice(0, 256);
  return /^@[\p{L}\p{N}_]/u.test(start) && !packageScope.test(start)
    ? { end: 0, found: "unknown" }
    : null;
}

const afterMention = (message: string, { end }: Match) =>
  message.slice(end).replace(/^\s*[,:]?\s*/, "");

/** A message without the mention it opens with, for sending it to someone else. */
export function studioMessageBody(roles: readonly ProjectRole[], text: string): string {
  const message = text.trimStart();
  const mention = openingMention(roles, message);
  return mention?.end ? afterMention(message, mention) : text;
}

/**
 * Whether a role is called a reviewer. A reviewer can have any access, so read-only alone does not
 * tell who reviews. "Previewer" is not one.
 */
export const isNamedReviewer = ({ slug, name }: Pick<ProjectRole, "slug" | "name">) =>
  [slug, name].some((label) => /(?<!p)reviewer/i.test(label));

/** Who answers a message that opens with no mention, while nobody has been chosen. */
function defaultRole(roles: readonly ProjectRole[]) {
  const writable = roles.filter((role) => !role.archived && role.permissionMode !== "read-only");
  const builders = writable.filter((role) => !isNamedReviewer(role));
  return builders.find(({ slug }) => slug === "lead-dev") ?? builders[0] ?? writable[0];
}

/**
 * Only the leading mention addresses a message. Without one, use the selected role or default
 * to a builder before a reviewer. Read-only roles require an explicit recipient.
 */
export function resolveStudioRecipient(
  roles: readonly ProjectRole[],
  text: string,
  targetRoleId?: string,
): StudioRecipient {
  const message = text.trim();
  const mention = openingMention(roles, message);
  if (mention) {
    if (typeof mention.found === "string") return { error: mention.found };
    const rest = afterMention(message, mention);
    return rest ? { role: mention.found, text: rest } : { error: "empty" };
  }
  if (!message) return { error: "empty" };
  const role =
    targetRoleId === undefined
      ? defaultRole(roles)
      : roles.find(({ id, archived }) => id === targetRoleId && !archived);
  return role ? { role, text: message } : { error: "unavailable" };
}

/**
 * The post in a form its host understands, or null when it reaches no one. An older host reads the
 * recipient from the text, so the text names it. That host refuses a post that also mentions someone
 * else, which is better than one that reaches them instead.
 */
export function studioPostFor(
  team: Pick<RoleTeam, "roles" | "studioTarget">,
  post: StudioSendInput,
): StudioSendInput | null {
  if (team.studioTarget) return post;
  const { delivery: _, targetRoleId, ...rest } = post;
  const sent = resolveStudioRecipient(team.roles, post.text, targetRoleId);
  // A slug is never shared, and the colon keeps the message out of a longer role name.
  return "role" in sent ? { ...rest, text: `@${sent.role.slug}: ${sent.text}` } : null;
}

/** What to write after "@" to reach `role`: its name, or its slug when another role shares the name. */
export function studioMentionName(roles: readonly ProjectRole[], role: ProjectRole): string {
  const sent = resolveStudioRecipient(roles, `@${role.name} .`);
  return "role" in sent && sent.role.id === role.id && sent.text === "." ? role.name : role.slug;
}
