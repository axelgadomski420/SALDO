/**
 * Performance budget enforcement (Premium Masterpiece).
 *
 * Measures a production build's First Load JS per route — the sum of
 * the route's JS files from .next/app-build-manifest.json — against
 * the caps in perf-budget.json and exits 1 on any breach. Run AFTER
 * `npm run build`:
 *
 *   node scripts/perf-budget.mjs
 *
 * Raising a cap is a deliberate act: update perf-budget.json AND
 * docs/PREMIUM_EXPERIENCE.md in the same change, with the reason.
 */
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";

const root = new URL("../", import.meta.url).pathname;
const config = JSON.parse(readFileSync(join(root, "perf-budget.json"), "utf8"));

let manifest;
try {
  manifest = JSON.parse(
    readFileSync(join(root, ".next/app-build-manifest.json"), "utf8"),
  );
} catch {
  console.error(
    "perf-budget: brak .next/app-build-manifest.json — najpierw uruchom `npm run build`.",
  );
  process.exit(2);
}

function routeLoadKb(route) {
  const pageKey = route === "/" ? "/page" : `${route}/page`;
  const files = manifest.pages?.[pageKey];
  if (!files) return null;
  let total = 0;
  for (const file of files) {
    if (!file.endsWith(".js")) continue;
    // First Load JS w raporcie `next build` to rozmiar po gzip — mierzymy
    // tak samo, żeby progi były porównywalne z raportem buildu.
    total += gzipSync(readFileSync(join(root, ".next", file))).length;
  }
  return Math.round((total / 1024) * 10) / 10;
}

let failed = false;
console.log("perf-budget: First Load JS wg manifestu buildu");
for (const [route, maxKb] of Object.entries(config.routes)) {
  const measured = routeLoadKb(route);
  if (measured === null) {
    console.error(`  ${route}: BRAK TRASY W BUILDZIE`);
    failed = true;
    continue;
  }
  const ok = measured <= maxKb;
  if (!ok) failed = true;
  console.log(
    `  ${route}: ${measured} kB / maks. ${maxKb} kB ${ok ? "OK" : "PRZEKROCZENIE"}`,
  );
}
if (failed) {
  console.error(
    "perf-budget: budżet przekroczony — zmniejsz bundle albo świadomie podnieś próg w perf-budget.json i docs/PREMIUM_EXPERIENCE.md.",
  );
  process.exit(1);
}
console.log("perf-budget: wszystkie trasy w budżecie");
