import type { DesignToken } from "@t3tools/contracts";

export interface TokenLength {
  readonly amount: number;
  readonly unit: string;
}

/** Null for a value a slider can't move, such as `clamp(1rem, 4vw, 2rem)`. */
export function parseTokenLength(value: string): TokenLength | null {
  const match = /^([-+]?(?:\d+\.?\d*|\.\d+))(px|rem|em|%|ch|vw|vh)$/i.exec(value.trim());
  return match ? { amount: Number(match[1]), unit: match[2]!.toLowerCase() } : null;
}

export const formatTokenLength = ({ amount, unit }: TokenLength) =>
  `${Number(amount.toFixed(3))}${unit}`;

/** Round steps, wide enough to go to about three times the saved value. */
export function tokenLengthRange({ amount, unit }: TokenLength) {
  const steps =
    unit === "rem" || unit === "em"
      ? [0.2, 1, 2, 4, 8, 16, 32, 64, 128]
      : [8, 24, 48, 100, 200, 400, 800, 1600, 3200];
  const size = Math.abs(amount);
  const max = steps.find((step) => step >= size * 2) ?? Math.ceil(size * 2);
  return { min: amount < 0 ? -max : 0, max, step: max <= 0.2 ? 0.005 : max <= 8 ? 0.05 : 1 };
}

/** `--font-body` reads "Font body". */
export const tokenLabel = (name: string) => {
  const words = name.slice(2).replace(/[-_]+/g, " ").trim();
  return words === "" ? name : words.charAt(0).toUpperCase() + words.slice(1);
};

const PROPERTY = {
  color: "color",
  // Margins take negative values too, as letter spacing does.
  length: "margin-left",
  font: "font-family",
} as const satisfies Partial<Record<DesignToken["kind"], string>>;

export type TweakKind = keyof typeof PROPERTY;

/** Also refuses the characters that could end the declaration, which no single value holds. */
export const isTokenValue = (kind: TweakKind, value: string) =>
  value.trim() !== "" &&
  value.length <= 256 &&
  !/[;{}<]/.test(value) &&
  CSS.supports(PROPERTY[kind], value.trim());
