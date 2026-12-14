"use client";

import { ph } from "@/app/i18n-client";

import Link from "next/link";
import { Suspense, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";

function ResetPasswordForm() {
  const token = useSearchParams().get("token") ?? "";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function requestReset(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/password-reset/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await response.json().catch(() => ({}))) as { message?: string };
      setNotice(data.message ?? ph("Jeśli konto istnieje, wysłaliśmy link do ustawienia nowego hasła."));
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO. Spróbuj ponownie."));
    } finally {
      setBusy(false);
    }
  }

  async function confirmReset(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/password-reset/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? ph("Reset hasła nie powiódł się."));
      setNotice(ph("Hasło zostało zmienione, a wszystkie sesje wylogowane. Zaloguj się nowym hasłem."));
    } catch (e) {
      setError(e instanceof Error ? e.message : ph("Reset hasła nie powiódł się."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={token ? confirmReset : requestReset}>
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <div className="form-ok" role="status">{notice}</div>}
      {token ? (
        <label className="field">
          <span>{ph("Nowe hasło (min. 12 znaków, litera i cyfra)")}</span>
          <input type="password" autoComplete="new-password" required
            value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
      ) : (
        <label className="field">
          <span>{ph("Adres email konta")}</span>
          <input type="email" autoComplete="email" required
            value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
      )}
      <button className="button" type="submit" disabled={busy}>
        {busy ? "Przetwarzanie…" : token ? ph("Ustaw nowe hasło") : ph("Wyślij link resetu hasła")}
      </button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <main id="main" tabIndex={-1} className="auth-shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>SALDO</Link>
        <span className="stage">{ph("Reset hasła")}</span>
      </header>
      <h1>{ph("Nie pamiętasz hasła?")}</h1>
      <p className="lede">
        {ph("Wyślemy link ważny 1 godzinę. Po zmianie hasła wszystkie aktywne sesje zostaną wylogowane.")}</p>
      <Suspense fallback={<p className="status-empty">{ph("Ładowanie…")}</p>}>
        <ResetPasswordForm />
      </Suspense>
      <p className="auth-alt">{ph("Pamiętasz hasło?")}{" "}<Link href="/login">{ph("Zaloguj się")}</Link></p>
    </main>
  );
}
