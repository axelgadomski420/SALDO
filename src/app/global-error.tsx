"use client";

/**
 * Last-resort error page. Deliberately free of internals: no stack, no
 * error message from the server — only a Polish apology and a retry.
 */
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="pl">
      <body>
        <main style={{ padding: "2rem", fontFamily: "system-ui, sans-serif" }}>
          <h1>Coś poszło nie tak</h1>
          <p>
            SALDO napotkało nieoczekiwany błąd. Twoje dane nie zostały
            zmienione przez tę operację. Spróbuj ponownie za chwilę.
          </p>
          <button type="button" onClick={() => reset()}>
            Spróbuj ponownie
          </button>
        </main>
      </body>
    </html>
  );
}
