"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";

function VerifyEmailForm() {
  const token = useSearchParams().get("token") ?? "";
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/email-verification/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Weryfikacja nie powiodła się.");
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Weryfikacja nie powiodła się.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      {error && <div className="form-error" role="alert">{error}</div>}
      {done ? (
        <>
          <div className="form-ok" role="status">Adres email został zweryfikowany.</div>
          <Link className="button" href="/settings/security" style={{ textAlign: "center", textDecoration: "none" }}>
            Przejdź do ustawień bezpieczeństwa
          </Link>
        </>
      ) : (
        <>
          <p style={{ margin: 0, color: "var(--muted)", lineHeight: 1.55 }}>
            Potwierdź, że ten adres email należy do Ciebie. Link działa tylko raz.
          </p>
          <button className="button" disabled={busy || !token} onClick={() => void confirm()}>
            {busy ? "Weryfikowanie…" : "Zweryfikuj adres email"}
          </button>
          {!token && <p className="form-error">Brak tokenu w linku. Wyślij link ponownie z ustawień bezpieczeństwa.</p>}
        </>
      )}
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <main className="auth-shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>SALDO</Link>
        <span className="stage">Weryfikacja email</span>
      </header>
      <h1>Potwierdź adres email</h1>
      <Suspense fallback={<p className="status-empty">Ładowanie…</p>}>
        <VerifyEmailForm />
      </Suspense>
    </main>
  );
}
