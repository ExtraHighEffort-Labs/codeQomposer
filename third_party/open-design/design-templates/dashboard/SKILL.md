<!-- Modified by codeQomposer contributors, 2026, from nexu-io/open-design@d135716. Changes: removed metadata and non-English triggers; rewritten for the design tools and a page without scripts. -->
# Dashboard

Produce a single-screen admin / analytics dashboard.

## Workflow

1. **Read `DESIGN.md` and `tokens.css`.** Colors, typography, spacing and
   component styling all come from them. Do not invent new tokens.
2. **Classify** what the dashboard monitors (sales, traffic, usage, incidents,
   ops, etc.) from the brief. Use specific metric names, no "Metric A /
   Metric B" placeholders. Values the user did not supply are sample data: say
   so in your summary.
3. **Lay out** the required regions:
   - **Left sidebar** (220–260px): brand mark at top, 6–8 nav links with
     icons, active state uses the accent.
   - **Top bar**: page title on the left, search input + user avatar / status
     on the right.
   - **Main**:
     - Row 1: 3–4 KPI cards (label + big number + delta vs. prior period).
     - Row 2: one primary chart (full width or 2/3) — an inline SVG
       line / bar / area chart.
     - Row 3: one secondary chart or table (recent events, top items, etc.).
4. **Write** one self-contained `index.html` with `design_write_artifact`:
   - `<!doctype html>` through `</html>`, CSS in one inline `<style>` block.
   - CSS Grid for the overall layout; Flexbox inside cards.
   - Semantic HTML: `<aside>`, `<header>`, `<main>`, `<section>`.
   - Tag each logical region with `data-od-id="slug"` for pins and edits.
5. **Charts**: inline SVG only. A line chart is ~10 lines of
   `<polyline>` with a subtle area fill. A bar chart is N `<rect>`s with
   accent fill. Label axes lightly (muted text, smaller scale) and give each
   chart a text alternative.
6. **Self-check**:
   - Every color comes from the tokens.
   - Accent used at most twice (sidebar active + one chart highlight).
   - Sidebar + top bar are sticky; main scrolls independently.
   - Density matches the design system's mood — airy systems get more padding,
     dense ones (trading, operations) tighten rows.

Finish with one short summary. Do not paste the HTML in chat.
