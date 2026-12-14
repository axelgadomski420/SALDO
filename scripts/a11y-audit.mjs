/**
 * Static accessibility audit (WCAG 2.2 AA subset) over the app source.
 * This is not a substitute for axe-core in a real browser or manual
 * screen-reader testing — see docs/PWA_ACCESSIBILITY.md for what is
 * covered here, in tests/pwa.test.ts (contrast, cache policy) and in
 * the e2e HTML assertions, and what remains manual.
 *
 * Usage: npm run a11y:audit   (exit 1 on violations)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../src/app/", import.meta.url).pathname;

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const files = walk(root).filter((path) => path.endsWith(".tsx"));
const violations = [];
const counts = { pages: 0, mains: 0, images: 0, svgs: 0, tables: 0, inputs: 0 };

for (const file of files) {
  const source = readFileSync(file, "utf8");
  const rel = file.slice(root.length);
  if (rel.endsWith("page.tsx")) counts.pages += 1;

  for (const match of source.matchAll(/<main\b[^>]*>/g)) {
    counts.mains += 1;
    if (!match[0].includes('id="main"')) {
      violations.push(`${rel}: <main> without id="main" (skip-link target)`);
    }
  }
  for (const match of source.matchAll(/<img\b[^>]*>/g)) {
    counts.images += 1;
    if (!/\balt=/.test(match[0])) {
      violations.push(`${rel}: <img> without alt`);
    }
  }
  for (const match of source.matchAll(/<svg\b[^>]*>/g)) {
    counts.svgs += 1;
    if (!/aria-hidden|role="img"|aria-label/.test(match[0])) {
      violations.push(`${rel}: <svg> without role="img"/aria-label/aria-hidden`);
    }
  }
  counts.tables += [...source.matchAll(/<table\b/g)].length;
  counts.inputs += [...source.matchAll(/<(input|select|textarea)\b/g)].length;

  if (/<(div|span)\b[^>]*\bonClick=/.test(source)) {
    violations.push(`${rel}: click handler on div/span (use a button)`);
  }
  for (const match of source.matchAll(/tabIndex=\{(\d+)\}/g)) {
    if (Number(match[1]) > 0) {
      violations.push(`${rel}: positive tabIndex ${match[1]}`);
    }
  }
  if (/userScalable\s*:\s*false|maximumScale\s*:/.test(source)) {
    violations.push(`${rel}: zoom disabled (WCAG 1.4.4)`);
  }
}

const css = readFileSync(join(root, "globals.css"), "utf8");
for (const [needle, label] of [
  [":focus-visible", "visible focus style"],
  [".skip-link", "skip link style"],
  ["prefers-reduced-motion", "reduced-motion support"],
  ["forced-colors", "forced-colours support"],
  ["min-height: 44px", "44px touch targets"],
  ['[data-theme="contrast"]', "high-contrast theme"],
  ["overflow-x: hidden", "no whole-app horizontal scroll"],
]) {
  if (!css.includes(needle)) violations.push(`globals.css: missing ${label}`);
}

const layout = readFileSync(join(root, "layout.tsx"), "utf8");
if (!layout.includes("lang={")) violations.push("layout.tsx: html lang not set");
if (!layout.includes("skip-link")) violations.push("layout.tsx: no skip link");
if (!layout.includes("manifest")) violations.push("layout.tsx: no PWA manifest");

console.log(
  `a11y-audit: ${counts.pages} pages, ${counts.mains} mains, ` +
    `${counts.images} images, ${counts.svgs} svgs, ${counts.tables} tables, ` +
    `${counts.inputs} form controls`,
);
if (violations.length > 0) {
  console.error(`\n${violations.length} violation(s):`);
  for (const violation of violations) console.error(`  - ${violation}`);
  process.exit(1);
}
console.log("a11y-audit: no static violations");
