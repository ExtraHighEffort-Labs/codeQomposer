<!-- Modified by codeQomposer contributors, 2026, from nexu-io/open-design@d135716. Changes: removed metadata; rewritten for the design tools and a page without network or scripts. -->
# Web prototype

Produce a single, self-contained HTML page from the seed page and the layout library — **not** by writing CSS from scratch. The seed already encodes good defaults (typography, spacing, accent budget). Your job is to compose it.

## Workflow

### Step 0 — Read first

1. **Read the seed page**, at minimum through the `<style>` block. The class inventory at the top of the layout library lists every class that must be defined there.
2. **Read the layout library** so you know which section skeletons exist. Pick the closest layout and adapt it.
3. **Read `DESIGN.md` and `tokens.css`.** `tokens.css` supplies every color, font and spacing value. Do not introduce new tokens.

### Step 1 — Plan the section list

**Pick layouts before writing copy.** Default rhythms:

| Page kind | Default rhythm |
|---|---|
| Landing | 1 hero → 3 features → 4 stats *or* 5 quote → custom split → 6 cta |
| Marketing / editorial | 1 hero-center → 7 log list → 6 cta |
| Pricing | 1 hero-center → 8 comparison table → 6 cta |
| Docs index | 1 hero-center → 7 log list (sections of docs) → 6 cta |

State the chosen list in one sentence to the user *before* writing — they can redirect cheaply now and not after 200 lines of HTML.

### Step 2 — Paste and fill

Copy each chosen `<section>` block into `<main id="content">`. Replace the page `<title>`, the topnav, the footer, all sample copy and every bracketed placeholder with real, specific copy from the user's brief. **No filler** — if a slot is empty, the section is the wrong choice; pick a different layout.

### Step 3 — Write and check

Write the page with `design_write_artifact` as `index.html`; use `design_update` for small changes. Then run through the checklist top to bottom. Every P0 item must pass before you finish. P1 items should pass; P2 are bonus.

Finish with one short summary of what is on the page. Do not paste the HTML in chat.

## Hard rules (the seed protects most of these — don't fight it)

- **Single accent, used at most twice per screen.** Eyebrow + primary CTA is the default budget.
- **Fonts come from the tokens.** `--font-display` for headings, `--font-body` for text, `--font-mono` for numerics, captions and eyebrows.
- **No network and no scripts.** Images are inline SVG, `data:` URLs the user supplied, or an intentional, labelled `.ph-img` block. Say in the summary which images are still placeholders. Never draw or invent a substitute for a real person, product or logo.
- **Preserve image geometry.** Replace the entire `.ph-img` block with an `<img class="content-img">` and set `width`, `height` and `alt`. Content images show the full frame.
- **Mobile reflow already works** via the seed's media query at 920px. Don't break it by adding fixed widths.
- **`data-od-id` on every `<section>`** so pins and edits can target it. Keep existing values when you change the page.
