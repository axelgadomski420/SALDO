"use client";

import { ph } from "@/app/i18n-client";
import type { ViewPreferenceKey } from "@/domain/simplicity";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

/**
 * „Pokaż więcej” (PRZEGLĄD UPRASZCZAJĄCY, migracja 0060).
 *
 * Sekcje zaawansowane głównych powierzchni są domyślnie zwinięte:
 * na widoku zostaje to, co potrzebne dziś, a reszta jest jednym
 * kliknięciem dalej. Rozwinięcie jest zapamiętywane per użytkownik
 * i organizacja na serwerze (/api/preferences, tabela
 * user_view_preferences), z kopią w localStorage dla natychmiastowego
 * odtworzenia po przeładowaniu. Żadna funkcja nie znika — zmienia
 * się tylko domyślna ekspozycja.
 *
 * Treść zwiniętej sekcji NIE jest renderowana (mniej DOM, mniej
 * zamieszania dla czytników ekranu); przycisk ma aria-expanded
 * i aria-controls.
 */

const LS_PREFIX = "saldo.view.";

function readLocal(key: string): boolean | null {
  try {
    const raw = window.localStorage.getItem(LS_PREFIX + key);
    return raw === null ? null : raw === "1";
  } catch {
    return null;
  }
}

function writeLocal(key: string, expanded: boolean): void {
  try {
    window.localStorage.setItem(LS_PREFIX + key, expanded ? "1" : "0");
  } catch {
    /* localStorage niedostępne — preferencja żyje tylko na serwerze */
  }
}

const serverCache = new Map<string, Promise<Record<string, boolean>>>();

function fetchServerPreferences(
  organizationId: string,
): Promise<Record<string, boolean>> {
  let pending = serverCache.get(organizationId);
  if (!pending) {
    pending = fetch(
      `/api/preferences?organizationId=${encodeURIComponent(organizationId)}`,
    )
      .then(async (response) => {
        if (!response.ok) return {};
        const data = (await response.json().catch(() => ({}))) as {
          preferences?: Record<string, boolean>;
        };
        return data.preferences ?? {};
      })
      .catch(() => ({}));
    serverCache.set(organizationId, pending);
  }
  return pending;
}

export interface ShowMoreProps {
  /** Klucz z katalogu src/domain/simplicity.ts. */
  prefKey: ViewPreferenceKey;
  /** Organizacja — preferencje są per organizacja; bez niej tylko localStorage. */
  organizationId?: string;
  /** Etykieta przycisku zwiniętego stanu (domyślnie „Pokaż więcej”). */
  label?: string;
  /** Nagłówek sekcji renderowany NAD przyciskiem (zostaje widoczny). */
  heading?: ReactNode;
  children: ReactNode;
}

export default function ShowMore({
  prefKey,
  organizationId,
  label,
  heading,
  children,
}: ShowMoreProps) {
  const [expanded, setExpanded] = useState(false);
  const regionId = useRef(
    `show-more-${prefKey.replace(/[^a-z0-9-]/gi, "-")}`,
  ).current;

  useEffect(() => {
    let cancelled = false;
    const local = readLocal(prefKey);
    if (local !== null) setExpanded(local);
    if (organizationId) {
      void fetchServerPreferences(organizationId).then((prefs) => {
        if (cancelled) return;
        const server = prefs[prefKey];
        if (typeof server === "boolean") {
          setExpanded(server);
          writeLocal(prefKey, server);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [prefKey, organizationId]);

  const toggle = useCallback(() => {
    setExpanded((current) => {
      const next = !current;
      writeLocal(prefKey, next);
      if (organizationId) {
        void fetch("/api/preferences", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ organizationId, viewKey: prefKey, expanded: next }),
        }).catch(() => {
          /* zapis preferencji jest wygodą, nie warunkiem działania */
        });
      }
      return next;
    });
  }, [prefKey, organizationId]);

  return (
    <>
      {heading}
      <p style={{ marginTop: 10 }}>
        <button
          type="button"
          className="button-secondary"
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={toggle}
        >
          {expanded ? ph("Pokaż mniej") : (label ?? ph("Pokaż więcej"))}
        </button>
      </p>
      {expanded ? <div id={regionId}>{children}</div> : null}
    </>
  );
}
