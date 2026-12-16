import { languageOf } from "@/domain/i18n";
import { translatePhrase } from "@/domain/phrase";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";
import AppNavClient, { type AppNavLink } from "./AppNavClient";
import ProfileBar, { activeProfileContext } from "./ProfileBar";

/**
 * Chrom aplikacji po zalogowaniu (PRZEBUDOWA POWIERZCHNI, 2026-12-16):
 * pasek kontekstu profilu (ProfileBar — wskaźnik podmiotu z rejestru
 * tożsamości, bez zmian) + nowa główna nawigacja (AppNavClient).
 * Renderuje się wyłącznie dla zalogowanego użytkownika z aktywnym
 * profilem; strony publiczne (landing, logowanie) zachowują własny
 * nagłówek, bo zwracamy null — jak wcześniej sam ProfileBar.
 */
export default async function AppNav() {
  const active = await activeProfileContext().catch(() => null);
  if (!active) return null;
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const language = languageOf(locale);
  const ph = (text: string) => translatePhrase(language, text);

  const primary: AppNavLink[] = [
    { href: "/home", label: ph("Rozmowa") },
    { href: "/command", label: ph("Centrum dowodzenia") },
    { href: "/invoices", label: ph("Faktury") },
    { href: "/taxes", label: ph("Podatki") },
    { href: "/banking", label: ph("Płatności") },
  ];
  const more: AppNavLink[] = [
    { href: "/command", label: ph("Centrum dowodzenia") },
    { href: "/cases", label: ph("Moje sprawy") },
    { href: "/invoices", label: ph("Faktury") },
    { href: "/documents", label: ph("Dokumenty") },
    { href: "/banking", label: ph("Bankowość") },
    { href: "/accounting", label: ph("Księgowość") },
    { href: "/taxes", label: ph("Podatki") },
    { href: "/future", label: ph("Future") },
    { href: "/collections", label: ph("Windykacja i przypomnienia") },
    { href: "/core-brain", label: ph("Mózg CORE") },
    { href: "/team", label: ph("Zespół SALDO") },
    { href: "/lifecycle", label: ph("Cykl życia firmy") },
    { href: "/notifications", label: ph("Centrum powiadomień") },
    { href: "/billing", label: ph("Rozliczenia") },
    { href: "/settings/members", label: ph("Członkowie i ustawienia") },
    { href: "/help", label: ph("Pomoc i instrukcja obsługi") },
  ];

  return (
    <>
      <ProfileBar />
      <AppNavClient
        primary={primary}
        more={more}
        labels={{
          nav: ph("Nawigacja główna"),
          search: ph("Szukaj"),
          more: ph("Więcej"),
          wordmarkHome: ph("SALDO — ekran rozmowy"),
          searchShortcut: ph("Ctrl K"),
        }}
      />
    </>
  );
}
