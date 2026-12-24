import type { CSSOptions } from "vite-plus";

type PostcssPlugin = NonNullable<
  Exclude<NonNullable<CSSOptions["postcss"]>, string>["plugins"]
>[number];

/** The interface size the stylesheets are written for, and the smallest one Settings offers. */
const ROOT_PX = 16;
const SMALLEST_ROOT_PX = 12;
/** Text and its lines stop shrinking here, or at their own size when that is smaller. */
const SMALLEST_TEXT_PX = 11;
/** Hairlines and optical nudges stay whole. */
const LARGEST_HAIRLINE_PX = 3;
/** A larger share of the window or container is a limit, such as 92vw, not a size. */
const LARGEST_FLUID_SHARE = 25;

const SIZES =
  /^(?:font(?:-size)?|line-height|text-indent|(?:(?:min|max)-)?(?:width|height|(?:inline|block)-size)|(?:(?:scroll-)?(?:padding|margin)|inset)(?:-[a-z-]+)?|top|right|bottom|left|(?:(?:row|column)-)?gap|flex(?:-basis)?|grid(?:-(?:template|auto)(?:-(?:columns|rows))?)?|contain-intrinsic-[a-z-]+|--.+)$/;
const TEXT =
  /^(?:font(?:-size)?|line-height)$|^--(?:(?:text|font-size)-.+|.*(?:label|num|size|title))$/;
/** Variables that meet native window chrome, place SVG art or only decorate. */
const EXACT_VARIABLE =
  /^--(?:app|blur|desktop|diffs|glass|motion|native|shadow|surface|tw|workspace)-|-(?:d[xy]|hike|retract)$/;
const COLOR = /#[\da-f]{3}|\b(?:color-mix|hsl|ok?lab|ok?lch|rgb)a?\(/i;
const TOUCH = /pointer:\s*coarse|hover:\s*none/;

const TOKEN =
  /url\((?:"[^"]*"|'[^']*'|[^)]*)\)|"[^"]*"|'[^']*'|([\w-]*)\(|\)|(?<![\w.-])(-?)(\d*\.?\d+)(px|rem|(?:[dls]?v|cq)(?:b|h|i|max|min|w))\b/g;

const round = (value: number) => Number(value.toFixed(6));

/**
 * Below the default interface size, px follows the root font size and fluid units follow
 * `--interface-scale`, so a surface written in px shrinks like one written in rem. From the default
 * size up, every result equals the authored value.
 */
export function scaleSizes(property: string, value: string): string {
  if (!SIZES.test(property)) return value;
  if (property.startsWith("--") && (EXACT_VARIABLE.test(property) || COLOR.test(value)))
    return value;
  const text = TEXT.test(property);
  const functions: string[] = [];
  return value.replace(TOKEN, (token: string, opened, sign, digits, unit, offset: number) => {
    if (opened !== undefined) functions.push(opened);
    else if (token === ")") functions.pop();
    if (digits === undefined) return token;

    const size = Number(digits);
    if (unit === "rem") {
      // Inside a function it may be one term of a sum, which a floor would change.
      if (!text || functions.length > 0) return token;
      const floor = Math.min(size * ROOT_PX, SMALLEST_TEXT_PX);
      return size * SMALLEST_ROOT_PX < floor ? `max(${round(floor)}px, ${token})` : token;
    }
    if (unit !== "px")
      return size < LARGEST_FLUID_SHARE ? `calc(${token} * var(--interface-scale, 1))` : token;

    const rem = round(size / ROOT_PX);
    if (text && !sign)
      return size > SMALLEST_TEXT_PX && !isFloor(value, offset, token, functions)
        ? `clamp(${SMALLEST_TEXT_PX}px, ${rem}rem, ${token})`
        : token;
    if (size <= LARGEST_HAIRLINE_PX || isFloor(value, offset, token, functions)) return token;
    return sign ? `max(${token}, -${rem}rem)` : `min(${token}, ${rem}rem)`;
  });
}

/** `max(16px, …)` names a floor, such as the size under which iOS zooms into a text field. */
function isFloor(value: string, offset: number, token: string, functions: readonly string[]) {
  return (
    functions.at(-1) === "max" &&
    /[(,]\s*$/.test(value.slice(0, offset)) &&
    /^\s*[,)]/.test(value.slice(offset + token.length))
  );
}

export function interfaceScale(): PostcssPlugin {
  return {
    postcssPlugin: "t3code:interface-scale",
    Once(root) {
      // Shadow stylesheets share fixed geometry with the code that lays them out.
      if (root.source?.input.file?.includes(".shadow.css")) return;
      // The calendar and route markers share coordinates with the illustrated SVGs.
      if (/[\\/]automations[\\/]Almanac\w*\.css$/.test(root.source?.input.file ?? "")) return;
      // Pocket uses the same illustrated calendar and touch geometry across pointer types.
      if (/[\\/]pocket[\\/]Pocket\w*\.css$/.test(root.source?.input.file ?? "")) return;
      // The native installer and in-app pages share a window layout and the same illustrated panels.
      if (/[\\/]firstLight[\\/]FirstLight\w*\.css$/.test(root.source?.input.file ?? "")) return;
      // Touch rules hold finger-sized targets.
      const exact = new Set<unknown>();
      root.walkAtRules("media", (media) => {
        if (TOUCH.test(media.params)) media.walkDecls((declaration) => void exact.add(declaration));
      });
      root.walkDecls((declaration) => {
        if (!exact.has(declaration))
          declaration.value = scaleSizes(declaration.prop, declaration.value);
      });
    },
  };
}
