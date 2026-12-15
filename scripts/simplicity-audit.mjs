/**
 * Pomiar prostoty UI (PRZEGLĄD UPRASZCZAJĄCY, migracja 0060).
 *
 * Zasada właściciela: „mało na widoku, dużo w aplikacji”. Skrypt liczy
 * elementy interaktywne (button/input/select/textarea/link) w źródłach
 * głównych powierzchni roboczych i dzieli je na:
 *   - widok domyślny: elementy renderowane poza sekcjami <ShowMore>,
 *   - ukryte domyślnie: elementy wewnątrz <ShowMore> (dostępne po
 *     jednym kliknięciu „Pokaż więcej”, z zapamiętaną preferencją).
 * Nic nie znika z aplikacji — zmienia się tylko domyślna ekspozycja.
 * Liczba jest miarą kontraktową: tests/simplicity.test.ts pilnuje,
 * żeby widok domyślny nie rósł ponad zapisany budżet.
 *
 * Usage: node scripts/simplicity-audit.mjs [--json]
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../src/app/", import.meta.url).pathname;

export const SIMPLICITY_ROUTES = [
  ["home", "home/page.tsx"],
  ["invoices", "invoices/page.tsx"],
  ["documents", "documents/page.tsx"],
  ["command", "command/page.tsx"],
  ["crm", "crm/page.tsx"],
  ["inventory", "inventory/page.tsx"],
  ["payroll", "payroll/page.tsx"],
];

const INTERACTIVE = /<(button|input|select|textarea)\b|<a\s[^>]*href=/g;

/** Split source into segments outside/inside <ShowMore>…</ShowMore>. */
export function splitByShowMore(source) {
  const segments = [];
  const tagRe = /<ShowMore\b|<\/ShowMore>/g;
  let depth = 0;
  let last = 0;
  let match;
  const push = (text, inside) => {
    if (text) segments.push({ text, inside });
  };
  while ((match = tagRe.exec(source)) !== null) {
    if (match[0].startsWith("</")) {
      if (depth === 1) {
        push(source.slice(last, match.index), true);
        last = match.index;
      }
      depth = Math.max(0, depth - 1);
    } else {
      if (depth === 0) {
        push(source.slice(last, match.index), false);
        last = match.index;
      }
      depth += 1;
    }
  }
  push(source.slice(last), depth > 0);
  return segments;
}

export function countInteractive(source) {
  let visible = 0;
  let hidden = 0;
  for (const segment of splitByShowMore(source)) {
    const count = [...segment.text.matchAll(INTERACTIVE)].length;
    if (segment.inside) hidden += count;
    else visible += count;
  }
  return { visible, hidden, total: visible + hidden };
}

const asJson = process.argv.includes("--json");
const rows = [];
for (const [route, file] of SIMPLICITY_ROUTES) {
  const source = readFileSync(join(root, file), "utf8");
  rows.push({ route, ...countInteractive(source) });
}
if (asJson) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  console.log("route        widok domyślny  pod „Pokaż więcej”  razem");
  for (const row of rows) {
    console.log(
      `${row.route.padEnd(12)} ${String(row.visible).padStart(8)}        ${String(row.hidden).padStart(8)}          ${String(row.total).padStart(5)}`,
    );
  }
  const totals = rows.reduce(
    (acc, row) => ({
      visible: acc.visible + row.visible,
      hidden: acc.hidden + row.hidden,
      total: acc.total + row.total,
    }),
    { visible: 0, hidden: 0, total: 0 },
  );
  console.log(
    `${"RAZEM".padEnd(12)} ${String(totals.visible).padStart(8)}        ${String(totals.hidden).padStart(8)}          ${String(totals.total).padStart(5)}`,
  );
}
