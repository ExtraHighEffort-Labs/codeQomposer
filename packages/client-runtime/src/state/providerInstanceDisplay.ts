import {
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import { graphemeCutIndex } from "@t3tools/shared/String";

function humanizeSlug(slug: string): string {
  return slug
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function driverLabel(driver: ProviderDriverKind): string {
  return PROVIDER_DISPLAY_NAMES[driver] ?? humanizeSlug(driver);
}

export function resolveProviderInstanceDisplayName(
  snapshot: Pick<ServerProvider, "instanceId" | "driver" | "displayName">,
): string {
  const trimmedSnapshotName = snapshot.displayName?.trim();
  const kindLabel = driverLabel(snapshot.driver);
  if (trimmedSnapshotName && trimmedSnapshotName !== kindLabel) return trimmedSnapshotName;
  if (snapshot.instanceId !== defaultInstanceIdForDriver(snapshot.driver)) {
    const humanized = humanizeSlug(snapshot.instanceId);
    if (humanized.length > 0) return humanized;
  }
  return trimmedSnapshotName || kindLabel;
}

// Stripping punctuation from "#️⃣ Work" leaves marks that cannot supply an initial.
const hasVisibleGlyph = (text: string) => /[^\p{M}\u200d]/u.test(text);

/** Whether text holds an address someone signs in with, such as an email. */
export function containsSignInAddress(text: string): boolean {
  return /\S@\S/u.test(text);
}

/** An instance ID keeps the words of its first name, so it can spell out an address too. */
function isSignInOrGeneratedName(name: string, email: string | undefined): boolean {
  const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return (
    containsSignInAddress(name) ||
    (email !== undefined && letters(name).includes(letters(email))) ||
    /[0-9a-f]{8}([ -][0-9a-f]{4}){3}/iu.test(name)
  );
}

/**
 * The names pickers show, in the order given: never a sign-in address, and never the same
 * for two accounts of one provider.
 */
export function resolveProviderInstanceDisplayNames(
  snapshots: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "driver" | "displayName"> & {
      readonly auth?: Partial<Pick<ServerProvider["auth"], "email" | "status">> | undefined;
    }
  >,
): string[] {
  const names = snapshots.map((snapshot) => {
    const label = driverLabel(snapshot.driver);
    const chosen = snapshot.displayName?.trim();
    if (snapshot.auth?.status === "unauthenticated" && (!chosen || chosen === label)) return label;
    const name = resolveProviderInstanceDisplayName(snapshot);
    return isSignInOrGeneratedName(name, snapshot.auth?.email) ? label : name;
  });
  const keyOf = (name: string, index: number) =>
    `${snapshots[index]!.driver}\u0000${name.toLowerCase()}`;
  const taken = new Set(names.map(keyOf));
  const shown = new Set<string>();
  const nameAccount = (index: number) => {
    const name = names[index]!;
    if (shown.has(keyOf(name, index))) {
      let count = 2;
      while (taken.has(keyOf(`${name} ${count}`, index))) count += 1;
      names[index] = `${name} ${count}`;
      taken.add(keyOf(names[index], index));
    }
    shown.add(keyOf(name, index));
  };
  // The default account keeps the plain name, though the server can list it after the others.
  const isDefault = snapshots.map(
    ({ driver, instanceId }) => instanceId === defaultInstanceIdForDriver(driver),
  );
  for (const index of names.keys()) if (isDefault[index]) nameAccount(index);
  for (const index of names.keys()) if (!isDefault[index]) nameAccount(index);
  return names;
}

/** The name pickers show for one instance, or its ID while the server does not list it. */
export function providerInstanceName(
  snapshots: Parameters<typeof resolveProviderInstanceDisplayNames>[0],
  instanceId: ProviderInstanceId,
): string {
  const index = snapshots.findIndex((snapshot) => snapshot.instanceId === instanceId);
  return resolveProviderInstanceDisplayNames(snapshots)[index] ?? instanceId;
}

/** What else people call a provider, so "ChatGPT - Work" reads as "Work" under Codex. */
const PROVIDER_ALIASES: Readonly<Record<string, ReadonlyArray<string>>> = {
  claudeAgent: ["Claude Code"],
  codex: ["ChatGPT"],
};

interface ProviderAccount {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly snapshot: Pick<ServerProvider, "auth">;
}

/** A registry agent or text generator is its own product, so its whole name is the provider. */
function accountProvider({ driverKind, displayName }: ProviderAccount): string {
  return (driverKind === "acpRegistry" ? null : PROVIDER_DISPLAY_NAMES[driverKind]) ?? displayName;
}

function accountNickname(account: ProviderAccount, resolve: M): string | undefined {
  const { driverKind, displayName, snapshot } = account;
  const product = PROVIDER_DISPLAY_NAMES[driverKind];
  if (product === undefined || accountProvider(account) !== product) return undefined;
  const providerNames = [product, humanizeSlug(driverKind), ...(PROVIDER_ALIASES[driverKind] ?? [])]
    .sort((left, right) => right.length - left.length)
    .join("|");
  // It can repeat: the ID claudeAgent_claude_work reads "Claude Agent Claude Work".
  const prefix = new RegExp(`^(?:(?:${providerNames})(?:[\\s\\p{Pd}:·|/,_]+|$))+`, "iu");
  const nickname = displayName.replace(prefix, "").replace(/^\((.+)\)$/u, "$1");
  if (/^\d+$/u.test(nickname)) return resolve(msg`Account ${{ number: nickname }}`);
  if (nickname) return nickname;
  return snapshot.auth.email || snapshot.auth.label
    ? resolve(msg({ context: "nickname of a provider's default account" })`Main`)
    : undefined;
}

/** What a picker prints about an account. Who is signed in stays in settings. */
export function providerAccountLabel(
  account: ProviderAccount,
  accounts: ReadonlyArray<ProviderAccount>,
  resolve: M = mSource,
): {
  readonly provider: string;
  readonly nickname: string | undefined;
  /** Both on one line, such as "Claude · Work". */
  readonly name: string;
  readonly plan: string | undefined;
} {
  const provider = accountProvider(account);
  const shortName = accountNickname(account, resolve);
  const isShared = accounts.some(
    (other) =>
      other.instanceId !== account.instanceId &&
      other.driverKind === account.driverKind &&
      accountNickname(other, resolve)?.toLowerCase() === shortName?.toLowerCase(),
  );
  const fullName = account.displayName === provider ? undefined : account.displayName;
  const nickname = isShared ? fullName : shortName;
  const { label, status } = account.snapshot.auth;
  // Cursor follows the sign-in method with the name its owner gave the API key.
  const plan = status === "unauthenticated" ? undefined : label?.replace(/\s*\([^()]*\)$/u, "");
  return {
    provider,
    nickname,
    name: nickname ? `${provider} · ${nickname}` : provider,
    plan: plan && !containsSignInAddress(plan) ? plan : undefined,
  };
}

/** Whole user-perceived characters: a flag, a joined or skin-toned emoji, or a letter with its marks. */
export function providerInstanceGlyphs(text: string): string[] {
  const characters = Array.from(text);
  const ends = [...characters.keys(), characters.length].filter(
    (end) => end > 0 && (end === characters.length || graphemeCutIndex(characters, end) === end),
  );
  return ends
    .map((end, index) => characters.slice(ends[index - 1] ?? 0, end).join(""))
    .filter(hasVisibleGlyph);
}

function providerInstanceWords(label: string): string[] {
  // Punctuation separates words so "Codex (hub)" reads CH, not C(. An apostrophe
  // inside a word stays ("Theo's Codex" is TC); a quoting one does not
  // ("Codex 'hub'" is CH). A single camel-case word splits at its humps, so
  // "ClaudeProx" is CP, but "ClaudeProx Work" keeps its own words and is CW.
  const toWords = (text: string) =>
    text
      .split(/\s+/u)
      .map((word) => word.replace(/^['’]+|['’]+$/gu, ""))
      .filter(hasVisibleGlyph);
  let words = toWords(label.normalize("NFC").replace(/[^\P{P}'’]+/gu, " "));
  if (words.length === 1) words = toWords(words[0]!.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"));
  return words;
}

export function providerInstanceInitials(label: string): string {
  const words = providerInstanceWords(label);
  if (words.length === 0) return "";
  if (words.length === 1)
    return providerInstanceGlyphs(words[0]!).slice(0, 2).join("").toUpperCase();
  return words
    .slice(0, 2)
    .map((word) => providerInstanceGlyphs(word)[0]?.toUpperCase() ?? "")
    .join("");
}

type ProviderInstanceInitialsEntry = ProviderInstanceBadgeEntry & {
  readonly instanceId: string;
  readonly displayName: string;
};

/** Pairs that tell one of several same-initials siblings apart, best first. */
function distinguishingInitials(
  entry: ProviderInstanceInitialsEntry,
  group: ReadonlyArray<ProviderInstanceInitialsEntry>,
): string[] {
  const [first = [], ...rest] = group.map((candidate) =>
    providerInstanceWords(candidate.displayName).map((word) => word.toLowerCase()),
  );
  let shared = 0;
  while (shared < first.length && rest.every((words) => words[shared] === first[shared])) shared++;
  const words = providerInstanceWords(entry.displayName);
  const ownWords = words.slice(shared);
  if (shared === 0 || ownWords.length === 0) return [];
  const firstGlyph = (word: string) => providerInstanceGlyphs(word)[0]?.toUpperCase() ?? "";
  return [
    providerInstanceInitials(ownWords.join(" ")),
    firstGlyph(words[0]!) + firstGlyph(ownWords[0]!),
    firstGlyph(words[shared - 1]!) + firstGlyph(ownWords[0]!),
  ];
}

/**
 * Siblings sharing a logo can share initials too ("Job Harness · Owen" and "Job Harness · Angel"
 * are both JH), so their badges drop the words they all start with and read OW and AN. Every
 * sibling is assigned at once, reserving each pick, so no two badges end up on the same pair.
 */
export function resolveProviderInstanceInitials(
  entry: ProviderInstanceInitialsEntry,
  entries: Iterable<ProviderInstanceInitialsEntry>,
): string {
  const initials = providerInstanceInitials(entry.displayName);
  const siblings = Array.from(entries).filter((candidate) => isBadgeSibling(entry, candidate));
  const siblingInitials = siblings.map((sibling) => providerInstanceInitials(sibling.displayName));
  const taken = new Set(siblingInitials);
  for (const [index, sibling] of siblings.entries()) {
    const own = siblingInitials[index]!;
    const group = siblings.filter((_, other) => siblingInitials[other] === own);
    const resolved =
      group.length > 1
        ? (distinguishingInitials(sibling, group).find(
            (candidate) => candidate && !taken.has(candidate),
          ) ?? own)
        : own;
    taken.add(resolved);
    if (sibling.instanceId === entry.instanceId) return resolved;
  }
  return initials;
}

export function normalizeProviderAccentColor(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return /^#[0-9a-fA-F]{6}$/u.test(trimmed) ? trimmed : undefined;
}

export function providerAccentForegroundColor(accentColor: string) {
  const linearChannel = (offset: number) => {
    const value = Number.parseInt(accentColor.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * linearChannel(1) + 0.7152 * linearChannel(3) + 0.0722 * linearChannel(5);
  const blackContrast = (luminance + 0.05) / 0.05;
  const whiteContrast = 1.05 / (luminance + 0.05);
  return blackContrast >= whiteContrast ? "#000000" : "#ffffff";
}

/**
 * Size of the initials tab beside a provider logo, in px. Web and mobile both read it so the
 * tab looks the same. The letters stay at 9px or more; smaller text is not readable.
 */
export function providerInstanceTabMetrics(iconSize: number) {
  const large = iconSize >= 18;
  return {
    height: large ? 13 : 12,
    fontSize: large ? 10 : 9,
    paddingHorizontal: 3,
    /** Fixed width in a "corner" slot, so the space kept beside the slot fits any initials. */
    cornerWidth: 22,
    borderRadius: 4,
    /** How far the tab sits over the logo's right edge. */
    overlap: 4,
    /** How far the tab hangs below the logo. */
    drop: 3,
    /** Width of the surface-colored ring that separates the tab from the logo. */
    ring: 1.5,
  } as const;
}

interface ProviderInstanceBadgeEntry {
  readonly driverKind: ProviderDriverKind;
  readonly acpRegistryAgentId?: string | undefined;
  readonly enabled: boolean;
}

/** Instances whose logos look alike, so only their badges tell them apart. */
function isBadgeSibling(entry: ProviderInstanceBadgeEntry, candidate: ProviderInstanceBadgeEntry) {
  if (candidate.driverKind !== entry.driverKind) return false;
  // Historical threads still need to distinguish accounts that are all disabled.
  if (entry.enabled && !candidate.enabled) return false;
  return (
    entry.driverKind !== "acpRegistry" || candidate.acpRegistryAgentId === entry.acpRegistryAgentId
  );
}

export function shouldShowInstanceBadge(
  entry: ProviderInstanceBadgeEntry & { readonly accentColor?: string | undefined },
  entries: Iterable<ProviderInstanceBadgeEntry>,
): boolean {
  if (normalizeProviderAccentColor(entry.accentColor)) return true;
  let sharedProviderCount = 0;
  for (const candidate of entries) {
    if (isBadgeSibling(entry, candidate) && ++sharedProviderCount > 1) return true;
  }
  return false;
}

type ProviderReadinessSnapshot = Pick<
  ServerProvider,
  "status" | "installed" | "auth" | "models" | "subProviders" | "modelsRetained"
>;

/** A warning still offers the models of sub-providers that report no problem of their own. */
export function isProviderSnapshotHealthy(snapshot: ProviderReadinessSnapshot): boolean {
  if (snapshot.status === "ready") return true;
  if (snapshot.status !== "warning") return false;
  const usable = new Set(
    snapshot.subProviders?.flatMap((subProvider) =>
      subProvider.unavailableReason === undefined ? [subProvider.name] : [],
    ),
  );
  return snapshot.models.some(
    (model) => model.subProvider !== undefined && usable.has(model.subProvider),
  );
}

/**
 * Whether pickers offer the models of an enabled, available provider. Also true after a check that
 * only failed or ran late: an earlier check's models stay offered.
 */
export function isProviderSnapshotPickerReady(snapshot: ProviderReadinessSnapshot): boolean {
  if (isProviderSnapshotHealthy(snapshot)) return true;
  if (snapshot.subProviders !== undefined) return false;
  if (snapshot.modelsRetained === true) return true;
  // The sign-in was confirmed, so the warning is about something else, such as a late catalog.
  return (
    snapshot.status === "warning" &&
    snapshot.installed &&
    snapshot.auth.status === "authenticated" &&
    snapshot.models.length > 0
  );
}
