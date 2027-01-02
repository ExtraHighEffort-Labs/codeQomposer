export type PwaShortcut = "new-chat" | "needs-you";

/**
 * The page a Home Screen shortcut opens, or null when the address names none. A new chat starts on
 * the Home draft: `standard` keeps the index from reopening the last workspace instead.
 */
export function pwaShortcutTarget(location: {
  readonly pathname: string;
  readonly search: string;
}): { readonly shortcut: PwaShortcut; readonly href: string } | null {
  if (location.pathname !== "/") return null;
  switch (new URLSearchParams(location.search).get("shortcut")) {
    case "new-chat":
      return { shortcut: "new-chat", href: "/?standard=true&newChat=true" };
    case "needs-you":
      return { shortcut: "needs-you", href: "/runs?view=needs-you" };
    default:
      return null;
  }
}

/** Only the shortcut requests a composer. Ordinary launches still land on Home. */
export function opensNewChat(search: Record<string, unknown>): boolean {
  return search.standard === true && search.newChat === true;
}

/**
 * The count to put on the app icon, or null to leave it alone. Zero means nothing until every
 * server has listed its threads, so connecting never wipes a badge that is still true.
 */
export function pwaBadgeCount(input: {
  readonly waiting: number;
  readonly threadsListed: boolean;
}): number | null {
  return input.waiting > 0 || input.threadsListed ? input.waiting : null;
}

/** How this browser can install the app: its own prompt, or steps to follow by hand. */
export type PwaInstallMode = "hidden" | "prompt" | "ios-steps" | "menu-steps";

export function pwaInstallMode(input: {
  readonly installed: boolean;
  readonly canPrompt: boolean;
  /** A declined prompt cannot be shown again, but the browser's own menu still installs. */
  readonly declined: boolean;
  readonly ios: boolean;
}): PwaInstallMode {
  if (input.installed) return "hidden";
  if (input.canPrompt) return "prompt";
  if (input.ios) return "ios-steps";
  return input.declined ? "menu-steps" : "hidden";
}

/** iPadOS reports itself as a Mac, and only its touch screen tells them apart. */
export function isIosBrowser(navigator: {
  readonly userAgent: string;
  readonly platform: string;
  readonly maxTouchPoints: number;
}): boolean {
  return (
    /iP(?:hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}
