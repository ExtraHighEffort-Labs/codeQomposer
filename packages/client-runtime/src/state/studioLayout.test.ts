import { expect, it } from "vite-plus/test";

import { studioFit, studioLayout } from "./studioLayout.ts";

const phone = { width: 390, rem: 16 };
const resting = { keyboardOpen: false, compact: false, expanded: false, beside: false };

it.each([
  { name: "a desktop window", pane: { width: 1020, height: 664, rem: 16 }, fit: "wide" },
  {
    name: "a desktop window at compact size",
    pane: { width: 660, height: 600, rem: 14 },
    fit: "wide",
  },
  {
    name: "a wide window with a wide sidebar",
    pane: { width: 700, height: 664, rem: 16 },
    fit: "narrow",
  },
  { name: "a phone", pane: { ...phone, height: 796 }, fit: "narrow" },
  { name: "a phone above its keyboard", pane: { ...phone, height: 312 }, fit: "low" },
])("measures $name as $fit", ({ pane, fit }) => {
  expect(studioFit(pane)).toBe(fit);
});

it("starts with the picture on a wide Room, and gives its place to the strip on request", () => {
  expect(studioLayout({ ...resting, fit: "wide" })).toMatchObject({ picture: true, strip: false });
  expect(studioLayout({ ...resting, fit: "wide", compact: true })).toMatchObject({
    picture: false,
    strip: true,
    canToggle: true,
  });
  // The chat's column is too narrow for the picture while something stands beside it.
  expect(studioLayout({ ...resting, fit: "wide", beside: true })).toMatchObject({
    picture: false,
    covers: false,
  });
});

it("starts with the strip on a phone, whatever a wide window was left on", () => {
  for (const compact of [true, false]) {
    expect(studioLayout({ ...resting, fit: "narrow", compact })).toMatchObject({
      picture: false,
      strip: true,
      canToggle: true,
    });
  }
  const expanded = { ...resting, fit: "narrow", expanded: true } as const;
  expect(studioLayout(expanded)).toMatchObject({ picture: true, strip: true });
  expect(studioLayout({ ...expanded, beside: true }).covers).toBe(true);
});

it("puts an expanded picture away while a phone's keyboard is open", () => {
  const expanded = { ...resting, expanded: true };
  const away = { picture: false, strip: true, canToggle: false };
  expect(studioLayout({ ...expanded, fit: "low" })).toMatchObject(away);
  expect(studioLayout({ ...expanded, fit: "narrow", keyboardOpen: true })).toMatchObject(away);
});
