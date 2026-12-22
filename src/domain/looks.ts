// Rejestr wyglądów (motywów powierzchni) rodziny AXUI w SALDO.
//
// Decyzja właściciela z 2026-12-22 01:11 (standard AETHER §13.1):
// Wygląd 3 „Meta Muse Apple" jest motywem GŁÓWNYM i DOMYŚLNYM rodziny.
// Wygląd 1 „spokój i praca" i Wygląd 2 „energia i gry" pozostają
// dostępnymi alternatywami bez zmian w regułach.
//
// Mechanizm (standard §13.8): SALDO miało dotąd wyłącznie mechanizm
// wariantu jasny/ciemny/systemowy/kontrast (cookie `saldo_theme`,
// src/domain/pwa.ts). Ten moduł dokłada do niego — bez burzenia —
// wybór WYGLĄDU jako osobne cookie `saldo_look`, konsumowane przez
// src/app/layout.tsx (atrybut `data-look` na <html>) i ustawiane tą
// samą drogą, co wariant (strona aplikacji i dostępności; docelowo
// rozmowa z CORE według protokołu §3.3 standardu — w SALDO czat CORE
// nie zapisuje jeszcze preferencji wyglądu, więc nie udajemy, że to
// robi: jedyna działająca droga zapisu to ten sam przełącznik, który
// obsługuje wariant motywu).
//
// Reguły domyślności (§13.8 pkt 3):
//  - brak cookie / wartość nieznana / profil bez wyboru → DEFAULT_LOOK,
//    czyli Wygląd 3;
//  - zapisany wybór Wyglądu 1 albo 2 zostaje zachowany — wdrożenie
//    Wyglądu 3 nie przestawia nikogo siłą.
//
// Uczciwie o zakresie SALDO: Wygląd 1 to dotychczasowa powierzchnia
// (globals.css + aether.css + surface.css). Wygląd 2 nie miał w SALDO
// własnej warstwy gamingowej/HUD — wybór „look2" jest zachowywany jako
// wartość profilu i wyłącza warstwę Wyglądu 3 (powierzchnia bazowa),
// ale NIE jest osobną skórką gamingową; taka warstwa to osobny
// przyrost. Rejestr nie udaje, że istnieje.

/** Wszystkie wyglądy rodziny, w kolejności hierarchii §13.1. */
export const LOOKS = ["look3", "look1", "look2"] as const;
export type Look = (typeof LOOKS)[number];

/** Wygląd domyślny dla profili bez zapisanego wyboru (§13.8 pkt 3). */
export const DEFAULT_LOOK: Look = "look3";

/** Cookie wyboru wyglądu — odpowiednik THEME_COOKIE dla wariantu. */
export const LOOK_COOKIE = "saldo_look";

/** Etykiety i podpowiedzi PL jako literały — słownik i18n (ph()) w SALDO
 * jest typowany kluczem-literałem, więc rejestr niesie dokładne frazy. */
export type LookLabelPl =
  | "Wygląd 3 — Meta Muse Apple"
  | "Wygląd 1 — spokój i praca"
  | "Wygląd 2 — energia i gry";
export type LookHintPl =
  | "Ludzie i rozmowa: dymki, awatary, karty-wyspy ze szkła i pływający dock. Motyw główny rodziny."
  | "Dotychczasowa powierzchnia biurowa: płaskie karty, linie włosowe, spokój."
  | "Wybór zachowany z profilu rodziny; SALDO nie ma jeszcze własnej warstwy gamingowej — pokazuje powierzchnię bazową.";

export interface LookDefinition {
  id: Look;
  /** Nazwa ludzka PL — tak mówi o nim użytkownik i CORE. */
  labelPl: LookLabelPl;
  labelEn: string;
  /** Jedno zdanie: czym ten wygląd jest. Bez żargonu technicznego. */
  hintPl: LookHintPl;
  hintEn: string;
  /** Czy jest motywem domyślnym rodziny (§13.1). */
  isDefault: boolean;
  /**
   * Czy SALDO ma dla tego wyglądu własną warstwę powierzchni.
   * look2: false — patrz uwaga na górze modułu.
   */
  hasOwnSurface: boolean;
}

export const LOOK_DEFINITIONS: Readonly<Record<Look, LookDefinition>> = {
  look3: {
    id: "look3",
    labelPl: "Wygląd 3 — Meta Muse Apple",
    labelEn: "Look 3 — Meta Muse Apple",
    hintPl: "Ludzie i rozmowa: dymki, awatary, karty-wyspy ze szkła i pływający dock. Motyw główny rodziny.",
    hintEn: "People and conversation: bubbles, avatars, glass island cards and a floating dock. The family's main theme.",
    isDefault: true,
    hasOwnSurface: true,
  },
  look1: {
    id: "look1",
    labelPl: "Wygląd 1 — spokój i praca",
    labelEn: "Look 1 — calm and work",
    hintPl: "Dotychczasowa powierzchnia biurowa: płaskie karty, linie włosowe, spokój.",
    hintEn: "The existing office surface: flat cards, hairlines, calm.",
    isDefault: false,
    hasOwnSurface: true,
  },
  look2: {
    id: "look2",
    labelPl: "Wygląd 2 — energia i gry",
    labelEn: "Look 2 — energy and games",
    hintPl: "Wybór zachowany z profilu rodziny; SALDO nie ma jeszcze własnej warstwy gamingowej — pokazuje powierzchnię bazową.",
    hintEn: "Choice kept from the family profile; SALDO has no gaming layer of its own yet — it shows the base surface.",
    isDefault: false,
    hasOwnSurface: false,
  },
};

export function lookDefinition(look: Look): LookDefinition {
  return LOOK_DEFINITIONS[look];
}

/**
 * Normalizuje dowolną wartość (cookie, profil CORE, parametr) do
 * znanego wyglądu. Wartość nieznana albo brak → DEFAULT_LOOK
 * (Wygląd 3), zgodnie z §13.8 pkt 3. Zapisany look1/look2 przechodzi
 * bez zmian — wybór użytkownika zostaje.
 */
export function normalizeLook(value: unknown): Look {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if ((LOOKS as readonly string[]).includes(normalized)) {
      return normalized as Look;
    }
  }
  return DEFAULT_LOOK;
}

// ---------------------------------------------------------------------------
// Tokeny podmiotu SALDO dla Wyglądu 3 (standard §5.4 — jedyne źródło
// prawdy o kolorach; wartości przepisane 1:1, nie „podobne").
// ---------------------------------------------------------------------------

export const SALDO_ENTITY = {
  /** Szmaragd SALDO — kolor główny, znak orientacji (§13.6). */
  main: "#0a6e4f",
  /** Akcent SALDO — tekst/akcja na ciemnych tłach, wypełnienie z ciemnym tekstem. */
  accent: "#3fe0a8",
  /** Jasny odcień podmiotowy (tło bazowe aury jasnej). */
  bgLight: "#e6f4ef",
  /** Ciemny odcień podmiotowy (nie czysta czerń — §13.5). */
  bgDark: "#0b1f18",
  onMain: "#ffffff",
  onAccent: "#1a1a1a",
} as const;

/**
 * Efektywne pary tekst/tło Wyglądu 3 po złożeniu szkła z aurą
 * (§13.5: kontrast liczy się dla tła EFEKTYWNEGO, nie deklarowanego).
 * Szkło jest półprzezroczystą warstwą o podanym kolorze i kryciu nad
 * bazą wariantu; test tests/looks.test.ts składa te pary funkcją
 * compositeOver() i wymaga ≥ 4.5:1 dla każdej.
 */
export const LOOK3_SURFACES = {
  light: {
    /** Baza wariantu jasnego (jasna aura na bazie rodziny). */
    base: "#f4f6f5",
    /** Warstwa szkła jasnego: biel o kryciu 0.90 nad bazą. */
    glass: "#ffffff",
    glassAlpha: 0.9,
    text: "#10131a",
    muted: "#4d5665",
  },
  dark: {
    /**
     * Baza wariantu ciemnego: grafit w tonacji szmaragdu/indygo.
     * Celowo NIE #000000 — czysta czerń jest zakazana jako tło pracy
     * Wyglądu 3 (§13.5) i zabija głębię szkła.
     */
    base: "#101613",
    /** Warstwa szkła ciemnego o kryciu 0.88 nad bazą. */
    glass: "#161c18",
    glassAlpha: 0.88,
    text: "#f2f4f8",
    muted: "#9aa3b2",
  },
} as const;

/** Siatka 8 pt (§13.3, Apple): promienie i odstępy Wyglądu 3. */
export const LOOK3_GRID = {
  /** Karta-wyspa. */
  radiusIsland: 24,
  /** Pływający dock. */
  radiusDock: 32,
  /** Dymek rozmowy. */
  radiusBubble: 24,
  /** Ogon dymka (strona mówiącego). */
  radiusBubbleTail: 8,
  /** Hairline — jedyny wyjątek od siatki 8 pt (§13.3). */
  hairline: 1,
} as const;

/**
 * Składa półprzezroczysty kolor (hex + alfa) nad nieprzezroczystą bazą
 * i zwraca wynikowy kolor hex — „efektywne tło", dla którego liczy się
 * kontrast tekstu na szkle (§13.5). Czysta funkcja, bez zależności.
 */
export function compositeOver(
  foreground: string,
  alpha: number,
  background: string,
): string {
  const fg = hexToRgb(foreground);
  const bg = hexToRgb(background);
  const mix = (a: number, b: number) =>
    Math.round(a * alpha + b * (1 - alpha));
  const toHex = (n: number) => n.toString(16).padStart(2, "0");
  return `#${toHex(mix(fg[0], bg[0]))}${toHex(mix(fg[1], bg[1]))}${toHex(mix(fg[2], bg[2]))}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}
