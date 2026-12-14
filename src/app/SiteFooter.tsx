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
        {ph("SALDO — dokumenty prawne w aplikacji są szkicami do weryfikacji prawnika.")}
      </p>
    </footer>
  );
}
