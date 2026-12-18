import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  IDENTITY_REGISTRY,
  MODULE_ACCENTS,
  ORG_VARIANT_REMAP,
  SEMANTIC_COLORS,
  hueOf,
  identityForProfile,
  identityTheme,
  moduleAccentForHref,
  moduleAccentForRoute,
  rgbDistance,
  type IdentityId,
} from "../src/domain/identity.ts";
import {
  ORG_COLOR_VARIANTS,
  PROFILE_THEMES,
  contrastRatio,
  orgColorVariantsFor,
} from "../src/domain/profileThemes.ts";
import type { ProfileId } from "../src/domain/pricing.ts";

const LIGHT_BGS = ["#f6f7f9", "#ffffff"] as const;
const DARK_BGS = ["#0a0c10", "#000000"] as const;
const PROFILES: readonly ProfileId[] = [
  "PRIVATE",
  "JDG",
  "COMPANY",
  "FOUNDATION",
];
const GLOBALS_CSS = readFileSync(
  new URL("../src/app/globals.css", import.meta.url),
  "utf8",
);

test("identity: rejestr ma 9 tożsamości; RADAR i MUSE są rezerwowe", () => {
  const ids = Object.keys(IDENTITY_REGISTRY) as IdentityId[];
  assert.equal(ids.length, 9);
  // UI-UNIF (2026-12-16): LUMLIST dostał własny wpis — złoto „Światło"
  // (wcześniej rejestr nie znał LUMLIST, a budowa świeciła indygo CORE).
  assert.equal(identityTheme("LUMLIST").status, "active");
  assert.equal(identityTheme("LUMLIST").accentLight, "#856800");
  assert.equal(identityTheme("LUMLIST").accentDark, "#ffd166");
  assert.equal(identityTheme("RADAR").status, "reserve");
  assert.equal(identityTheme("MUSE").status, "reserve");
  assert.equal(identityTheme("CORE").status, "active");
  // CF-22 (2026-12-15): HALO dostało własną tożsamość (różana
  // aureola) — wcześniej pożyczało morski akcent żywego CORE.
  assert.equal(identityTheme("HALO").status, "active");
  assert.equal(identityTheme("HALO").accentLight, "#c2185b");
  assert.equal(identityTheme("HALO").accentDark, "#ff9eb5");
  for (const profile of PROFILES) {
    const identity = identityForProfile(profile);
    assert.equal(identity.status, "active");
    assert.equal(identity.profile, profile);
  }
  assert.throws(() => identityTheme("UNKNOWN" as IdentityId));
});

test("identity: rejestr i PROFILE_THEMES są zgodne co do wartości", () => {
  for (const profile of PROFILES) {
    const identity = identityForProfile(profile);
    const theme = PROFILE_THEMES[profile];
    assert.equal(identity.accentLight, theme.accentLight, profile);
    assert.equal(identity.accentDark, theme.accentDark, profile);
    assert.equal(identity.softLight, theme.softLight, profile);
    assert.equal(identity.softDark, theme.softDark, profile);
    assert.equal(identity.icon, theme.icon, profile);
  }
});

test("identity: każdy akcent tożsamości ma kontrast ≥ 4.5:1 (WCAG 2.2 AA)", () => {
  for (const identity of Object.values(IDENTITY_REGISTRY)) {
    for (const bg of LIGHT_BGS) {
      assert.ok(
        contrastRatio(identity.accentLight, bg) >= 4.5,
        `${identity.id} light na ${bg}: ${contrastRatio(identity.accentLight, bg).toFixed(2)}`,
      );
    }
    for (const bg of DARK_BGS) {
      assert.ok(
        contrastRatio(identity.accentDark, bg) >= 4.5,
        `${identity.id} dark na ${bg}: ${contrastRatio(identity.accentDark, bg).toFixed(2)}`,
      );
    }
    assert.ok(identity.namePl.length > 0 && identity.nameEn.length > 0);
    assert.equal([...identity.icon].length, 1, identity.id);
  }
  const icons = Object.values(IDENTITY_REGISTRY).map((i) => i.icon);
  assert.equal(new Set(icons).size, icons.length);
});

/** Family hue windows (degrees) — base + variants must stay inside. */
const FAMILY_HUE: Readonly<Record<ProfileId, readonly [number, number]>> = {
  PRIVATE: [195, 230],
  JDG: [160, 200],
  COMPANY: [250, 320],
  FOUNDATION: [145, 180],
};

test("identity: odcienie wariantów organizacji zostają w rodzinie profilu", () => {
  for (const profile of PROFILES) {
    const [min, max] = FAMILY_HUE[profile];
    const base = PROFILE_THEMES[profile];
    for (const hex of [base.accentLight, base.accentDark]) {
      const hue = hueOf(hex);
      assert.ok(
        hue >= min && hue <= max,
        `${profile} baza ${hex} hue ${hue.toFixed(0)} poza [${min}, ${max}]`,
      );
    }
    for (const variant of orgColorVariantsFor(profile)) {
      for (const hex of [variant.accentLight, variant.accentDark]) {
        const hue = hueOf(hex);
        assert.ok(
          hue >= min && hue <= max,
          `${variant.id} ${hex} hue ${hue.toFixed(0)} poza rodziną ${profile} [${min}, ${max}]`,
        );
      }
    }
  }
});

const SEMANTIC_HEXES: readonly string[] = Object.values(SEMANTIC_COLORS).flatMap(
  (color) => [color.light, color.dark, color.contrast],
);

test("identity: kolory semantyczne są stałe w CSS i zarezerwowane", () => {
  // The CSS tokens mirror the registry exactly (set equality per token).
  for (const [name, color] of Object.entries(SEMANTIC_COLORS)) {
    const found = new Set(
      [...GLOBALS_CSS.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`, "g"))].map(
        (match) => match[1],
      ),
    );
    assert.deepEqual(
      found,
      new Set([color.light, color.dark, color.contrast]),
      `--${name} w globals.css vs rejestr`,
    );
  }
  // No identity or variant accent reuses a semantic colour.
  const identityHexes = [
    ...Object.values(IDENTITY_REGISTRY).flatMap((i) => [
      i.accentLight,
      i.accentDark,
    ]),
    ...ORG_COLOR_VARIANTS.flatMap((v) => [v.accentLight, v.accentDark]),
  ];
  for (const hex of identityHexes) {
    assert.ok(!SEMANTIC_HEXES.includes(hex), `${hex} koliduje z semantyką`);
  }
  // The two near families keep a real RGB distance from their semantic
  // neighbours (emerald identity vs success, amber reserve vs warning).
  for (const mode of ["accentLight", "accentDark"] as const) {
    assert.ok(
      rgbDistance(
        IDENTITY_REGISTRY.SALDO_FOUNDATION[mode],
        mode === "accentLight"
          ? SEMANTIC_COLORS.success.light
          : SEMANTIC_COLORS.success.dark,
      ) >= 28,
      `FOUNDATION ${mode} za blisko success`,
    );
    assert.ok(
      rgbDistance(
        IDENTITY_REGISTRY.RADAR[mode],
        mode === "accentLight"
          ? SEMANTIC_COLORS.warning.light
          : SEMANTIC_COLORS.warning.dark,
      ) >= 28,
      `RADAR ${mode} za blisko warning`,
    );
  }
});

test("identity: akcenty modułów są podrzędne, odrębne i czytelne", () => {
  const ids = MODULE_ACCENTS.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  const prefixes = MODULE_ACCENTS.map((m) => m.routePrefix);
  assert.equal(new Set(prefixes).size, prefixes.length);
  const identityHexes = new Set(
    Object.values(IDENTITY_REGISTRY).flatMap((i) => [
      i.accentLight,
      i.accentDark,
    ]),
  );
  for (const module of MODULE_ACCENTS) {
    for (const hex of [module.accentLight, module.accentDark]) {
      assert.ok(!SEMANTIC_HEXES.includes(hex), `${module.id} = semantyka`);
      assert.ok(
        Math.min(...SEMANTIC_HEXES.map((s) => rgbDistance(hex, s))) >= 28,
        `${module.id} ${hex} za blisko koloru semantycznego`,
      );
      // The CORE module intentionally borrows the CORE identity.
      if (module.id !== "core") {
        assert.ok(
          !identityHexes.has(hex),
          `${module.id} ${hex} przejmuje kolor tożsamości`,
        );
      }
      const bgs = hex === module.accentLight ? LIGHT_BGS : DARK_BGS;
      for (const bg of bgs) {
        assert.ok(
          contrastRatio(hex, bg) >= 3,
          `${module.id} ${hex} na ${bg}: ${contrastRatio(hex, bg).toFixed(2)} < 3 (non-text)`,
        );
      }
    }
  }
  for (let i = 0; i < MODULE_ACCENTS.length; i++) {
    for (let j = i + 1; j < MODULE_ACCENTS.length; j++) {
      const a = MODULE_ACCENTS[i];
      const b = MODULE_ACCENTS[j];
      const distance = Math.min(
        rgbDistance(a.accentLight, b.accentLight),
        rgbDistance(a.accentDark, b.accentDark),
      );
      assert.ok(distance >= 20, `moduły ${a.id}/${b.id} za blisko: ${distance.toFixed(0)}`);
    }
  }
  assert.equal(moduleAccentForRoute("/invoices/new")?.id, "invoices");
  assert.equal(moduleAccentForRoute("/taxes/jpk")?.id, "taxes");
  assert.equal(moduleAccentForRoute("/core-brain")?.id, "core");
  assert.equal(moduleAccentForRoute("/nieznane"), null);
  assert.equal(moduleAccentForHref("/banking")?.id, "banking");
});

function cssAccent(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped} \\{[^}]*?--accent:\\s*(#[0-9a-f]{6});`).exec(
    GLOBALS_CSS,
  );
  assert.ok(match, `brak bloku CSS dla selektora ${selector}`);
  return match[1];
}

test("identity: globals.css jest projekcją rejestru (brak dryfu tokenów)", () => {
  for (const profile of PROFILES) {
    const theme = PROFILE_THEMES[profile];
    assert.equal(
      cssAccent(`:root[data-profile="${profile}"]`),
      theme.accentDark,
      `${profile} dark`,
    );
    assert.equal(
      cssAccent(`:root[data-theme="light"][data-profile="${profile}"]`),
      theme.accentLight,
      `${profile} light`,
    );
    assert.equal(
      cssAccent(`:root[data-theme="contrast"][data-profile="${profile}"]`),
      theme.accentDark,
      `${profile} contrast`,
    );
  }
  for (const variant of ORG_COLOR_VARIANTS) {
    assert.equal(
      cssAccent(`:root[data-org-variant="${variant.id}"]`),
      variant.accentDark,
      `${variant.id} dark`,
    );
    assert.equal(
      cssAccent(`:root[data-theme="light"][data-org-variant="${variant.id}"]`),
      variant.accentLight,
      `${variant.id} light`,
    );
    assert.equal(
      cssAccent(`:root[data-theme="contrast"][data-org-variant="${variant.id}"]`),
      variant.accentDark,
      `${variant.id} contrast`,
    );
  }
});

test("identity: remap wariantów LUMEN X jest kompletny i zgodny z migracjami", () => {
  const familyPrefix: Readonly<Record<string, ProfileId>> = {
    private: "PRIVATE",
    jdg: "JDG",
    company: "COMPANY",
    foundation: "FOUNDATION",
  };
  const pg = readFileSync(
    new URL("../db/migrations/0062_lumen_x_identity.sql", import.meta.url),
    "utf8",
  );
  const d1 = readFileSync(
    new URL("../db/d1/0002_lumen_x_identity.sql", import.meta.url),
    "utf8",
  );
  for (const [oldId, newId] of Object.entries(ORG_VARIANT_REMAP)) {
    const target = ORG_COLOR_VARIANTS.find((v) => v.id === newId);
    assert.ok(target, `cel remapu ${newId} nie istnieje w rejestrze`);
    assert.equal(
      ORG_COLOR_VARIANTS.find((v) => v.id === oldId),
      undefined,
      `stare id ${oldId} nadal istnieje w rejestrze`,
    );
    assert.equal(
      target.profile,
      familyPrefix[oldId.split("-")[0]],
      `${oldId} -> ${newId} zmienia rodzinę`,
    );
    const statement = `set color_variant = '${newId}' where color_variant = '${oldId}'`;
    assert.ok(pg.includes(statement), `migracja PG nie zawiera ${oldId}`);
    assert.ok(d1.includes(statement), `migracja D1 nie zawiera ${oldId}`);
  }
});

test("identity: wskaźnik kontekstu jest podłączony w ProfileBar", () => {
  const bar = readFileSync(
    new URL("../src/app/ProfileBar.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(bar.includes("data-identity={identity.id}"));
  assert.ok(bar.includes("ContextNotice"));
  assert.ok(bar.includes("identityForProfile(active.profile)"));
  const notice = readFileSync(
    new URL("../src/app/ContextNotice.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(notice.includes("sessionStorage"));
  assert.ok(notice.includes('role="status"'));
});
