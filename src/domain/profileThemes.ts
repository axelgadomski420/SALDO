import type { OrganizationKind } from "./organizations.ts";
import type { ProfileId } from "./pricing.ts";

/**
 * Visual identity of the four SALDO profiles and the six autonomy
 * levels (docs/PROFILE_THEMES.md).
 *
 * Premium palette, one hue family per profile:
 *  - PRIVATE    — turquoise
 *  - JDG        — blue
 *  - COMPANY    — graphite-gold
 *  - FOUNDATION — green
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
    accentLight: "#0a6e61",
    accentDark: "#4fd8c8",
    accentOnLight: "#0a6e61",
    accentOnDark: "#4fd8c8",
    softLight: "rgba(10, 110, 97, 0.1)",
    softDark: "rgba(79, 216, 200, 0.12)",
  },
  JDG: {
    profile: "JDG",
    kind: "jdg",
    labelPl: "Jednoosobowa działalność gospodarcza",
    labelEn: "Sole proprietorship",
    shortPl: "JDG",
    icon: "▲",
    accentLight: "#0a5cb0",
    accentDark: "#79b8ff",
    accentOnLight: "#0a5cb0",
    accentOnDark: "#79b8ff",
    softLight: "rgba(10, 92, 176, 0.1)",
    softDark: "rgba(121, 184, 255, 0.14)",
  },
  COMPANY: {
    profile: "COMPANY",
    kind: "company",
    labelPl: "Spółka",
    labelEn: "Company",
    shortPl: "Spółka",
    icon: "■",
    accentLight: "#7a5c00",
    accentDark: "#e3b341",
    accentOnLight: "#7a5c00",
    accentOnDark: "#e3b341",
    softLight: "rgba(122, 92, 0, 0.1)",
    softDark: "rgba(227, 179, 65, 0.14)",
  },
  FOUNDATION: {
    profile: "FOUNDATION",
    kind: "ngo",
    labelPl: "Fundacja",
    labelEn: "Foundation",
    shortPl: "Fundacja",
    icon: "◆",
    accentLight: "#136f2f",
    accentDark: "#6fdc8c",
    accentOnLight: "#136f2f",
    accentOnDark: "#6fdc8c",
    softLight: "rgba(19, 111, 47, 0.1)",
    softDark: "rgba(111, 220, 140, 0.12)",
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
