"use client";

import Link from "next/link";
import { COOKIE_SETTINGS_EVENT } from "@/domain/cookies";
import { ph } from "./i18n-client";

/**
 * Global footer: help, privacy and cookie-settings entry points on every
 * screen. "Ustawienia ciasteczek" reopens the consent panel so the choice
 * can be changed at any time, as the cookie policy promises.
 */
export default function SiteFooter() {
  return (
    <footer className="site-footer">
      <nav aria-label={ph("Pomoc i prywatność")}>
        <Link href="/help">{ph("Pomoc i instrukcja obsługi")}</Link>
        <Link href="/settings/privacy">{ph("Prywatność i dane (RODO)")}</Link>
        <Link href="/legal/prywatnosc">{ph("Polityka prywatności")}</Link>
        <Link href="/legal/cookies">{ph("Polityka cookies")}</Link>
        <button
          type="button"
          className="footer-link-button"
          onClick={() => window.dispatchEvent(new Event(COOKIE_SETTINGS_EVENT))}
        >
          {ph("Ustawienia ciasteczek")}
        </button>
      </nav>
      <p className="status-empty">
        Kontakt: <a href="mailto:axui@axui.pl">axui@axui.pl</a> ·{" "}
        <a href="https://axui.pl/#formularz">{ph("Formularz zgłoszeń")}</a>
      </p>
      <p className="status-empty">
        {ph("SALDO — dokumenty prawne w aplikacji są szkicami do weryfikacji prawnika.")}
      </p>
      <p className="status-empty">
        {ph("Wyniki AI w SALDO mają charakter wyłącznie informacyjny i nie są poradą podatkową, prawną ani księgową. AI może popełniać błędy; dane finansowe trafiają do dostawców AI wyłącznie według zatwierdzonych polityk przetwarzania. Wyniki weryfikujesz przed działaniem — operacje wymagające akceptacji nigdy nie są wykonywane przez AI bez decyzji człowieka (ślad akceptacji: PCAFE).")}{" "}
        <Link href="/legal/regulamin">{ph("Klauzule AI w regulaminie")}</Link>
      </p>
    </footer>
  );
}
