import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  LUMEN_WARM,
  lumenAreaPath,
  lumenDayDiff,
  lumenDeadlineIndex,
  lumenFlowIndex,
  lumenNextEvent,
  lumenPointAt,
  lumenRestingPath,
  lumenScale,
  lumenSmoothPath,
} from "../src/domain/lumen.ts";
import { contrastRatio } from "../src/domain/profileThemes.ts";

const W = 720;
const H = 168;
const PAD = 10;

/* --------------------------- geometry ------------------------------ */

test("lumen: smooth path spans the full width and stays in the box", () => {
  const series = [100_00, 120_00, 80_00, -20_00, 40_00, 90_00];
  const d = lumenSmoothPath(series, W, H, PAD);
  assert.ok(d.startsWith(`M ${PAD.toFixed(1)},`));
  const coords = [...d.matchAll(/(-?\d+\.\d)/g)].map((m) => Number(m[1]));
  assert.ok(coords.length > 0);
  for (let i = 0; i < coords.length; i += 2) {
    assert.ok(coords[i] >= 0 && coords[i] <= W, `x=${coords[i]}`);
    assert.ok(coords[i + 1] >= 0 && coords[i + 1] <= H, `y=${coords[i + 1]}`);
  }
  assert.ok(d.includes(" C "), "path is smoothed, not a polyline");
});

test("lumen: scale always includes the zero baseline", () => {
  const positive = lumenScale([50, 80, 60], W, H, PAD);
  assert.equal(positive.min, 0);
  assert.equal(positive.y(80) < positive.y(50), true);
  const negative = lumenScale([-50, -80], W, H, PAD);
  assert.equal(negative.max, 0);
  const flat = lumenScale([0, 0, 0], W, H, PAD);
  assert.ok(Number.isFinite(flat.y(0)));
});

test("lumen: empty series has no path — the component rests the line", () => {
  assert.equal(lumenSmoothPath([], W, H, PAD), "");
  assert.equal(lumenAreaPath([], W, H, PAD), "");
});

test("lumen: single point rests as a horizontal segment", () => {
  const d = lumenSmoothPath([42_00], W, H, PAD);
  const ys = [...d.matchAll(/,(-?\d+\.\d)/g)].map((m) => Number(m[1]));
  assert.equal(ys.length, 2);
  assert.equal(ys[0], ys[1], "both ends share one y — a resting segment");
  assert.ok(d.startsWith("M 10.0,"));
  assert.ok(d.includes(`L ${(W - PAD).toFixed(1)},`));
});

test("lumen: area path closes to the bottom edge", () => {
  const d = lumenAreaPath([10, 30, 20], W, H, PAD);
  assert.ok(d.endsWith("Z"));
  assert.ok(d.includes(`L ${(W - PAD).toFixed(1)},${(H - PAD).toFixed(1)}`));
});

test("lumen: resting path is deterministic and calm", () => {
  const a = lumenRestingPath(W, H, PAD);
  const b = lumenRestingPath(W, H, PAD);
  assert.equal(a, b);
  assert.ok(a.startsWith(`M ${PAD.toFixed(1)},${(H / 2).toFixed(1)}`));
  // The resting wave never leaves the middle band — it cannot be
  // mistaken for a chart of real balances.
  const ys = [...a.matchAll(/,(-?\d+\.\d)/g)].map((m) => Number(m[1]));
  for (const y of ys) {
    assert.ok(Math.abs(y - H / 2) <= H * 0.09, `resting y=${y}`);
  }
});

test("lumen: day diff and deadline index respect the horizon", () => {
  assert.equal(lumenDayDiff("2026-12-15", "2026-12-20"), 5);
  assert.equal(lumenDayDiff("2026-12-15", "2026-12-15"), 0);
  assert.equal(lumenDeadlineIndex("2026-12-15", "2026-12-20", 90), 5);
  assert.equal(lumenDeadlineIndex("2026-12-15", "2026-12-14", 90), null);
  assert.equal(lumenDeadlineIndex("2026-12-15", "2027-06-01", 90), null);
  assert.equal(lumenDeadlineIndex("2026-12-15", "not-a-date", 90), null);
});

test("lumen: next event is the earliest real event inside the horizon", () => {
  const events = [
    { date: "2026-12-28", label: "later" },
    { date: "2026-12-20", label: "next" },
    { date: "2027-06-01", label: "outside" },
    { date: "2026-12-14", label: "past" },
  ];
  const next = lumenNextEvent(events, "2026-12-15", 90);
  assert.equal(next?.event.label, "next");
  assert.equal(next?.index, 5);
  assert.equal(lumenNextEvent([], "2026-12-15", 90), null);
  assert.equal(
    lumenNextEvent([{ date: "2027-06-01", label: "outside" }], "2026-12-15", 90),
    null,
  );
});

test("lumen: travelling light lands only on real series points", () => {
  assert.equal(lumenFlowIndex(0, 90), 0);
  assert.equal(lumenFlowIndex(89, 90), 89);
  assert.equal(lumenFlowIndex(90, 90), 0);
  assert.equal(lumenFlowIndex(-1, 90), 89);
  assert.equal(lumenFlowIndex(3, 0), null);
});

test("lumen: point at index interpolates on the series", () => {
  const series = [0, 100, 0];
  const mid = lumenPointAt(series, 1, W, H, PAD);
  const top = lumenScale(series, W, H, PAD).y(100);
  assert.equal(mid.y, top);
  const quarter = lumenPointAt(series, 0.5, W, H, PAD);
  assert.ok(quarter.y > mid.y && quarter.y < lumenScale(series, W, H, PAD).y(0));
  const clamped = lumenPointAt(series, 99, W, H, PAD);
  assert.ok(clamped.x <= W - PAD + 0.001);
});

/* --------------------- CSS token contract -------------------------- */

const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");

test("lumen: --lumen-warm in CSS matches the domain constants", () => {
  for (const value of Object.values(LUMEN_WARM)) {
    assert.ok(
      css.includes(`--lumen-warm: ${value};`),
      `globals.css must carry --lumen-warm: ${value}`,
    );
  }
});

test("lumen: warm deadline colour passes WCAG AA on every theme background", () => {
  assert.ok(
    contrastRatio(LUMEN_WARM.dark, "#0a0c10") >= 4.5,
    `dark warm on bg: ${contrastRatio(LUMEN_WARM.dark, "#0a0c10").toFixed(2)}`,
  );
  assert.ok(
    contrastRatio(LUMEN_WARM.dark, "#12151c") >= 4.5,
    `dark warm on panel: ${contrastRatio(LUMEN_WARM.dark, "#12151c").toFixed(2)}`,
  );
  for (const bg of ["#f6f7f9", "#ffffff"]) {
    assert.ok(
      contrastRatio(LUMEN_WARM.light, bg) >= 4.5,
      `light warm on ${bg}: ${contrastRatio(LUMEN_WARM.light, bg).toFixed(2)}`,
    );
  }
  assert.ok(
    contrastRatio(LUMEN_WARM.contrast, "#000000") >= 4.5,
    `contrast warm on black: ${contrastRatio(LUMEN_WARM.contrast, "#000000").toFixed(2)}`,
  );
});

test("lumen: contrast theme thickens the line and kills every glow", () => {
  const contrastBlock = css.slice(css.indexOf(':root[data-theme="contrast"] {', css.indexOf("LUMEN")));
  assert.ok(contrastBlock.includes("--lumen-line-width: 4;"));
  assert.ok(contrastBlock.includes("--lumen-line-filter: none;"));
  assert.ok(contrastBlock.includes("--lumen-amount-shadow: none;"));
  assert.ok(contrastBlock.includes("--lumen-seal-shadow: none;"));
});

test("lumen: light theme carries no glow (weight and colour instead)", () => {
  const lumenCss = css.slice(css.indexOf("LUMEN — autorski styl"));
  const lightBlock = lumenCss.slice(lumenCss.indexOf(':root[data-theme="light"]'));
  assert.ok(lightBlock.includes("--lumen-line-filter: none;"));
  assert.ok(lightBlock.includes("--lumen-amount-shadow: none;"));
});

test("lumen: pulse animates transform/opacity only; reduced motion freezes it", () => {
  const keyframes = css.slice(css.indexOf("@keyframes lumen-pulse"));
  const body = keyframes.slice(0, keyframes.indexOf("}", keyframes.indexOf("100%")) + 1);
  assert.ok(!/width|height|top|left|margin/.test(body.replace(/transform/g, "")));
  assert.ok(body.includes("transform: scale"));
  assert.ok(body.includes("opacity"));
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)", css.indexOf("LUMEN — autorski styl")));
  assert.ok(reduced.includes(".lumen-pulse { animation: none;"));
});

test("lumen: Ultimate Pro is a shared token and surface system", () => {
  const ultimate = css.slice(css.indexOf("LUMEN ULTIMATE PRO"));
  for (const token of [
    "--ultimate-edge",
    "--ultimate-surface",
    "--ultimate-surface-raised",
    "--ultimate-number-weight",
    "--ultimate-motion",
  ]) {
    assert.ok(ultimate.includes(token), `missing ${token}`);
  }
  for (const selector of [
    ".page-stack > section",
    ".hero-metric",
    ".team-card",
    ".focus-mode",
    ".lumen-seal",
  ]) {
    assert.ok(ultimate.includes(selector), `Ultimate Pro must cover ${selector}`);
  }
});

test("lumen: Ultimate motion is opacity/transform only", () => {
  const keyframes = css.slice(css.indexOf("@keyframes ultimate-in"));
  const body = keyframes.slice(0, keyframes.indexOf("}", keyframes.indexOf("to {")) + 1);
  assert.ok(body.includes("opacity"));
  assert.ok(body.includes("transform"));
  assert.ok(!/width|height|top|left|margin|padding/.test(body));
  const reduced = css.slice(
    css.indexOf("@media (prefers-reduced-motion: reduce)", css.indexOf("LUMEN ULTIMATE PRO")),
  );
  assert.ok(reduced.includes(".lumen-event-pulse { animation: none;"));
});

test("lumen: component never invents data — resting state is labelled", () => {
  const component = readFileSync(
    new URL("../src/app/LumenLine.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(component.includes("Linia płynności: brak danych"));
  assert.ok(component.includes("lumenRestingPath"));
  assert.ok(!component.includes("Math.random"));
  // The line reads the real forecast endpoint / preloaded forecast.
  assert.ok(component.includes("/api/future/cashflow"));
});

test("lumen: Ultimate line flow and event point come from forecast data", () => {
  const component = readFileSync(
    new URL("../src/app/LumenLine.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(component.includes("lumenFlowIndex(flowTick, data.baseSeries.length)"));
  assert.ok(component.includes("lumenNextEvent(data.events ?? [], data.asOf, data.days)"));
  assert.ok(component.includes("Najbliższe zdarzenie prognozy"));
  assert.ok(component.includes('window.matchMedia("(prefers-reduced-motion: reduce)")'));
});
