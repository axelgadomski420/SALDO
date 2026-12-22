import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DEFAULT_LOOK,
  LOOKS,
  LOOK_COOKIE,
  LOOK3_GRID,
  LOOK3_SURFACES,
  SALDO_ENTITY,
  compositeOver,
  lookDefinition,
  normalizeLook,
} from "../src/domain/looks.ts";
import { contrastRatio } from "../src/domain/profileThemes.ts";

// Wygląd 3 „Meta Muse Apple" — standard AETHER §13, decyzja
// właściciela 2026-12-22 01:11 (motyw główny i domyślny rodziny).

test("looks: domyślny jest Wygląd 3, hierarchia §13.1 zachowana", () => {
  assert.equal(DEFAULT_LOOK, "look3");
  assert.deepEqual([...LOOKS], ["look3", "look1", "look2"]);
  assert.equal(LOOKS.filter((l) => lookDefinition(l).isDefault).length, 1);
  assert.equal(lookDefinition("look3").isDefault, true);
  assert.equal(LOOK_COOKIE, "saldo_look");
});

test("looks: brak wyboru albo śmieci → look3; zapisany look1/look2 zostaje (§13.8 pkt 3)", () => {
  for (const empty of [undefined, null, "", "  ", "garbage", "dark", 3, {}]) {
    assert.equal(normalizeLook(empty), "look3", `wartość: ${String(empty)}`);
  }
  assert.equal(normalizeLook("look3"), "look3");
  assert.equal(normalizeLook("look1"), "look1");
  assert.equal(normalizeLook("look2"), "look2");
  assert.equal(normalizeLook(" LOOK1 "), "look1");
});

test("looks: tokeny podmiotu SALDO zgodne z §5.4 co do wartości", () => {
  assert.equal(SALDO_ENTITY.main, "#0a6e4f");
  assert.equal(SALDO_ENTITY.accent, "#3fe0a8");
  assert.equal(SALDO_ENTITY.bgLight, "#e6f4ef");
  assert.equal(SALDO_ENTITY.bgDark, "#0b1f18");
  assert.equal(SALDO_ENTITY.onMain, "#ffffff");
  assert.equal(SALDO_ENTITY.onAccent, "#1a1a1a");
  // Pary z tabeli dowodowej §5.10.
  assert.ok(contrastRatio(SALDO_ENTITY.main, SALDO_ENTITY.onMain) >= 4.5);
  assert.ok(contrastRatio(SALDO_ENTITY.accent, SALDO_ENTITY.onAccent) >= 4.5);
  assert.ok(contrastRatio(SALDO_ENTITY.accent, SALDO_ENTITY.bgDark) >= 4.5);
});

test("looks: ciemna baza Wyglądu 3 nie jest czystą czernią (§13.5)", () => {
  assert.notEqual(LOOK3_SURFACES.dark.base, "#000000");
  assert.notEqual(LOOK3_SURFACES.dark.glass, "#000000");
});

test("looks: kontrasty tekstu na EFEKTYWNYM szkle ≥ 4.5:1 w obu wariantach (§13.5)", () => {
  const lightGlass = compositeOver(
    LOOK3_SURFACES.light.glass,
    LOOK3_SURFACES.light.glassAlpha,
    LOOK3_SURFACES.light.base,
  );
  const darkGlass = compositeOver(
    LOOK3_SURFACES.dark.glass,
    LOOK3_SURFACES.dark.glassAlpha,
    LOOK3_SURFACES.dark.base,
  );
  // Jasny: tekst i przygaszony na jasnym szkle; kolor główny jako tekst (P-1).
  assert.ok(contrastRatio(LOOK3_SURFACES.light.text, lightGlass) >= 4.5);
  assert.ok(contrastRatio(LOOK3_SURFACES.light.muted, lightGlass) >= 4.5);
  assert.ok(contrastRatio(SALDO_ENTITY.main, lightGlass) >= 4.5);
  // Ciemny: tekst i przygaszony na ciemnym szkle; akcent jako tekst (P-3).
  assert.ok(contrastRatio(LOOK3_SURFACES.dark.text, darkGlass) >= 4.5);
  assert.ok(contrastRatio(LOOK3_SURFACES.dark.muted, darkGlass) >= 4.5);
  assert.ok(contrastRatio(SALDO_ENTITY.accent, darkGlass) >= 4.5);
  assert.ok(contrastRatio(SALDO_ENTITY.accent, LOOK3_SURFACES.dark.base) >= 4.5);
  // Dymek użytkownika i akcja główna: biały tekst na szmaragdzie (P-4).
  assert.ok(contrastRatio("#ffffff", SALDO_ENTITY.main) >= 4.5);
});

test("looks: geometria Wyglądu 3 siedzi w siatce 8 pt (§13.3)", () => {
  for (const value of [
    LOOK3_GRID.radiusIsland,
    LOOK3_GRID.radiusDock,
    LOOK3_GRID.radiusBubble,
    LOOK3_GRID.radiusBubbleTail,
  ]) {
    assert.equal(value % 8, 0, `promień ${value} poza siatką 8 pt`);
  }
  assert.equal(LOOK3_GRID.hairline, 1);
});

test("looks: compositeOver składa kolory poprawnie", () => {
  assert.equal(compositeOver("#ffffff", 1, "#000000"), "#ffffff");
  assert.equal(compositeOver("#ffffff", 0, "#000000"), "#000000");
  assert.equal(compositeOver("#000000", 0.5, "#ffffff"), "#808080");
});

test("looks: warstwa CSS istnieje, jest scoped do look3 i niesie znaki §13.4", () => {
  const css = readFileSync(
    new URL("../src/app/look3.css", import.meta.url),
    "utf8",
  );
  assert.ok(css.includes('[data-look="look3"]'), "brak scope look3");
  assert.ok(css.includes("backdrop-filter: blur(18px) saturate(1.4)"), "szkło: blur+saturacja");
  assert.ok(css.includes("border-radius: 999px"), "pływający dock / piguły");
  assert.ok(css.includes("border-radius: 32px"), "dock composera");
  assert.ok(css.includes("radial-gradient"), "aura gradient-mesh");
  assert.ok(css.includes("#0a6e4f") && css.includes("#3fe0a8"), "znaki SALDO §5.4");
  assert.ok(css.includes('[data-theme="contrast"]'), "wariant kontrastowy bez szkła");
  // Czysta czerń występuje w regułach arkusza wyłącznie w sekcji
  // kontrastowej (komentarze pomijamy — mówią o zakazie, nie malują).
  const rulesOnly = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const beforeContrast = rulesOnly.split('[data-theme="contrast"]')[0] ?? "";
  assert.ok(!beforeContrast.includes("#000000"), "#000 poza wariantem kontrastowym");
});

test("looks: layout stawia data-look, a mechanizm motywów zna LOOK_COOKIE", () => {
  const layout = readFileSync(
    new URL("../src/app/layout.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(layout.includes("data-look={look}"));
  assert.ok(layout.includes("normalizeLook"));
  assert.ok(layout.includes('import "./look3.css"'));
  const settings = readFileSync(
    new URL("../src/app/settings/app/page.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(settings.includes("LOOK_COOKIE"), "wybór wyglądu w istniejącym mechanizmie motywów");
  assert.ok(settings.includes('setAttribute("data-look", next)'), "zastosowanie na żywo");
});

test("looks: rejestr jest uczciwy o warstwie look2 (brak udawanej skórki)", () => {
  assert.equal(lookDefinition("look2").hasOwnSurface, false);
  assert.equal(lookDefinition("look3").hasOwnSurface, true);
  assert.equal(lookDefinition("look1").hasOwnSurface, true);
  for (const look of LOOKS) {
    assert.ok(lookDefinition(look).labelPl.length > 0);
    assert.ok(lookDefinition(look).hintPl.length > 0);
  }
});
