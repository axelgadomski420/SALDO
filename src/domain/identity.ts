import type { ProfileId } from "./pricing.ts";

/**
 * LUMEN X — central identity registry (docs/LUMEN_STYLE.md).
 *
 * ONE DESIGN LANGUAGE. MULTIPLE RECOGNIZABLE IDENTITIES.
 *
 * Every application context and entity type in the SALDO ecosystem has
 * exactly one identity here: the four SALDO profiles, the CORE brain
 * context, the HALO voice-secretary context (added 2026-12-15 in
 * CF-22, closing the gap recorded in CORE's UI_SYSTEM §9–§10), and
 * two reserve identities (RADAR, MUSE) registered ahead of their
 * products so a future application never invents a colour.
 * Components never hardcode identity colours: the active context
 * resolves through this registry (profile themes in
 * ./profileThemes.ts are the profile projection of this registry and
 * are kept in sync by tests/identity.test.ts, which also parses
 * globals.css and compares every projected token).
 *
 * Hierarchy (never inverted):
 *   1. primary identity — the active application / entity (this file),
 *   2. module accent — a subordinate marker (MODULE_ACCENTS below),
 *   3. semantic colours — success / warning / danger / info / pending
 *      (SEMANTIC_COLORS below): fixed forever, never reused as an
 *      identity or module colour. tests/identity.test.ts enforces
 *      hex-distinctness and a minimum RGB distance between the sets.
 *
 * WCAG 2.2 AA contract, same as profileThemes: every accentLight
 * reaches ≥ 4.5:1 as text on #f6f7f9 and #ffffff; every accentDark
 * reaches ≥ 4.5:1 on #0a0c10 and on #000000 (high-contrast theme).
 * Colour is never the only signal: each identity also carries a text
 * label and a distinct text-symbol icon.
 */
export type IdentityId =
  | "SALDO_PRIVATE"
  | "SALDO_JDG"
  | "SALDO_COMPANY"
  | "SALDO_FOUNDATION"
  | "CORE"
  | "HALO"
  | "LUMLIST"
  | "RADAR"
  | "MUSE";

export interface AppIdentity {
  readonly id: IdentityId;
  /** "active" ships in the UI; "reserve" is registered only. */
  readonly status: "active" | "reserve";
  /** Profile this identity projects to, or null for app contexts. */
  readonly profile: ProfileId | null;
  readonly namePl: string;
  readonly nameEn: string;
  /** Colour family, in words (never colour-only: label + icon too). */
  readonly familyPl: string;
  readonly familyEn: string;
  /** Single text symbol, distinct per identity. */
  readonly icon: string;
  readonly accentLight: string;
  readonly accentDark: string;
  readonly softLight: string;
  readonly softDark: string;
}

export const IDENTITY_REGISTRY: Readonly<Record<IdentityId, AppIdentity>> = {
  SALDO_PRIVATE: {
    id: "SALDO_PRIVATE",
    status: "active",
    profile: "PRIVATE",
    namePl: "SALDO — osoba prywatna",
    nameEn: "SALDO — private individual",
    familyPl: "Szafir i lód",
    familyEn: "Sapphire & ice",
    icon: "●",
    accentLight: "#0b4fa8",
    accentDark: "#93d4ff",
    softLight: "rgba(11, 79, 168, 0.1)",
    softDark: "rgba(147, 212, 255, 0.14)",
  },
  SALDO_JDG: {
    id: "SALDO_JDG",
    status: "active",
    profile: "JDG",
    namePl: "SALDO — jednoosobowa działalność gospodarcza",
    nameEn: "SALDO — sole proprietorship",
    familyPl: "Elektryczny turkus",
    familyEn: "Electric teal",
    icon: "▲",
    accentLight: "#0a6e61",
    accentDark: "#4fd8c8",
    softLight: "rgba(10, 110, 97, 0.1)",
    softDark: "rgba(79, 216, 200, 0.12)",
  },
  SALDO_COMPANY: {
    id: "SALDO_COMPANY",
    status: "active",
    profile: "COMPANY",
    namePl: "SALDO — spółka",
    nameEn: "SALDO — company",
    familyPl: "Głęboki fiolet i ultrafiolet",
    familyEn: "Deep violet & ultraviolet",
    icon: "■",
    accentLight: "#5e2b97",
    accentDark: "#c9a7ff",
    softLight: "rgba(94, 43, 151, 0.1)",
    softDark: "rgba(201, 167, 255, 0.14)",
  },
  SALDO_FOUNDATION: {
    id: "SALDO_FOUNDATION",
    status: "active",
    profile: "FOUNDATION",
    namePl: "SALDO — fundacja",
    nameEn: "SALDO — foundation",
    familyPl: "Szmaragd i nefryt",
    familyEn: "Emerald & jade",
    icon: "◆",
    accentLight: "#0a6e4f",
    accentDark: "#3fe0a8",
    softLight: "rgba(10, 110, 79, 0.1)",
    softDark: "rgba(63, 224, 168, 0.12)",
  },
  CORE: {
    id: "CORE",
    status: "active",
    profile: null,
    namePl: "CORE — mózg ekosystemu",
    nameEn: "CORE — ecosystem brain",
    familyPl: "Kosmiczne indygo",
    familyEn: "Cosmic indigo",
    icon: "◉",
    accentLight: "#3d348b",
    accentDark: "#a5a0ff",
    softLight: "rgba(61, 52, 139, 0.1)",
    softDark: "rgba(165, 160, 255, 0.14)",
  },
  HALO: {
    id: "HALO",
    status: "active",
    profile: null,
    namePl: "HALO — sekretarka głosowa",
    nameEn: "HALO — voice secretary",
    familyPl: "Różana aureola",
    familyEn: "Rose halo",
    icon: "◠",
    // CF-22 (2026-12-15): HALO's own identity, closing the gap in
    // CORE's UI_SYSTEM §9–§10. HALO previously borrowed the sea teal
    // #39d0c4 it shared with the live CORE build; the accent
    // reconciliation decision (registry wins — see CORE
    // docs/UI_SYSTEM.md §10) gives CORE its registered cosmic indigo
    // and HALO this rose family, which no other identity or semantic
    // colour occupies (verified: ≥ 4.5:1 contrast on both themes,
    // RGB distance ≥ 28 from every semantic hex). HALO's signature
    // shape is the voice wave of its conversations.
    accentLight: "#c2185b",
    accentDark: "#ff9eb5",
    softLight: "rgba(194, 24, 91, 0.1)",
    softDark: "rgba(255, 158, 181, 0.14)",
  },
  LUMLIST: {
    id: "LUMLIST",
    status: "active",
    profile: null,
    namePl: "LUMLIST — przeglądarka i poczta",
    nameEn: "LUMLIST — browser and mail",
    familyPl: "Światło",
    familyEn: "Light",
    icon: "☼",
    // UI-UNIF (2026-12-16): LUMLIST's own identity, closing the gap the
    // owner flagged in the CORE chat (2026-12-15 ~23:38): every entity
    // has its own colour from this registry, and LUMEN/LUMLIST was
    // shining with CORE's indigo — a borrowed colour. The owner's
    // decision: LUMLIST is "Światło" (Light) — warm gold #ffd166 on the
    // dark theme. The light-theme accent is the deep gold #856800, the
    // darkest gold that still reads as gold: verified 2026-12-16 —
    // contrast 5.28:1 on #ffffff and 4.93:1 on #f6f7f9; #ffd166 reaches
    // 13.57:1 on #0a0c10 and 14.56:1 on #000000; minimum RGB distance
    // to semantic colours and the RADAR reserve amber is 29.2 (light,
    // vs warning) / 30.1 (dark, vs warning) — above the ≥ 28 floor.
    accentLight: "#856800",
    accentDark: "#ffd166",
    softLight: "rgba(133, 104, 0, 0.1)",
    softDark: "rgba(255, 209, 102, 0.14)",
  },
  RADAR: {
    id: "RADAR",
    status: "reserve",
    profile: null,
    namePl: "RADAR (tożsamość rezerwowa)",
    nameEn: "RADAR (reserve identity)",
    familyPl: "Bursztyn i pomarańcz sygnałowa",
    familyEn: "Amber & signal orange",
    icon: "◎",
    accentLight: "#9a4a00",
    accentDark: "#ffab4a",
    softLight: "rgba(154, 74, 0, 0.1)",
    softDark: "rgba(255, 171, 74, 0.14)",
  },
  MUSE: {
    id: "MUSE",
    status: "reserve",
    profile: null,
    namePl: "MUSE (tożsamość rezerwowa)",
    nameEn: "MUSE (reserve identity)",
    familyPl: "Magenta",
    familyEn: "Magenta",
    icon: "✦",
    accentLight: "#a1126e",
    accentDark: "#ff7ad9",
    softLight: "rgba(161, 18, 110, 0.1)",
    softDark: "rgba(255, 122, 217, 0.14)",
  },
};

export function identityTheme(id: IdentityId): AppIdentity {
  const identity = IDENTITY_REGISTRY[id];
  if (!identity) throw new Error(`Unknown identity: ${id}`);
  return identity;
}

const IDENTITY_BY_PROFILE: Readonly<Record<ProfileId, IdentityId>> = {
  PRIVATE: "SALDO_PRIVATE",
  JDG: "SALDO_JDG",
  COMPANY: "SALDO_COMPANY",
  FOUNDATION: "SALDO_FOUNDATION",
};

export function identityForProfile(profile: ProfileId): AppIdentity {
  return identityTheme(IDENTITY_BY_PROFILE[profile]);
}

/* ------------------------- Semantic colours ------------------------ */

/**
 * Semantic colours are FIXED and RESERVED: they mean the same thing in
 * every application, profile and module, and no identity or module
 * accent may reuse them. The values mirror the --success / --warning /
 * --danger / --info / --pending tokens in globals.css (kept in sync by
 * tests/identity.test.ts).
 */
export interface SemanticColor {
  readonly light: string;
  readonly dark: string;
  /** High-contrast theme (on #000000). */
  readonly contrast: string;
}

export const SEMANTIC_COLORS: Readonly<
  Record<"success" | "warning" | "danger" | "info" | "pending", SemanticColor>
> = {
  success: { light: "#136f2f", dark: "#6fdc8c", contrast: "#66ff99" },
  warning: { light: "#7a4d00", dark: "#f2c94c", contrast: "#ffff66" },
  danger: { light: "#b42318", dark: "#ff9d94", contrast: "#ff8080" },
  info: { light: "#33566e", dark: "#9cc4d8", contrast: "#9cc4d8" },
  pending: { light: "#4d5665", dark: "#9aa3b2", contrast: "#c0c8d4" },
};

/* -------------------------- Module accents ------------------------- */

/**
 * Module accents are SECONDARY: a small marker (dot, thin rule) that
 * says which functional module you are in. They never override the
 * primary entity identity (--accent stays the entity's), never reuse a
 * semantic colour, and pass WCAG non-text contrast (≥ 3:1) on the app
 * backgrounds. The CORE module intentionally borrows the CORE identity
 * — the module IS the ecosystem brain's context.
 */
export interface ModuleAccent {
  readonly id: string;
  /** Route prefix this module owns (longest match wins). */
  readonly routePrefix: string;
  readonly labelPl: string;
  readonly labelEn: string;
  readonly accentLight: string;
  readonly accentDark: string;
}

export const MODULE_ACCENTS: readonly ModuleAccent[] = [
  { id: "command", routePrefix: "/command", labelPl: "Centrum dowodzenia", labelEn: "Command centre", accentLight: "#3a5a8a", accentDark: "#7fa8d8" },
  { id: "cases", routePrefix: "/cases", labelPl: "Sprawy", labelEn: "Cases", accentLight: "#8a5a20", accentDark: "#e0aa5a" },
  { id: "invoices", routePrefix: "/invoices", labelPl: "Faktury", labelEn: "Invoices", accentLight: "#1d6a8a", accentDark: "#6fc3e8" },
  { id: "documents", routePrefix: "/documents", labelPl: "Dokumenty", labelEn: "Documents", accentLight: "#5a6e1d", accentDark: "#b8d46f" },
  { id: "banking", routePrefix: "/banking", labelPl: "Bankowość", labelEn: "Banking", accentLight: "#2a4a9a", accentDark: "#8fa8ff" },
  { id: "accounting", routePrefix: "/accounting", labelPl: "Księgowość", labelEn: "Accounting", accentLight: "#7a4a6e", accentDark: "#d8a0cc" },
  { id: "taxes", routePrefix: "/taxes", labelPl: "Podatki", labelEn: "Taxes", accentLight: "#a1124a", accentDark: "#ff7aa8" },
  { id: "future", routePrefix: "/future", labelPl: "Prognoza", labelEn: "Forecast", accentLight: "#1d7a5a", accentDark: "#5ad8ae" },
  { id: "collections", routePrefix: "/collections", labelPl: "Windykacja", labelEn: "Collections", accentLight: "#9a4a1d", accentDark: "#f0955a" },
  { id: "core", routePrefix: "/core-brain", labelPl: "Mózg CORE", labelEn: "CORE brain", accentLight: "#3d348b", accentDark: "#a5a0ff" },
  { id: "lifecycle", routePrefix: "/lifecycle", labelPl: "Cykl życia firmy", labelEn: "Company lifecycle", accentLight: "#3a7a1d", accentDark: "#8ad85a" },
  { id: "billing", routePrefix: "/billing", labelPl: "Rozliczenia", labelEn: "Billing", accentLight: "#8a4a3a", accentDark: "#e8a075" },
  { id: "help", routePrefix: "/help", labelPl: "Pomoc", labelEn: "Help", accentLight: "#6a5a9a", accentDark: "#b8a8e8" },
];

export function moduleAccent(id: string): ModuleAccent | null {
  return MODULE_ACCENTS.find((module) => module.id === id) ?? null;
}

/** Longest-prefix route → module match; null outside known modules. */
export function moduleAccentForRoute(pathname: string): ModuleAccent | null {
  let best: ModuleAccent | null = null;
  for (const module of MODULE_ACCENTS) {
    if (
      pathname === module.routePrefix ||
      pathname.startsWith(`${module.routePrefix}/`)
    ) {
      if (!best || module.routePrefix.length > best.routePrefix.length) {
        best = module;
      }
    }
  }
  return best;
}

/** Convenience for link lists: same match on an href. */
export function moduleAccentForHref(href: string): ModuleAccent | null {
  return moduleAccentForRoute(href);
}

/* ------------------- Organization variant remap -------------------- */

/**
 * LUMEN X moved two profile families (PRIVATE turquoise → sapphire,
 * COMPANY graphite-gold → violet) and re-hued the other two, so the
 * 0051 variant ids whose hue left the family were renamed inside the
 * new family. organizations.color_variant values are remapped by
 * migration 0062 (PG) / 0002 (D1) using exactly this table; ids not
 * listed keep their id and only change hue.
 */
export const ORG_VARIANT_REMAP: Readonly<Record<string, string>> = {
  "private-szmaragd": "private-szafir",
  "private-petrol": "private-lodowy",
  "jdg-granat": "jdg-turkus",
  "jdg-stal": "jdg-morski",
  "jdg-indygo": "jdg-petrol",
  "company-miedz": "company-ametyst",
  "company-platyna": "company-ultrafiolet",
  "company-grafit": "company-sliwka",
  "foundation-oliwka": "foundation-nefryt",
};

/* --------------------------- Colour maths -------------------------- */

function hexToRgb(hex: string): [number, number, number] {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) throw new Error(`Invalid hex colour: ${hex}`);
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** HSL hue of an #rrggbb colour, in degrees [0, 360). */
export function hueOf(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => channel / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const delta = max - min;
  const sector =
    max === r
      ? (g - b) / delta + (g < b ? 6 : 0)
      : max === g
        ? (b - r) / delta + 2
        : (r - g) / delta + 4;
  return sector * 60;
}

/** Shortest distance between two hues, in degrees [0, 180]. */
export function hueDistance(hexA: string, hexB: string): number {
  const diff = Math.abs(hueOf(hexA) - hueOf(hexB)) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/** Euclidean distance between two #rrggbb colours in RGB space. */
export function rgbDistance(hexA: string, hexB: string): number {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}
