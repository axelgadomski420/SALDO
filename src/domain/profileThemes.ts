import type { OrganizationKind } from "./organizations.ts";
import type { ProfileId } from "./pricing.ts";

/**
 * Visual identity of the four SALDO profiles and the six autonomy
 * levels (docs/PROFILE_THEMES.md). LUMEN X (2026-12-15): this module
 * is the profile projection of the central identity registry in
 * ./identity.ts — values must match the registry exactly (enforced
 * by tests/identity.test.ts).
 *
 * Premium palette, one hue family per profile:
 *  - PRIVATE    — sapphire / ice blue
 *  - JDG        — electric teal / turquoise
 *  - COMPANY    — deep violet / ultraviolet
 *  - FOUNDATION — emerald / jade
 *
 * WCAG 2.2 AA contract: every accent below is used as text on the
 * app backgrounds, so each light accent reaches ≥ 4.5:1 on the light
 * background (#f6f7f9) and on a white surface (#ffffff), and each
 * dark accent reaches ≥ 4.5:1 on the dark background (#0a0c10) and
 * on pure black (#000000, contrast theme). Verified by
 * tests/profile-themes.test.ts. Colour is never the only signal:
 * every profile and level also carries a text label and a distinct
 * text-symbol icon.
 */
export interface ProfileTheme {
  readonly profile: ProfileId;
  readonly kind: OrganizationKind;
  readonly labelPl: string;
  readonly labelEn: string;
  readonly shortPl: string;
  /** Single text symbol, distinct per profile (never colour-only). */
  readonly icon: string;
  /** Accent for the light theme (text on #f6f7f9 / #ffffff). */
  readonly accentLight: string;
  /** Accent for the dark and contrast themes (text on #0a0c10 / #000000). */
  readonly accentDark: string;
  /** Accent when placed on a white surface (#ffffff), light theme. */
  readonly accentOnLight: string;
  /** Accent when placed on a dark surface (#0a0c10), dark theme. */
  readonly accentOnDark: string;
  /** Soft tinted background for the light theme. */
  readonly softLight: string;
  /** Soft tinted background for the dark theme. */
  readonly softDark: string;
}

export const PROFILE_THEMES: Readonly<Record<ProfileId, ProfileTheme>> = {
  PRIVATE: {
    profile: "PRIVATE",
    kind: "personal",
    labelPl: "Osoba prywatna",
    labelEn: "Private individual",
    shortPl: "Prywatny",
    icon: "●",
    accentLight: "#0b4fa8",
    accentDark: "#93d4ff",
    accentOnLight: "#0b4fa8",
    accentOnDark: "#93d4ff",
    softLight: "rgba(11, 79, 168, 0.1)",
    softDark: "rgba(147, 212, 255, 0.14)",
  },
  JDG: {
    profile: "JDG",
    kind: "jdg",
    labelPl: "Jednoosobowa działalność gospodarcza",
    labelEn: "Sole proprietorship",
    shortPl: "JDG",
    icon: "▲",
    accentLight: "#0a6e61",
    accentDark: "#4fd8c8",
    accentOnLight: "#0a6e61",
    accentOnDark: "#4fd8c8",
    softLight: "rgba(10, 110, 97, 0.1)",
    softDark: "rgba(79, 216, 200, 0.12)",
  },
  COMPANY: {
    profile: "COMPANY",
    kind: "company",
    labelPl: "Spółka",
    labelEn: "Company",
    shortPl: "Spółka",
    icon: "■",
    accentLight: "#5e2b97",
    accentDark: "#c9a7ff",
    accentOnLight: "#5e2b97",
    accentOnDark: "#c9a7ff",
    softLight: "rgba(94, 43, 151, 0.1)",
    softDark: "rgba(201, 167, 255, 0.14)",
  },
  FOUNDATION: {
    profile: "FOUNDATION",
    kind: "ngo",
    labelPl: "Fundacja",
    labelEn: "Foundation",
    shortPl: "Fundacja",
    icon: "◆",
    accentLight: "#0a6e4f",
    accentDark: "#3fe0a8",
    accentOnLight: "#0a6e4f",
    accentOnDark: "#3fe0a8",
    softLight: "rgba(10, 110, 79, 0.1)",
    softDark: "rgba(63, 224, 168, 0.12)",
  },
};

export function profileTheme(profile: ProfileId): ProfileTheme {
  const theme = PROFILE_THEMES[profile];
  if (!theme) throw new Error(`Unknown profile: ${profile}`);
  return theme;
}

/**
 * kind → profile, mirroring profileOfKind in ./command.ts. Kept local
 * (and pinned by tests/profile-themes.test.ts) so client components
 * can import this module without pulling in the command domain graph.
 */
const PROFILE_BY_KIND: Readonly<Record<OrganizationKind, ProfileId>> = {
  personal: "PRIVATE",
  jdg: "JDG",
  company: "COMPANY",
  ngo: "FOUNDATION",
};

export function themeForKind(kind: OrganizationKind): ProfileTheme {
  return profileTheme(PROFILE_BY_KIND[kind]);
}

/* ----------------- Per-organization colour variants ----------------- */

/**
 * Each organization picks its own colour variant inside its profile
 * family (docs/PROFILE_THEMES.md): three companies of one owner are
 * three different colours, likewise foundations. The variant id is
 * stored on organizations.color_variant; null means the profile
 * default (the base PROFILE_THEMES accent). LUMEN X renamed the ids
 * whose hue left the re-hued families — stored values are remapped
 * by migration 0062 (ORG_VARIANT_REMAP in ./identity.ts). Every variant accent
 * passes the same WCAG 2.2 AA contract as the profile accents
 * (≥ 4.5:1 as text on the light and dark backgrounds), verified by
 * tests/profile-themes.test.ts. Colour is never the only signal: the
 * organization name and the profile label are always shown as text.
 */
export interface OrgColorVariant {
  readonly id: string;
  readonly profile: ProfileId;
  readonly namePl: string;
  readonly nameEn: string;
  readonly accentLight: string;
  readonly accentDark: string;
}

export const ORG_COLOR_VARIANTS: readonly OrgColorVariant[] = [
  // PRIVATE — sapphire / ice blue family (LUMEN X)
  { id: "private-morski", profile: "PRIVATE", namePl: "Morski", nameEn: "Marine", accentLight: "#083d7a", accentDark: "#7ab8ff" },
  { id: "private-szafir", profile: "PRIVATE", namePl: "Szafir", nameEn: "Sapphire", accentLight: "#0a3d91", accentDark: "#8fb0ff" },
  { id: "private-lodowy", profile: "PRIVATE", namePl: "Lodowy", nameEn: "Ice", accentLight: "#0e6394", accentDark: "#a8dcff" },
  // JDG — electric teal / turquoise family (LUMEN X)
  { id: "jdg-turkus", profile: "JDG", namePl: "Turkus", nameEn: "Turquoise", accentLight: "#076e7e", accentDark: "#5adce8" },
  { id: "jdg-morski", profile: "JDG", namePl: "Morski", nameEn: "Marine", accentLight: "#065a6e", accentDark: "#5ec8dc" },
  { id: "jdg-petrol", profile: "JDG", namePl: "Petrol", nameEn: "Petrol", accentLight: "#084c61", accentDark: "#4fc3d8" },
  // COMPANY — deep violet / ultraviolet family (LUMEN X)
  { id: "company-ametyst", profile: "COMPANY", namePl: "Ametyst", nameEn: "Amethyst", accentLight: "#6d28a8", accentDark: "#d3a6ff" },
  { id: "company-ultrafiolet", profile: "COMPANY", namePl: "Ultrafiolet", nameEn: "Ultraviolet", accentLight: "#4a1e8f", accentDark: "#b79aff" },
  { id: "company-sliwka", profile: "COMPANY", namePl: "Śliwka", nameEn: "Plum", accentLight: "#73266d", accentDark: "#e8a0d8" },
  // FOUNDATION — emerald / jade family (LUMEN X)
  { id: "foundation-lesna", profile: "FOUNDATION", namePl: "Leśna", nameEn: "Forest", accentLight: "#0a4d3a", accentDark: "#4fd8ae" },
  { id: "foundation-nefryt", profile: "FOUNDATION", namePl: "Nefryt", nameEn: "Jade", accentLight: "#0b7263", accentDark: "#5ee8c8" },
  { id: "foundation-mieta", profile: "FOUNDATION", namePl: "Mięta", nameEn: "Mint", accentLight: "#0d7a5f", accentDark: "#5ee8b5" },
];

export function orgColorVariant(id: string | null | undefined): OrgColorVariant | null {
  if (!id) return null;
  return ORG_COLOR_VARIANTS.find((variant) => variant.id === id) ?? null;
}

export function orgColorVariantsFor(profile: ProfileId): OrgColorVariant[] {
  return ORG_COLOR_VARIANTS.filter((variant) => variant.profile === profile);
}

/** A variant is valid only inside its own profile family. */
export function isOrgColorVariantFor(id: string, profile: ProfileId): boolean {
  const variant = orgColorVariant(id);
  return variant !== null && variant.profile === profile;
}

/* ------------------------- WCAG contrast --------------------------- */

function hexToRgb(hex: string): [number, number, number] {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) throw new Error(`Invalid hex colour: ${hex}`);
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** WCAG 2.x relative luminance of an #rrggbb colour, in [0, 1]. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio between two #rrggbb colours, in [1, 21]. */
export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/* ------------------------- Autonomy levels ------------------------- */

export interface AutonomyLevelTheme {
  readonly level: 0 | 1 | 2 | 3 | 4 | 5;
  readonly namePl: string;
  readonly nameEn: string;
  /** Colour for the light theme (≥ 4.5:1 on #f6f7f9 and #ffffff). */
  readonly colorLight: string;
  /** Colour for the dark/contrast themes (≥ 4.5:1 on #0a0c10 and #000000). */
  readonly colorDark: string;
}

/**
 * Rising intensity grey → turquoise → blue → amber → green →
 * graphite-gold. The level number and name are always shown as text,
 * so the colour is a redundant cue only.
 */
export const AUTONOMY_LEVEL_THEMES: readonly AutonomyLevelTheme[] = [
  { level: 0, namePl: "Obserwacja", nameEn: "Observation", colorLight: "#4d5665", colorDark: "#9aa3b2" },
  { level: 1, namePl: "Doradztwo", nameEn: "Advice", colorLight: "#0a6e61", colorDark: "#4fd8c8" },
  { level: 2, namePl: "Przygotowanie", nameEn: "Preparation", colorLight: "#0a5cb0", colorDark: "#79b8ff" },
  { level: 3, namePl: "Akceptacja", nameEn: "Approval", colorLight: "#7a4d00", colorDark: "#f2c94c" },
  { level: 4, namePl: "Delegowane wykonanie", nameEn: "Delegated execution", colorLight: "#136f2f", colorDark: "#6fdc8c" },
  { level: 5, namePl: "Monitorowanie i optymalizacja", nameEn: "Monitoring & optimization", colorLight: "#7a5c00", colorDark: "#e3b341" },
];

export function autonomyLevelTheme(level: number): AutonomyLevelTheme {
  const theme = AUTONOMY_LEVEL_THEMES.find((t) => t.level === level);
  if (!theme) throw new Error(`Unknown autonomy level: ${level}`);
  return theme;
}
