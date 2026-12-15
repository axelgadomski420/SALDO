# SALDO Design System — premium redesign (2026-12-15)

The interface language introduced by the premium redesign increment.
Implemented entirely in `src/app/globals.css` on a token layer, so every
screen that uses the shared components (`.panel`, `.card`, `.field`,
`.button`, `.modules`, tables) inherits it without per-page restyling.
No business logic, API or route changed; no new dependencies; the JS
bundle did not grow materially (First Load JS shared 103 kB before and
after; `/command` 113 kB, `/financing` 115 → 116 kB, `/invoices` 124 kB,
`/` 119 kB — build of 2026-12-15 vs the financing increment build).

## Direction

- **Apple-grade visual language**: one clear typographic hierarchy,
  breathing room, precise alignment, calm motion. Depth is information,
  never decoration: three elevation steps (`--shadow-1/2/3`) map to
  resting card → raised card → floating layer (banners, dialogs).
- **Facebook-grade ergonomics**: the top bar is sticky with a blurred
  backdrop, navigation links are pills with a 44 px touch target, and
  working lists (approvals, proposals, tasks, deadlines) are dense row
  lists with hairline separators — no dead ends, actions sit in the row.
- **Numbers are the heroes** of financial screens: `tabular-nums`
  everywhere money appears, a `.money-hero` display size for the single
  most important figure of a screen (liquidity forecast in the Command
  Center, total cost on financing offers), and states are always
  colour **plus** text (chips carry the state name; stat cards pair the
  coloured value with a text label).

## Tokens (`:root` in globals.css)

| Group | Tokens |
| --- | --- |
| Type | `--font-sans` (system stack, no webfont download), `--fs-display` clamp(34–58 px), `--fs-h1` clamp(26–34 px), `--fs-h2` 20, `--fs-h3` 16, `--fs-body` 15.5, `--fs-small` 14, `--fs-caption` 12.5; `--lh-tight` 1.12, `--lh-body` 1.55 |
| Spacing | `--sp-1..8` on a 4 px base (4–64 px) |
| Radii | `--r-sm` 10, `--r-md` 14, `--r-lg` 20, `--r-xl` 28, `--r-pill` |
| Surfaces | `--surface-2` (raised panel face), `--surface-3` (inset/chip face), `--hairline` (separator colour) — per theme |
| Elevation | `--shadow-1/2/3` — per theme; **none** in the contrast theme, where 2 px borders carry structure |
| Motion | `--ease-out` cubic-bezier(0.22, 1, 0.36, 1), `--dur-fast` 120 ms, `--dur` 200 ms; the global `prefers-reduced-motion` block neutralises transitions and hover transforms |

Themes (light / dark / high contrast) keep their existing colour
contracts — every accent still passes WCAG 2.2 AA as text (pinned by
`tests/profile-themes.test.ts`, `tests/org-colors.test.ts`,
`tests/pwa.test.ts`). Panels are a two-stop vertical gradient from
`--surface-2` to `--panel`; in the light theme both stops are white and
the shadow alone separates the card from the page.

## Components added or rebuilt

- `.stat-grid` / `.stat-card` — KPI cards: caption label, 30 px tabular
  value, note; `data-state="positive|negative|warning"` tints the top
  edge and value, always next to a text label.
- `.list-rows` / `.row-main` / `.row-meta` / `.row-actions` / `.chip` —
  the row list used by the approval queue, conversation proposals,
  cases/tasks/deadlines/documents/findings, mandates, agent history and
  notifications in the Command Center, and by the Base conflict and
  sync lists in `/warehouse-sync`.
- `.hero-metric` — the forecast block: caption, `.money-hero` range,
  notes (first negative balance date, Grant Firewall restricted cash).
- `.offer-card` / `.offer-cost` / `.page-stack` — the financing
  calculators: each provider offer is a card whose total cost is the
  hero number; sections of bare-semantic pages become panels.
- `.button-sm`, `.actions` — compact action buttons and action rows.
- Buttons gained a resting shadow, hover lift and a 0.98 press scale;
  secondary/danger buttons tint on hover. All motion respects
  `prefers-reduced-motion`.

## Profile character dashboards

One dashboard component, four characters. The Command Center dashboard
section carries `data-dash="<PROFILE>"`; the character is **layout,
density and rhythm** via `--dash-radius / --dash-pad / --dash-gap /
--dash-cols`, while colour stays entirely with the profile/org colour
system (`docs/PROFILE_THEMES.md`):

| Profile | Character | Radius | Card padding | Grid min column |
| --- | --- | --- | --- | --- |
| PRIVATE | warm, personal — softest corners, most air, calmer headings | 28 px | 28 px | 250 px |
| JDG | fast, task-driven — compact, dense, next action without scrolling | 14 px | 18/20 px | 200 px |
| COMPANY | corporate premium — densest data grid, squared rhythm, uppercase card headings, numbers first | 10 px | 18 px | 185 px |
| FOUNDATION | calm, mission-led — generous line height (1.65) and space, nothing shouts | 24 px | 26 px | 240 px |

## Screen coverage

- Individually rebuilt: Command Center (dashboard + hero metric, all
  queues as row lists, styled controls), `/financing` (page-stack
  panels, offer cards, hero costs), `/warehouse-sync` (row lists,
  compact resolve actions), landing (hero type scale, sticky nav).
- Inherited through the shared system: every other screen (panels,
  cards, forms, tables, buttons, badges, empty states). Screens built
  from bare semantic markup without shared classes (parts of
  `/financing` before this increment) were given the shared classes;
  a page that uses neither panels nor fields gets only the global
  typography and table treatment — see KNOWN_ISSUES for the follow-up.

## Accessibility contract (unchanged, re-verified)

Static a11y audit: 67 pages, 0 violations. Contrast pairs are pinned by
unit tests; status is never colour-only (chips and labels carry text);
focus-visible, forced-colors, print and reduced-motion blocks all
cover the new components.

## LUMEN — autorska tożsamość SALDO (2026-12-15)

Na tym systemie zbudowana jest tożsamość **LUMEN** („światło
przechodzące przez księgę”): żywa linia płynności jako sygnatura,
hierarchia luminancją zamiast farby, papier i szkło dla dokumentów,
ruch jak światło. Pełne zasady, tokeny `--lumen-*` i kontrakt
dostępności: [docs/LUMEN_STYLE.md](LUMEN_STYLE.md). Design system
z tego dokumentu pozostaje fundamentem (tokeny, charaktery profili,
ergonomia) — LUMEN jest warstwą tożsamości na nim, nie zamiennikiem.
