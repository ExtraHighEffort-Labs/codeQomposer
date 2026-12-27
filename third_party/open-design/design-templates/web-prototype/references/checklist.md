<!-- Modified by codeQomposer contributors, 2026, from nexu-io/open-design@d135716. Changes: adapted to a page without network or scripts; tokens moved to tokens.css; removed brand names; changed a placeholder example. -->
# Web prototype checklist

Run this before you finish the page. P0 = must pass; P1 = should pass; P2 = nice to have.

## P0 — must pass

- [ ] **No raw hex.** Every color is `var(--bg)` / `var(--fg)` / `var(--muted)` / `var(--border)` / `var(--accent)` / `var(--surface)` (or a `color-mix()` of those). Raw values belong in `tokens.css` only.
- [ ] **All headings use `var(--font-display)`.** Never hardcode a font family on `<h1>` / `<h2>`; the tokens choose the display face.
- [ ] **Accent appears at most twice per screen.** Count: eyebrow color, primary CTA fill, anything else? If three or more, demote one to `var(--fg)` or `var(--muted)`.
- [ ] **No purple/violet gradient backgrounds.** No `linear-gradient(... #a855f7 / #8b5cf6 / purple ...)`. The seed template has no gradients on backgrounds — keep it that way.
- [ ] **No emoji used as feature icons.** Use the inline SVG monoline marks shipped in Layout 3, or a tasteful single-character glyph in `--font-mono`. ✨ 🚀 🎯 are out.
- [ ] **No invented metrics.** Every number on the page came from the user, the brief, or is clearly labelled as a placeholder (e.g. `[N]×`). "10× faster", "99.9% uptime" without source = remove.
- [ ] **No filler copy.** Zero "Feature One / Feature Two", lorem ipsum, "Lorem ipsum dolor". If a section feels empty, delete it; do not pad.
- [ ] **No remote dependencies.** The page has no network. Images are inline SVG, `data:` URLs the user supplied, or a labelled `.ph-img` block. No hotlinks, no web fonts, no CDN styles.
- [ ] **No stand-ins for real things.** For a named person, product, brand mark or place, use an image the user supplied or a labelled placeholder. Never draw or invent a substitute.
- [ ] **Supplied images keep their ratio.** Replace the whole `.ph-img` block with `<img class="content-img" width="…" height="…" alt="…">`. Do not fix both rendered axes and do not use `cover` for content.
- [ ] **`data-od-id` on every top-level `<section>`.** Pins and edits use it to target sections.
- [ ] **Mobile reflow works.** All `grid-2`, `grid-3`, `grid-4`, `grid-2-1`, `grid-1-2` collapse to one column at ≤920px (the default media query in the seed page does this). Verify by mentally narrowing — no horizontal scroll.
- [ ] **No scripts.** They are refused. Build menus, tabs and disclosure with HTML and CSS (`<details>`, `:target`, `:checked`).

## P1 — should pass

- [ ] **One decisive flourish.** A pull quote, a striking stat, one micro-animation on the hero. *One.* Not three.
- [ ] **Section rhythm alternates.** No two stat rows in a row. No two feature triplets in a row. No two quote blocks in a row.
- [ ] **Headlines under 14 words.** If longer, the writing is doing the design's job.
- [ ] **Lead text under 56 ch / two sentences.** `max-width: 60ch` on `.lead` enforces this; don't override.
- [ ] **CTA buttons say what happens.** "Start free" beats "Get Started". "Read the story" beats "Learn More".
- [ ] **Hover states present** for all `<a>` and `.btn`. Seed template covers this.
- [ ] **Numerics use `.num` (mono, tabular).** Prices, stats, version numbers, dates.
- [ ] **One image style per page.** Don't mix square portrait headshots with widescreen product hero with vertical phone mock — pick a lane.

## P2 — nice to have

- [ ] **`text-wrap: pretty` / `balance`** on long paragraphs / headings (already on `<p>` and `h*` in seed).
- [ ] **`color-mix()` for derived tones.** No additional `--accent-50` / `--accent-300` Bootstrap-style tokens — derive on the spot.
- [ ] **Sticky topnav has frosted glass** (already in seed via `backdrop-filter: blur()`).
- [ ] **Fonts resolve without a download.** Every stack ends in a system family.

## Anti-slop spot-check

Look at the page for two seconds. If your gut says any of:

- "looks like every other product page I've seen this month"
- "this could be any AI startup's homepage"
- "the feature row has an icon, a heading, and three lines of vague benefit copy"

…go back, replace one feature cell with something more specific to *this* product (a screenshot, a concrete example, a sample of the actual output), and remove one accent.
