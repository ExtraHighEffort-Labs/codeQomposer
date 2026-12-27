import type { DesignFileName, DesignStarterId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { prepareDesignHtml } from "./designHtml.ts";

const MINIMAL_SAAS = `# Minimal SaaS

> Category: Starter
> White space, black text and hairline borders. Good for product pages, docs and
> settings where the content should carry the design.

## Visual Theme & Atmosphere
Quiet and precise. Nothing decorative: type, spacing and one-pixel lines do the work.

## Color Palette & Roles
- **Background:** \`#ffffff\`. **Surface:** \`#fafafa\`. **Warm surface:** \`#f5f5f5\` for bands
- **Foreground:** \`#111111\`. **Secondary:** \`#3a3a3a\`. **Muted:** \`#777777\` for captions of 18px and up
- **Accent:** \`#111111\`. The primary button is black; there is no brand color
- **Border:** \`#e2e2e2\`; \`#eeeeee\` between rows
- **Success:** \`#168a46\`, **Warn:** \`#b7791f\`, **Danger:** \`#c53030\`, for status only

## Typography Rules
- **Display and body:** \`Inter, system-ui, sans-serif\`; headings 600, body 400
- **Mono:** \`"SF Mono", ui-monospace, Menlo, monospace\` for code and figures
- Scale (px): 12, 14, 16, 18, 22, 32, 48, 64
- Line height 1.55 for body, 1.08 for headings; letter spacing -0.02em on headings

## Component Stylings
- **Buttons:** 4px radius. Primary is black with a white label. Secondary has a 1px border.
- **Cards:** surface fill or a 1px border, not both. 8px radius, 24px padding, no shadow.
- **Inputs:** 1px border, 4px radius, black border and focus ring on focus.
- **Links:** foreground color, underlined.

## Layout Principles
- 1120px max width. Gutters 36px desktop, 24px tablet, 16px phone.
- Section spacing 112px desktop, 80px tablet, 56px phone.
- Left-align text. Separate with space first, a hairline second.

## Depth & Elevation
Flat. Only menus and dialogs are raised: 12px offset, 30px blur, black at 8%.

## Do's and Don'ts
- Do let one headline and one action carry a screen.
- Do use weight and size for emphasis, not color.
- Don't add gradients, tinted cards or decorative icons.
- Don't use a radius above 8px, except on pills.

## Responsive Behavior
Columns stack below 920px. Headings step down one size below 640px.

## Agent Prompt Guide
- Use only the values in tokens.css. If one is missing, say so and use the closest.
- When a section feels weak, cut something before adding anything.
`;

const DASHBOARD = `# Dashboard

> Category: Starter
> Compact cards on a cool canvas, with status first. Good for analytics,
> operations and admin screens.

## Visual Theme & Atmosphere
Dense but calm. People scan it many times a day, so numbers and status come before style.

## Color Palette & Roles
- **Background:** \`#f4f7fb\`. **Surface:** \`#ffffff\`. **Tinted surface:** \`#eef6ff\` for selection
- **Foreground:** \`#111827\`. **Secondary:** \`#334155\`. **Muted:** \`#64748b\` for labels and axes
- **Accent:** \`#0ea5e9\` with \`#04131d\` text on it. Active navigation and one chart series
- **Border:** \`#d8e2ee\`; \`#edf3f8\` between table rows
- **Success:** \`#10b981\`, **Warn:** \`#f59e0b\`, **Danger:** \`#ef4444\`. Always with a label or icon

## Typography Rules
- **Display and body:** \`Inter, system-ui, sans-serif\`; headings 600, body 400
- **Mono:** \`"IBM Plex Mono", ui-monospace, Menlo, monospace\` with tabular figures for data
- Scale (px): 11, 13, 15, 17, 22, 30, 42, 56
- Line height 1.48 for body, 1.1 for headings; letter spacing -0.015em on headings

## Component Stylings
- **Buttons:** 8px radius, 13px label. One primary action per view.
- **Cards:** surface fill, 1px border, 12px radius, 16 to 20px padding, no shadow.
- **Metric cards:** label, large number, change against the previous period.
- **Tables:** 13px text, 40px rows, numbers right-aligned, header in muted text.
- **Charts:** inline SVG, 1px grid lines in the border color, labelled axes.

## Layout Principles
- Sidebar of 220 to 260px, top bar, then a grid with 16px gaps. 1280px max width.
- Gutters 36px desktop, 24px tablet, 16px phone.
- Order by how often it is needed: status, trend, detail.

## Depth & Elevation
Cards are flat. Only menus and dialogs are raised: 18px offset, 46px blur, slate at 10%.

## Do's and Don'ts
- Do show the period and unit of every number.
- Do design the empty, loading and error states.
- Don't use the accent for status, or status colors for decoration.
- Don't use pie charts, gradients or more than two chart series colors.

## Responsive Behavior
The sidebar becomes a top row below 920px. Metric cards go from four across to two, then one.

## Agent Prompt Guide
- Use only the values in tokens.css. If one is missing, say so and use the closest.
- Values the user did not supply are sample data. Label them as such.
`;

/**
 * Files with a starter's page added. Style already there stays, and with tokens of its own a design
 * takes nothing but the page, since a starter's rules would contradict them.
 */
export const addDesignStarter = Effect.fn("designStarters.add")(function* (
  files: Readonly<Record<DesignFileName, string>>,
  starter: DesignStarterId,
) {
  const added = yield* loadDesignStarter(starter);
  if (files["tokens.css"] === "" && files["DESIGN.md"] === "") return added;
  return {
    "index.html": added["index.html"],
    // Without any tokens the page would have no colors or fonts.
    "tokens.css": files["tokens.css"] || added["tokens.css"],
    "DESIGN.md": files["DESIGN.md"],
  };
});

/** Files with a starter's style in place of missing style, or of all of it. The page is untouched. */
export const addDesignStyle = Effect.fn("designStarters.addStyle")(function* (
  files: Readonly<Record<DesignFileName, string>>,
  style: DesignStarterId,
  replace: boolean,
) {
  const styled = yield* replace ? loadDesignStarter(style) : addDesignStarter(files, style);
  return { ...styled, "index.html": files["index.html"] };
});

/** The seed page without its sample copy: what an agent reads before it writes a page of its own. */
export const loadDesignScaffold = Effect.gen(function* () {
  const { "index.html": page } = yield* loadDesignStarter("default");
  return page
    .slice(page.indexOf("<html"))
    .replace(/<title>[^<]*<\/title>/u, "<title>Page title</title>")
    .replace(
      /<body>[\s\S]*<\/body>/u,
      `<body>
  <header class="topnav"><div class="container topnav-inner"></div></header>
  <main id="content">
  </main>
  <footer class="pagefoot"><div class="container row-between"></div></footer>
</body>`,
    );
}).pipe(Effect.withSpan("designStarters.scaffold"));

/** Whether a stored page is the starters' sample page, unchanged. */
export const isStarterPage = Effect.fn("designStarters.isStarterPage")(
  function* (page: string) {
    const { "index.html": seed } = yield* loadDesignStarter("default");
    return page === (yield* prepareDesignHtml(seed));
  },
  Effect.orElseSucceed(() => false),
);

/** Every starter shares one seed page; its tokens and rules are what differ. */
export const loadDesignStarter = Effect.fn("designStarters.load")(function* (
  starter: DesignStarterId,
): Effect.fn.Return<Record<DesignFileName, string>> {
  const { openDesignText } = yield* Effect.promise(() => import("./openDesignContent.ts"));
  const system = starter === "minimal-saas" ? "minimal" : starter;
  return {
    "index.html": openDesignText("design-templates/web-prototype/assets/template.html"),
    "tokens.css": openDesignText(`design-systems/${system}/tokens.css`),
    "DESIGN.md":
      starter === "minimal-saas"
        ? MINIMAL_SAAS
        : starter === "dashboard"
          ? DASHBOARD
          : openDesignText(`design-systems/${starter}/DESIGN.md`),
  };
});
