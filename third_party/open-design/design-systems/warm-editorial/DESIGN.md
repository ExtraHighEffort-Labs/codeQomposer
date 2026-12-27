<!-- Modified by codeQomposer contributors, 2026, from nexu-io/open-design@d135716. Changes: palette, fonts, radii and spacing rewritten to match tokens.css; removed a publication comparison. -->
# Warm Editorial

> Category: Starter
> A serif-led magazine aesthetic. Terracotta accent on warm off-white paper —
> good for long-form, editorial, and brand-led marketing pages.

## Visual Theme & Atmosphere
Warm, unhurried, magazine-like. Generous whitespace, long-form readability, restrained chrome. Playful but never novelty.

## Color Palette & Roles
- **Background:** `#fbf6ee` (warm off-white paper)
- **Foreground:** `#201914` (near-black, slightly warm)
- **Foreground, secondary:** `#4c4037` — standfirsts, long captions
- **Accent:** `#9b5b32` (terracotta) — links, primary CTAs, 1 hero element max per page
- **Muted:** `#7a6d63` (mid-warm-grey) — timestamps, metadata
- **Surface:** `#fffdf8` — elevated cards only. **Warm surface:** `#f1e3cf` — tinted bands
- **Border:** `#ded2c3`; use `#eee4d7` between rows
- **Success:** `#4f8a4f`, **Warn:** `#c9822f`, **Danger:** `#b33a3a`
Never use pure black for text or pure white for the page background.

## Typography Rules
- **Display / headings:** `Georgia, "Times New Roman", serif`
- **Body:** `Inter, system-ui, sans-serif`
- **Mono:** `"SF Mono", ui-monospace, Menlo, monospace` for code only
- Scale (px): 12 · 14 · 17 · 20 · 28 · 42 · 64 · 88
- Line-height: 1.62 for body, 1 for display
- Letter-spacing: -0.025em for display sizes of 42px and above; default elsewhere

## Component Stylings
- **Buttons:** flat fill, 10px radius, 12px padding-block, 20px padding-inline. Primary = accent fill, white label. Secondary = outlined 1px foreground, transparent fill.
- **Cards:** surface background, 1px border, 16px radius, 24–32px internal padding. No shadow except hover.
- **Inputs:** underline only (no box), 1px muted baseline, accent baseline on focus, 16px vertical padding.
- **Links:** accent, 1px accent-at-40% underline, no underline on hover (swap for accent-at-8% background).

## Layout Principles
- 12-column grid, 1180px max-width, 36px gutters on desktop, 24px on tablet, 16px on phone.
- Hero sections: 72vh minimum, 120vh maximum. Content top-biased, never centered vertically.
- Body sections: 112px top+bottom spacing at desktop; 80px at tablet; 56px at phone.
- One accent color per screen. If a page has an accent-colored hero, secondary CTAs are foreground-only.

## Depth & Elevation
Minimal. Only two elevation levels:
- **Flat (0):** everything by default.
- **Raised (1):** cards on hover, dropdown menus, floating CTAs. 20px y-offset, 52px blur, foreground at 12% opacity.
No shadows on inputs. No shadows on the hero. No neumorphism, no glassmorphism.

## Do's and Don'ts
- ✅ Let whitespace breathe. A short headline on 50% of the viewport height is correct.
- ✅ Use serif for numbers when they matter (pricing, stats).
- ✅ Draw one accent element per page; the rest is foreground.
- ❌ No gradients.
- ❌ No emojis in product copy.
- ❌ No sentence-case for headings — use title case for H1/H2, sentence case for H3 and below.
- ❌ No border-radius above 24px; no border-radius below 10px.

## Responsive Behavior
- **Desktop ≥ 1024px:** 12-col grid, full hero heights, side-by-side columns.
- **Tablet 640–1023px:** 8-col grid; hero drops to 60vh; columns stack at 3+.
- **Phone < 640px:** 4-col grid; single-column layout; hero drops to 50vh.

## Agent Prompt Guide
When designing against this design system:
- Lead with typography and whitespace; chrome (borders, shadows) is subtractive.
- If you need more than one accent element on a screen, you're doing too much — cut one.
- When asked for "professional" or "serious," lean harder on serif + whitespace. When asked for "modern," say that this system may not be the right starting point.
- Color tokens are non-negotiable. Do not invent new hex values. If the request needs a color outside this palette, say so and use the closest existing token.
- Prefer 1 hero + 3–5 body sections over 1 hero + 8+ sections. Editorial means restraint.
