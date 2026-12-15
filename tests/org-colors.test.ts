import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ORG_COLOR_VARIANTS,
  PROFILE_THEMES,
  contrastRatio,
  isOrgColorVariantFor,
  orgColorVariant,
  orgColorVariantsFor,
  type ProfileTheme,
} from "../src/domain/profileThemes.ts";
import type { ProfileId } from "../src/domain/pricing.ts";

const LIGHT_BACKGROUNDS = ["#f6f7f9", "#ffffff"];
const DARK_BACKGROUNDS = ["#0a0c10", "#000000"];
const PROFILES = Object.keys(PROFILE_THEMES) as ProfileId[];

test("every profile family has exactly three organization variants", () => {
  for (const profile of PROFILES) {
    assert.equal(orgColorVariantsFor(profile).length, 3, profile);
  }
  assert.equal(ORG_COLOR_VARIANTS.length, 12);
});

test("variant ids are unique and accents differ inside each family", () => {
  const ids = new Set(ORG_COLOR_VARIANTS.map((v) => v.id));
  assert.equal(ids.size, ORG_COLOR_VARIANTS.length);
  for (const profile of PROFILES) {
    const accents = new Set(
      orgColorVariantsFor(profile).map((v) => v.accentLight),
    );
    accents.add((PROFILE_THEMES[profile] as ProfileTheme).accentLight);
    // default + 3 variants = 4 distinct colours per family
    assert.equal(accents.size, 4, profile);
  }
});

test("every variant accent passes WCAG AA as text on app backgrounds", () => {
  for (const variant of ORG_COLOR_VARIANTS) {
    for (const bg of LIGHT_BACKGROUNDS) {
      assert.ok(
        contrastRatio(variant.accentLight, bg) >= 4.5,
        `${variant.id} light on ${bg}: ${contrastRatio(variant.accentLight, bg)}`,
      );
    }
    for (const bg of DARK_BACKGROUNDS) {
      assert.ok(
        contrastRatio(variant.accentDark, bg) >= 4.5,
        `${variant.id} dark on ${bg}: ${contrastRatio(variant.accentDark, bg)}`,
      );
    }
  }
});

test("a variant is valid only inside its own profile family", () => {
  assert.equal(isOrgColorVariantFor("company-ametyst", "COMPANY"), true);
  assert.equal(isOrgColorVariantFor("company-ametyst", "FOUNDATION"), false);
  assert.equal(isOrgColorVariantFor("foundation-lesna", "FOUNDATION"), true);
  assert.equal(isOrgColorVariantFor("nie-istnieje", "COMPANY"), false);
  assert.equal(orgColorVariant(null), null);
  assert.equal(orgColorVariant("jdg-turkus")?.profile, "JDG");
});
