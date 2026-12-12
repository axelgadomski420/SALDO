"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [mfaRequired, setMfaRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, totpCode: totpCode || undefined }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        mfaRequired?: boolean;
        legalAcceptanceRequired?: boolean;
      };
      if (!response.ok) {
        if (data.mfaRequired) setMfaRequired(true);
        setError(data.error ?? "Logowanie nie powiodło się.");
        return;
      }
      window.location.href = data.legalAcceptanceRequired ? "/settings/privacy" : "/onboarding";
    } catch {
      setError("Brak połączenia z serwerem SALDO. Spróbuj ponownie.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>
          SALDO
        </Link>
        <span className="stage">Logowanie</span>
      </header>
      <h1>Witaj ponownie</h1>
      <p className="lede">Zaloguj się, aby zobaczyć finanse swojej firmy.</p>

      <form className="card" onSubmit={onSubmit}>
        {error && <div className="form-error" role="alert">{error}</div>}
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Hasło</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {mfaRequired && (
          <label className="field">
            <span>Kod z aplikacji uwierzytelniającej albo kod odzyskiwania</span>
            <input
              autoComplete="one-time-code"
              maxLength={20}
              required
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
            />
          </label>
        )}
        <button className="button" type="submit" disabled={busy}>
          {busy ? "Logowanie…" : "Zaloguj się"}
        </button>
      </form>

      <p className="auth-alt">
        Nie pamiętasz hasła? <Link href="/reset-password">Zresetuj hasło</Link>
      </p>
      <p className="auth-alt">
        Nie masz konta? <Link href="/register">Załóż konto SALDO</Link>
      </p>
    </main>
  );
}
