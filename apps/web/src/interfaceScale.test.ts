import { expect, it } from "vite-plus/test";

import { scaleSizes } from "../vite/interfaceScale";

it.each([
  ["padding", "0 -12px 8px", "0 max(-12px, -0.75rem) min(8px, 0.5rem)"],
  ["height", "calc(100% - 2px)", "calc(100% - 2px)"],
  // Text stops at 11px, or at its own size when that is smaller.
  ["font-size", "13px", "clamp(11px, 0.8125rem, 13px)"],
  ["font-size", "10.5px", "10.5px"],
  ["--text-xs", "0.75rem", "max(11px, 0.75rem)"],
  ["line-height", "12px", "clamp(11px, 0.75rem, 12px)"],
  [
    "font",
    "600 12px/16px var(--a-12px)",
    "600 clamp(11px, 0.75rem, 12px)/clamp(11px, 1rem, 16px) var(--a-12px)",
  ],
  // Fluid terms shrink with their bounds; window limits do not.
  [
    "--pad",
    "clamp(20px, 2.7vw, 52px)",
    "clamp(min(20px, 1.25rem), calc(2.7vw * var(--interface-scale, 1)), min(52px, 3.25rem))",
  ],
  ["width", "min(620px, 92vw)", "min(min(620px, 38.75rem), 92vw)"],
  // Floors, native chrome, shadows and text inside strings are exact.
  ["--font-size-prompt-touch", "max(var(--x, 1rem), 16px)", "max(var(--x, 1rem), 16px)"],
  ["--workspace-topbar-height", "48px", "48px"],
  ["--lift", "0 8px 24px rgb(0 0 0 / 10%)", "0 8px 24px rgb(0 0 0 / 10%)"],
  ["box-shadow", "0 8px 24px #0002", "0 8px 24px #0002"],
  [
    "--icon",
    `url("data:image/svg+xml,<svg width='16px'>)")`,
    `url("data:image/svg+xml,<svg width='16px'>)")`,
  ],
])("%s: %s", (property, value, scaled) => {
  expect(scaleSizes(property, value)).toBe(scaled);
});
