<!-- Modified by codeQomposer contributors, 2026, from nexu-io/open-design@d135716. Changes: removed metadata, typed inputs and the section for template authors; rewritten for the design tools and a page without network or scripts. -->
# SaaS landing

Produce a single-page SaaS landing.

## 1. Read context

Read `DESIGN.md` and `tokens.css` first. Identify the palette, typography and layout principles. The "Agent Prompt Guide" section, when there is one, overrides this guide where they conflict.

## 2. Plan sections

Usual sections, in order:
1. **Hero** — wordmark, headline, subhead (1–2 sentences), primary CTA, secondary CTA. 48–200px vertical padding.
2. **Features** — 3–6 feature tiles. Each: icon, short title, 1–2 sentence body.
3. **Social proof** — logos or testimonials the user supplied, or labelled placeholders. Never invent a customer or a quote. Skip the section when there is nothing to show.
4. **Pricing** — 2–3 tiers. Include only if the brief mentions pricing.
5. **Footer CTA** — large accent-colored band with a one-button call to action.
6. **Footer** — minimal: links + copyright.

## 3. Apply the design system

- All colors come from `tokens.css`. Do not invent hex values.
- Typography: use the display font for headlines, body font for everything else.
- Layout: respect the grid, max-width, and section spacing rules.
- Components: use the declared button, card and input patterns. Do not add shadows if Depth & Elevation says minimal.
- Accent: once in the hero, once in the footer CTA, and for links. Do not flood the page.

## 4. Write the page

Write one self-contained `index.html` with `design_write_artifact`:
- All page CSS in one `<style>` block in `<head>`. No scripts, web fonts or remote files.
- Semantic HTML (`<header>`, `<main>`, `<section>`, `<footer>`).
- `data-od-id="<unique-slug>"` on each editable element so pins and edits can target it.

## 5. Self-check

- [ ] All text is specific to the product, not lorem ipsum. Numbers come from the brief or are labelled as placeholders.
- [ ] Every CSS color is a token or a `color-mix()` of tokens.
- [ ] Breakpoints match the Responsive Behavior section.
- [ ] The page works at 1440, 768 and 375 pixels wide.
- [ ] Accent used no more than twice, links aside.
