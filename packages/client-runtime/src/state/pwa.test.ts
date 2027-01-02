import { describe, expect, it } from "vite-plus/test";

import {
  isIosBrowser,
  pwaBadgeCount,
  pwaInstallMode,
  opensNewChat,
  pwaShortcutTarget,
} from "./pwa.ts";

describe("pwaShortcutTarget", () => {
  it.each([
    ["/", "?shortcut=needs-you", "/runs?view=needs-you"],
    ["/", "?shortcut=new-chat", "/?standard=true&newChat=true"],
    ["/", "", undefined],
    ["/", "?shortcut=delete-everything", undefined],
    ["/pair", "?shortcut=needs-you", undefined],
  ])("opens %s%s at %s", (pathname, search, href) => {
    expect(pwaShortcutTarget({ pathname, search })?.href).toBe(href);
  });

  it("leaves an address that cannot run the shortcut again", () => {
    for (const shortcut of ["new-chat", "needs-you"]) {
      const { href } = pwaShortcutTarget({ pathname: "/", search: `?shortcut=${shortcut}` })!;
      const { pathname, search } = new URL(href, "https://app.test");
      expect(pwaShortcutTarget({ pathname, search })).toBeNull();
    }
  });
});

describe("opensNewChat", () => {
  it.each([
    [{}, false],
    [{ standard: true }, false],
    [{ newChat: true }, false],
    [{ standard: true, newChat: true }, true],
  ] as const)("opens the composer only for the shortcut in %o", (search, expected) => {
    expect(opensNewChat(search)).toBe(expected);
  });
});

describe("pwaBadgeCount", () => {
  it("keeps the old badge while connecting, and clears it only once every thread is listed", () => {
    expect(pwaBadgeCount({ waiting: 0, threadsListed: false })).toBeNull();
    expect(pwaBadgeCount({ waiting: 2, threadsListed: false })).toBe(2);
    expect(pwaBadgeCount({ waiting: 0, threadsListed: true })).toBe(0);
  });
});

describe("pwaInstallMode", () => {
  const browser = { installed: false, canPrompt: false, declined: false, ios: false };

  it.each([
    ["a browser that cannot install", {}, "hidden"],
    ["a browser with a prompt ready", { canPrompt: true }, "prompt"],
    ["a declined prompt", { declined: true }, "menu-steps"],
    ["a prompt offered again after a declined one", { declined: true, canPrompt: true }, "prompt"],
    ["an iPhone", { ios: true }, "ios-steps"],
    ["the installed app", { installed: true, canPrompt: true, ios: true }, "hidden"],
  ] as const)("%s", (_, state, mode) => {
    expect(pwaInstallMode({ ...browser, ...state })).toBe(mode);
  });

  it("tells an iPad from a Mac", () => {
    const mac = { userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel" };
    expect(isIosBrowser({ ...mac, maxTouchPoints: 5 })).toBe(true);
    expect(isIosBrowser({ ...mac, maxTouchPoints: 0 })).toBe(false);
  });
});
