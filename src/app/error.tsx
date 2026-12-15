"use client";

import { ph } from "@/app/i18n-client";

/**
 * Granica błędu segmentu aplikacji (PROGRAM PRODUKCYJNY, 2026-12-15):
 * styl LUMEN zamiast białej strony Next.js. Jak global-error: bez
 * stosu i bez treści błędu serwera — przeprosiny, zapewnienie o
 * danych i ponowienie. Ostatnią linią obrony pozostaje
 * global-error.tsx.
 */
export default function SegmentError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main id="main" tabIndex={-1} className="shell">
      <section className="hero">
        <p className="eyebrow">SALDO</p>
        <h1>{ph("Coś poszło nie tak")}</h1>
        <p className="lede">
          {ph("SALDO napotkało nieoczekiwany błąd. Twoje dane nie zostały zmienione przez tę operację. Spróbuj ponownie za chwilę.")}
        </p>
        <p>
          <button className="btn" type="button" onClick={() => reset()}>
            {ph("Spróbuj ponownie")}
          </button>{" "}
          <a className="btn" href="/home">{ph("Wróć na stronę główną")}</a>
        </p>
      </section>
    </main>
  );
}
