import {
  isSourceControlProviderOffered,
  type OfferedSourceControlProviders,
} from "@t3tools/client-runtime/operations/projects";
import type { HostCredentialSettings } from "@t3tools/client-runtime/source-control-clients";
import type {
  SourceControlProviderAuth,
  SourceControlProviderDiscoveryItem,
} from "@t3tools/contracts";
import * as Option from "effect/Option";

export interface HintPart {
  readonly kind: "text" | "command" | "link" | "account";
  readonly value: string;
  /** Where the part starts in the hint. */
  readonly at: number;
}

const COMMAND_OR_LINK = "`([^`]+)`|https?://[^\\s`]*[^\\s`.,;:)]";

/** Splits a server's hint into its words, its `commands`, its addresses and the `accounts` it names. */
export function hintParts(
  hint: string,
  accounts: ReadonlyArray<string> = [],
): ReadonlyArray<HintPart> {
  const names = accounts.map((name) => name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|");
  const pattern = names ? `${COMMAND_OR_LINK}|(?<![\\w-])(${names})(?![\\w-])` : COMMAND_OR_LINK;
  const parts: HintPart[] = [];
  let end = 0;
  for (const match of hint.matchAll(new RegExp(pattern, "g"))) {
    const at = match.index;
    if (at > end) parts.push({ kind: "text", value: hint.slice(end, at), at: end });
    parts.push(
      match[1] !== undefined
        ? { kind: "command", value: match[1], at }
        : { kind: match[2] === undefined ? "link" : "account", value: match[0], at },
    );
    end = at + match[0].length;
  }
  if (end < hint.length) parts.push({ kind: "text", value: hint.slice(end), at: end });
  return parts;
}

/** "git version 2.56.0.windows.2" names the tool again; the number is what is worth reading. */
export function toolVersion(reported: string): string {
  return /\d+\.\d.*$/.exec(reported)?.[0] ?? reported;
}

export function hostIsReady(item: SourceControlProviderDiscoveryItem): boolean {
  return item.status === "available" && item.auth.status === "authenticated";
}

/** Hosts in use or ready come first, the ready ones leading. The rest keep the server's order. */
export function splitHosts(
  items: ReadonlyArray<SourceControlProviderDiscoveryItem>,
  offered: OfferedSourceControlProviders | undefined,
) {
  const ready = items.filter(hostIsReady);
  const inUse = items.filter(
    (item) => !hostIsReady(item) && isSourceControlProviderOffered(offered, item.kind),
  );
  const first = [...ready, ...inUse].map((item) => item.kind);
  return { first, others: items.map((item) => item.kind).filter((kind) => !first.includes(kind)) };
}

const SIGN_IN_COMMANDS: Readonly<Record<string, string>> = {
  gh: "gh auth login",
  glab: "glab auth login",
  az: "az login",
  origin: "origin auth login",
  cafe: "cafe auth login --host https://git.cafe/api",
  gt: "gt auth login",
  fj: "fj --host <server-url> auth add-token",
};

/** What signs a host's command-line tool in, as the user guide gives it. */
export function signInCommand(executable: string): string | null {
  return SIGN_IN_COMMANDS[executable] ?? null;
}

function holdsValue(value: unknown): boolean {
  if (typeof value === "string") return value !== "";
  return typeof value === "object" && value !== null && Object.values(value).some(holdsValue);
}

/** Whether Settings keeps a token or sign-in for a host. Its account choices are not credentials. */
export function hasSavedCredential(saved: Readonly<Record<string, unknown>> | undefined): boolean {
  return Object.entries(saved ?? {}).some(([key, value]) => key !== "hosts" && holdsValue(value));
}

/** Why a host that answered is signed out: its switches, the credential it was given, or no sign-in. */
export function signedOutReason(
  auth: SourceControlProviderAuth,
  saved: {
    readonly credential: boolean;
    readonly hosts: HostCredentialSettings["hosts"];
  },
): "hosts-off" | "credential" | "sign-in" {
  const signedIn = auth.accounts?.some((entry) => entry.authenticated) === true;
  const host = Option.getOrNull(auth.host);
  // The server answers for a host it is signed in to and cannot use only when that host is off.
  if (signedIn && host !== null && saved.hosts[host]?.enabled === false) return "hosts-off";
  if (Option.isSome(auth.detail) && (saved.credential || signedIn)) return "credential";
  return signedIn ? "hosts-off" : "sign-in";
}
