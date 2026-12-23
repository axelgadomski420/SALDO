// Czysty rdzeń PWA i dostępności SALDO: manifest, klasyfikacja żądań dla
// service workera, kolejka mutacji offline, kontrast WCAG i palety motywów.
// Bez zależności i bez API Node — moduł działa też w przeglądarce.
//
// Zasada bezpieczeństwa nadrzędna: odpowiedzi /api/* (dane finansowe) NIGDY
// nie trafiają do cache. Jedyny wyjątek w precache powłoki to publiczne
// ikony PNG pod /api/pwa/icon/*, wpisane jawnie na listę powłoki w sw.js;
// klasyfikacja żądań nadal traktuje je jak każde /api/* (api-network-only).

export const PWA_CACHE_VERSION = "saldo-shell-v2";

/** Rozmiary ikon PNG w manifeście (purpose "any"). */
export const PWA_ICON_SIZES = [72, 96, 128, 144, 152, 192, 384, 512] as const;

/** Powłoka aplikacji precache'owana przez service workera przy instalacji. */
export const PWA_SHELL_URLS: readonly string[] = [
  "/offline",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/api/pwa/icon/192",
  "/api/pwa/icon/512",
];

export type PwaLocale = "pl" | "en";

export interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose: "any" | "maskable";
}

export interface ManifestShortcut {
  name: string;
  short_name: string;
  description: string;
  url: string;
  icons: ManifestIcon[];
}

export interface WebAppManifest {
  name: string;
  short_name: string;
  description: string;
  id: string;
  start_url: string;
  scope: string;
  display: "standalone";
  orientation: "any";
  lang: string;
  dir: "ltr";
  background_color: string;
  theme_color: string;
  categories: string[];
  icons: ManifestIcon[];
  shortcuts: ManifestShortcut[];
}

const MANIFEST_TEXT: Record<
  PwaLocale,
  {
    description: string;
    shortcuts: { name: string; description: string; url: string }[];
  }
> = {
  pl: {
    description:
      "Autonomiczna platforma finansowo-księgowa dla JDG, spółek i organizacji pozarządowych.",
    shortcuts: [
      { name: "Briefing", description: "Codzienny briefing finansowy", url: "/briefing" },
      { name: "Dokumenty", description: "Dokumenty i ich weryfikacja", url: "/documents" },
      { name: "Faktury", description: "Faktury sprzedaży i zakupu", url: "/invoices" },
    ],
  },
  en: {
    description:
      "Autonomous financial and accounting platform for sole traders, companies and NGOs.",
    shortcuts: [
      { name: "Briefing", description: "Daily financial briefing", url: "/briefing" },
      { name: "Documents", description: "Documents and their verification", url: "/documents" },
      { name: "Invoices", description: "Sales and purchase invoices", url: "/invoices" },
    ],
  },
};

export function buildManifest(locale: PwaLocale): WebAppManifest {
  const text = MANIFEST_TEXT[locale];
  const shortcutIcon: ManifestIcon = {
    src: "/api/pwa/icon/192",
    sizes: "192x192",
    type: "image/png",
    purpose: "any",
  };
  return {
    name: "SALDO — Autonomous Financial Intelligence",
    short_name: "SALDO",
    description: text.description,
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    lang: locale === "pl" ? "pl-PL" : "en",
    dir: "ltr",
    background_color: "#0a0c10",
    theme_color: "#0a0c10",
    categories: ["finance", "business", "productivity"],
    icons: [
      ...PWA_ICON_SIZES.map(
        (size): ManifestIcon => ({
          src: `/api/pwa/icon/${size}`,
          sizes: `${size}x${size}`,
          type: "image/png",
          purpose: "any",
        }),
      ),
      ...([192, 512] as const).map(
        (size): ManifestIcon => ({
          src: `/api/pwa/icon/${size}?maskable=1`,
          sizes: `${size}x${size}`,
          type: "image/png",
          purpose: "maskable",
        }),
      ),
      { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
    shortcuts: text.shortcuts.map((shortcut) => ({
      name: shortcut.name,
      short_name: shortcut.name,
      description: shortcut.description,
      url: shortcut.url,
      icons: [shortcutIcon],
    })),
  };
}

// ---------------------------------------------------------------------------
// Klasyfikacja żądań dla service workera
// ---------------------------------------------------------------------------

export type RequestClass =
  | "api-network-only"
  | "shell-cache"
  | "static-cache"
  | "navigation-network-first"
  | "network-only";

const SHELL_PATHS: ReadonlySet<string> = new Set([
  "/offline",
  "/manifest.webmanifest",
  "/sw.js",
]);

/**
 * Klasyfikuje żądanie pod strategię cache service workera.
 *
 * Kolejność reguł jest celowa i bezpieczeństwa:
 * 1. cross-origin (pełny URL o innym origin niż `origin`) → network-only,
 * 2. /api/* → api-network-only ZAWSZE, także dla metod innych niż GET
 *    (dane finansowe nigdy nie trafiają do cache),
 * 3. metody inne niż GET → network-only,
 * 4. /_next/static/* → static-cache (haszowane assety builda),
 * 5. ikony, manifest, strona offline → shell-cache,
 * 6. ścieżki bez rozszerzenia (nawigacje) → navigation-network-first,
 * 7. reszta → network-only.
 *
 * Bez parametru `origin` pełny URL jest klasyfikowany po samej ścieżce —
 * wywołujący (service worker) powinien podać własny origin.
 */
export function classifyRequest(
  input: string | URL,
  method: string = "GET",
  origin?: string | URL,
): RequestClass {
  let pathname: string;
  let absolute: URL | null = null;
  if (input instanceof URL) {
    absolute = input;
    pathname = input.pathname;
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(input)) {
    absolute = new URL(input);
    pathname = absolute.pathname;
  } else {
    pathname = input.split(/[?#]/, 1)[0] || "/";
    if (!pathname.startsWith("/")) pathname = `/${pathname}`;
  }

  if (absolute && origin !== undefined) {
    let expectedOrigin: string | null = null;
    try {
      expectedOrigin = new URL(origin).origin;
    } catch {
      expectedOrigin = null;
    }
    if (expectedOrigin !== null && absolute.origin !== expectedOrigin) {
      return "network-only";
    }
  }

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return "api-network-only";
  }
  if (method.toUpperCase() !== "GET") {
    return "network-only";
  }
  if (pathname.startsWith("/_next/static/")) {
    return "static-cache";
  }
  if (SHELL_PATHS.has(pathname) || pathname.startsWith("/icons/")) {
    return "shell-cache";
  }
  const lastSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
  if (!lastSegment.includes(".")) {
    return "navigation-network-first";
  }
  return "network-only";
}

type HeadersLike =
  | { get(name: string): string | null }
  | Record<string, string>
  | Iterable<readonly [string, string]>;

function cacheControlValue(headers: HeadersLike): string | null {
  if (typeof (headers as { get?: unknown }).get === "function") {
    return (headers as { get(name: string): string | null }).get("cache-control");
  }
  if (typeof (headers as Iterable<unknown>)[Symbol.iterator] === "function") {
    for (const [name, value] of headers as Iterable<readonly [string, string]>) {
      if (name.toLowerCase() === "cache-control") return value;
    }
    return null;
  }
  for (const [name, value] of Object.entries(headers as Record<string, string>)) {
    if (name.toLowerCase() === "cache-control") return value;
  }
  return null;
}

/**
 * Czy odpowiedź wolno zapisać w cache: tylko status 200 i brak dyrektyw
 * Cache-Control `no-store` / `private`.
 */
export function isCacheableResponse(
  status: number,
  headers?: HeadersLike | null,
): boolean {
  if (status !== 200) return false;
  if (!headers) return true;
  const cacheControl = cacheControlValue(headers);
  if (!cacheControl) return true;
  const directives = cacheControl
    .toLowerCase()
    .split(",")
    .map((part) => part.trim().split("=", 1)[0]);
  return !directives.includes("no-store") && !directives.includes("private");
}

// ---------------------------------------------------------------------------
// Kolejka mutacji offline
// ---------------------------------------------------------------------------

export type OfflineMutationKind = "note" | "document-draft" | "task";

/**
 * Kinds that must NEVER enter the offline queue: financial writes are
 * forbidden offline by product rule (Premium Masterpiece) — they are
 * rejected with an explicit message, never silently queued or faked.
 */
export const OFFLINE_FORBIDDEN_KINDS: readonly string[] = [
  "payment",
  "transfer",
  "posting",
  "invoice",
  "invoice-issue",
  "ksef-submit",
  "payroll",
  "tax-filing",
];

/**
 * Why a kind cannot be queued offline, or null when it can. Financial
 * kinds get the explicit product message; anything else unknown gets
 * the list of allowed kinds.
 */
export function offlineKindRejection(kind: unknown): string | null {
  if (kind === "note" || kind === "document-draft" || kind === "task") {
    return null;
  }
  if (typeof kind === "string" && OFFLINE_FORBIDDEN_KINDS.includes(kind)) {
    return "Operacje finansowe nie działają offline i nigdy nie trafiają do kolejki — wykonasz je po powrocie połączenia, zawsze z potwierdzeniem serwera.";
  }
  return "Nieprawidłowy rodzaj mutacji offline: dozwolone „note”, „document-draft” albo „task”.";
}

export interface OfflineMutation {
  id: string;
  kind: OfflineMutationKind;
  text: string;
  createdAt: string;
}

/** Maksymalna liczba mutacji oczekujących w kolejce offline (IndexedDB strony). */
export const MAX_OFFLINE_QUEUE = 50;

const OFFLINE_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * Waliduje i normalizuje mutację offline (przyciety tekst, createdAt w UTC ISO).
 * Rzuca Error z komunikatem po polsku przy pierwszym naruszeniu.
 */
export function validateOfflineMutation(input: unknown): OfflineMutation {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Nieprawidłowa mutacja offline: oczekiwano obiektu.");
  }
  const candidate = input as Record<string, unknown>;

  const id = candidate.id;
  if (typeof id !== "string" || !OFFLINE_ID_PATTERN.test(id)) {
    throw new Error(
      "Nieprawidłowy identyfikator mutacji offline: 8–64 znaki [A-Za-z0-9-].",
    );
  }

  const kind = candidate.kind;
  const rejection = offlineKindRejection(kind);
  if (rejection !== null) {
    throw new Error(rejection);
  }

  const rawText = candidate.text;
  if (typeof rawText !== "string") {
    throw new Error("Nieprawidłowy tekst mutacji offline: oczekiwano tekstu.");
  }
  const text = rawText.trim();
  if (text.length < 1 || text.length > 2000) {
    throw new Error("Tekst mutacji offline musi mieć 1–2000 znaków po przycięciu.");
  }

  const createdAt = candidate.createdAt;
  const match = typeof createdAt === "string" ? ISO_TIMESTAMP_PATTERN.exec(createdAt) : null;
  if (!match) {
    throw new Error("Nieprawidłowa data mutacji offline: oczekiwano znacznika ISO 8601.");
  }
  const [, year, month, day] = match;
  const calendarCheck = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    calendarCheck.getUTCFullYear() !== Number(year) ||
    calendarCheck.getUTCMonth() !== Number(month) - 1 ||
    calendarCheck.getUTCDate() !== Number(day)
  ) {
    throw new Error("Nieprawidłowa data mutacji offline: taka data nie istnieje.");
  }
  const parsed = new Date(createdAt as string);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Nieprawidłowa data mutacji offline: oczekiwano znacznika ISO 8601.");
  }

  return { id, kind: kind as OfflineMutationKind, text, createdAt: parsed.toISOString() };
}

/** Usuwa duplikaty po id; pierwszy wpis wygrywa, kolejność zachowana. */
export function dedupeOfflineQueue(
  items: readonly OfflineMutation[],
): OfflineMutation[] {
  const seen = new Set<string>();
  const result: OfflineMutation[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

export type OfflineSyncOutcome = "created" | "duplicate" | "conflict";

/**
 * Wynik synchronizacji mutacji o danym id względem wpisu już zapisanego
 * na serwerze: brak wpisu → created, identyczna treść → duplicate
 * (bezpieczny retry), inna treść pod tym samym id → conflict.
 */
export function offlineSyncOutcome(
  existing: { kind: OfflineMutationKind; text: string } | null,
  incoming: { kind: OfflineMutationKind; text: string },
): OfflineSyncOutcome {
  if (existing === null) return "created";
  if (existing.kind === incoming.kind && existing.text.trim() === incoming.text.trim()) {
    return "duplicate";
  }
  return "conflict";
}

// ---------------------------------------------------------------------------
// Kontrast WCAG 2.x
// ---------------------------------------------------------------------------

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Parsuje kolor #rgb / #rrggbb (hash opcjonalny) do składowych 0–255. */
export function parseHex(hex: string): Rgb {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) {
    throw new Error(`Nieprawidłowy kolor hex: ${JSON.stringify(hex)}.`);
  }
  const digits = match[1];
  const expanded =
    digits.length === 3
      ? digits.split("").map((digit) => digit + digit).join("")
      : digits;
  return {
    r: Number.parseInt(expanded.slice(0, 2), 16),
    g: Number.parseInt(expanded.slice(2, 4), 16),
    b: Number.parseInt(expanded.slice(4, 6), 16),
  };
}

function toRgb(color: string | Rgb): Rgb {
  return typeof color === "string" ? parseHex(color) : color;
}

/** Luminancja względna WCAG (0 dla czerni, 1 dla bieli). */
export function relativeLuminance(color: string | Rgb): number {
  const { r, g, b } = toRgb(color);
  const linear = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** Współczynnik kontrastu WCAG (1–21), symetryczny. */
export function contrastRatio(foreground: string | Rgb, background: string | Rgb): number {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

export interface ContrastRequirement {
  /** Duży tekst: ≥18pt albo ≥14pt bold. */
  largeText?: boolean;
  level?: "AA" | "AAA";
}

/** AA: 4.5 (duży tekst 3); AAA: 7 (duży tekst 4.5). */
export function meetsContrast(
  foreground: string | Rgb,
  background: string | Rgb,
  requirement: ContrastRequirement = {},
): boolean {
  const level = requirement.level ?? "AA";
  const threshold = requirement.largeText
    ? level === "AAA"
      ? 4.5
      : 3
    : level === "AAA"
      ? 7
      : 4.5;
  return contrastRatio(foreground, background) >= threshold;
}

// ---------------------------------------------------------------------------
// Motywy i palety
// ---------------------------------------------------------------------------

export const THEMES = ["system", "light", "dark", "contrast"] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = "saldo_theme";

/** Normalizuje dowolną wartość (np. z cookie) do motywu; domyślnie "system". */
export function normalizeTheme(value: unknown): Theme {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if ((THEMES as readonly string[]).includes(normalized)) {
      return normalized as Theme;
    }
  }
  return "system";
}

export interface Palette {
  bg: string;
  panel: string;
  panelBorder: string;
  /** Obramowanie kontrolek — element nietekstowy, kontrast ≥3 (WCAG 1.4.11). */
  controlBorder: string;
  text: string;
  muted: string;
  accent: string;
  onAccent: string;
  accentDim?: string;
  danger: string;
  warning: string;
  success: string;
  /** Wskaźnik fokusu — kontrast ≥3 względem tła i panelu. */
  focus: string;
}

export type PaletteName = "dark" | "light" | "contrast";

/**
 * Palety premium: grafit / czerń / biel / srebro z turkusowym akcentem.
 * Każda para tekstowa (text/muted/accent/danger/warning/success na bg i panel
 * oraz onAccent na accent) spełnia WCAG AA ≥4.5, a controlBorder i focus
 * mają ≥3 na bg i panel — pilnuje tego tests/pwa.test.ts.
 */
export const PALETTES: Record<PaletteName, Palette> = {
  dark: {
    bg: "#0a0c10",
    panel: "#12151c",
    panelBorder: "#232833",
    controlBorder: "#6b7686",
    text: "#f2f4f8",
    muted: "#9aa3b2",
    accent: "#4fd8c8",
    onAccent: "#06231f",
    accentDim: "rgba(79, 216, 200, 0.12)",
    danger: "#ff9d94",
    warning: "#f2c94c",
    success: "#6fdc8c",
    focus: "#7de8db",
  },
  light: {
    bg: "#f6f7f9",
    panel: "#ffffff",
    panelBorder: "#d9dee6",
    controlBorder: "#6e7787",
    text: "#10131a",
    muted: "#4d5665",
    accent: "#0a6e61",
    onAccent: "#ffffff",
    accentDim: "rgba(10, 110, 97, 0.10)",
    danger: "#b42318",
    warning: "#7a4d00",
    success: "#136f2f",
    focus: "#0a6e61",
  },
  contrast: {
    bg: "#000000",
    panel: "#000000",
    panelBorder: "#ffffff",
    controlBorder: "#ffffff",
    text: "#ffffff",
    muted: "#e8e8e8",
    accent: "#00e5cc",
    onAccent: "#000000",
    accentDim: "rgba(0, 229, 204, 0.25)",
    danger: "#ff8080",
    warning: "#ffff66",
    success: "#66ff99",
    focus: "#ffff00",
  },
};
