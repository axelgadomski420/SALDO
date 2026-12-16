"use client";

import { moduleAccentForHref } from "@/domain/identity";
import { usePathname } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

export interface AppNavLink {
  href: string;
  label: string;
}

interface AppNavClientProps {
  primary: readonly AppNavLink[];
  more: readonly AppNavLink[];
  labels: {
    nav: string;
    search: string;
    more: string;
    wordmarkHome: string;
    searchShortcut: string;
  };
}

function isActive(pathname: string, href: string): boolean {
  if (href === "/home") return pathname === "/home" || pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Główna nawigacja aplikacji (PRZEBUDOWA POWIERZCHNI, 2026-12-16).
 *
 * Jeden pasek dla całej aplikacji po zalogowaniu: znak SALDO,
 * pięć głównych kierunków (rozmowa jest domem), szukajka (ta sama
 * paleta poleceń co Ctrl+K) i menu „Więcej" z pełną listą modułów.
 * Bez ekranu ustawień — konfiguracja dzieje się w rozmowie z CORE
 * (decyzja właściciela 2026-12-16 09:51), więc nawigacja nie dokłada
 * żadnego widoku ustawień; „Członkowie i ustawienia" w menu Więcej
 * to istniejący deep link administracyjny, nie nowy ekran.
 */
export default function AppNavClient({ primary, more, labels }: AppNavClientProps) {
  const pathname = usePathname() ?? "";
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (event: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  const openSearch = () => {
    const trigger = document.querySelector<HTMLButtonElement>(".palette-trigger");
    if (trigger) {
      trigger.click();
      return;
    }
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
    );
  };

  return (
    <div className="appnav">
      <a className="appnav-wordmark" href="/home" aria-label={labels.wordmarkHome}>
        SALDO
      </a>
      <nav className="appnav-links" aria-label={labels.nav}>
        {primary.map((link) => (
          <a
            key={link.href}
            href={link.href}
            className={
              isActive(pathname, link.href) ? "appnav-link appnav-link-active" : "appnav-link"
            }
            aria-current={isActive(pathname, link.href) ? "page" : undefined}
          >
            {link.label}
          </a>
        ))}
      </nav>
      <div className="appnav-actions">
        <button type="button" className="appnav-search" onClick={openSearch}>
          <svg
            width="15"
            height="15"
            viewBox="0 0 16 16"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <span>{labels.search}</span>
          <kbd>{labels.searchShortcut}</kbd>
        </button>
        <div className="appnav-more" ref={moreRef}>
          <button
            type="button"
            className="appnav-more-btn"
            aria-expanded={moreOpen}
            aria-haspopup="true"
            onClick={() => setMoreOpen((value) => !value)}
          >
            {labels.more}
            <span aria-hidden="true">{moreOpen ? "▴" : "▾"}</span>
          </button>
          {moreOpen ? (
            <ul className="appnav-menu">
              {more.map((link) => {
                const accent = moduleAccentForHref(link.href);
                return (
                  <li key={link.href}>
                    <a href={link.href}>
                      {accent ? (
                        <span
                          className="module-dot"
                          aria-hidden="true"
                          style={
                            {
                              "--mod": accent.accentLight,
                              "--mod-dark": accent.accentDark,
                            } as CSSProperties
                          }
                        />
                      ) : null}
                      {link.label}
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </div>
    </div>
  );
}
