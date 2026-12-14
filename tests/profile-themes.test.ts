import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTONOMY_LEVEL_THEMES,
  PROFILE_THEMES,
  autonomyLevelTheme,
  contrastRatio,
  profileTheme,
  relativeLuminance,
  themeForKind,
} from "../src/domain/profileThemes.ts";
import type { ProfileId } from "../src/domain/pricing.ts";

const LIGHT_BGS = ["#f6f7f9", "#ffffff"] as const;
const DARK_BGS = ["#0a0c10", "#000000"] as const;
const PROFILES: readonly ProfileId[] = ["PRIVATE", "JDG", "COMPANY", "FOUNDATION"];

test("profile-themes: kontrast pomocniczy zgodny z WCAG (czarny/biały = 21)", () => {
  assert.ok(Math.abs(relativeLuminance("#000000")) < 1e-9);
  assert.ok(Math.abs(relativeLuminance("#ffffff") - 1) < 1e-9);
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 0.01);
  assert.ok(Math.abs(contrastRatio("#ffffff", "#000000") - 21) < 0.01);
});

for (const profile of PROFILES) {
  test(`profile-themes: akcenty ${profile} mają kontrast ≥ 4.5:1 (WCAG 2.2 AA)`, () => {
    const theme = profileTheme(profile);
    for (const bg of LIGHT_BGS) {
      assert.ok(
        contrastRatio(theme.accentLight, bg) >= 4.5,
        `${profile} accentLight ${theme.accentLight} na ${bg}: ${contrastRatio(theme.accentLight, bg).toFixed(2)}`,
      );
      assert.ok(
        contrastRatio(theme.accentOnLight, bg) >= 4.5,
        `${profile} accentOnLight ${theme.accentOnLight} na ${bg}: ${contrastRatio(theme.accentOnLight, bg).toFixed(2)}`,
      );
    }
    for (const bg of DARK_BGS) {
      assert.ok(
        contrastRatio(theme.accentDark, bg) >= 4.5,
        `${profile} accentDark ${theme.accentDark} na ${bg}: ${contrastRatio(theme.accentDark, bg).toFixed(2)}`,
      );
      assert.ok(
        contrastRatio(theme.accentOnDark, bg) >= 4.5,
        `${profile} accentOnDark ${theme.accentOnDark} na ${bg}: ${contrastRatio(theme.accentOnDark, bg).toFixed(2)}`,
      );
    }
  });

  test(`profile-themes: ${profile} ma niepuste etykiety PL/EN i ikonę tekstową`, () => {
    const theme = profileTheme(profile);
    assert.ok(theme.labelPl.length > 0);
    assert.ok(theme.labelEn.length > 0);
    assert.ok(theme.shortPl.length > 0);
    assert.equal([...theme.icon].length, 1);
    assert.equal(theme.profile, profile);
    assert.equal(PROFILE_THEMES[profile], theme);
  });
}

test("profile-themes: mapowanie kind → profil", () => {
  assert.equal(themeForKind("personal").profile, "PRIVATE");
  assert.equal(themeForKind("jdg").profile, "JDG");
  assert.equal(themeForKind("company").profile, "COMPANY");
  assert.equal(themeForKind("ngo").profile, "FOUNDATION");
  for (const profile of PROFILES) {
    assert.equal(themeForKind(profileTheme(profile).kind).profile, profile);
  }
});

test("profile-themes: kolory i ikony profili są unikalne", () => {
  const themes = PROFILES.map((p) => profileTheme(p));
  assert.equal(new Set(themes.map((t) => t.accentLight)).size, 4);
  assert.equal(new Set(themes.map((t) => t.accentDark)).size, 4);
  assert.equal(new Set(themes.map((t) => t.icon)).size, 4);
});

test("profile-themes: poziomy autonomii 0–5 mają kontrast ≥ 4.5:1 i etykiety", () => {
  assert.equal(AUTONOMY_LEVEL_THEMES.length, 6);
  AUTONOMY_LEVEL_THEMES.forEach((theme, index) => {
    assert.equal(theme.level, index);
    assert.equal(autonomyLevelTheme(index), theme);
    assert.ok(theme.namePl.length > 0);
    assert.ok(theme.nameEn.length > 0);
    for (const bg of LIGHT_BGS) {
      assert.ok(
        contrastRatio(theme.colorLight, bg) >= 4.5,
        `poziom ${theme.level} colorLight ${theme.colorLight} na ${bg}: ${contrastRatio(theme.colorLight, bg).toFixed(2)}`,
      );
    }
    for (const bg of DARK_BGS) {
      assert.ok(
        contrastRatio(theme.colorDark, bg) >= 4.5,
        `poziom ${theme.level} colorDark ${theme.colorDark} na ${bg}: ${contrastRatio(theme.colorDark, bg).toFixed(2)}`,
      );
    }
  });
  assert.throws(() => autonomyLevelTheme(6));
  assert.throws(() => profileTheme("UNKNOWN" as ProfileId));
});
