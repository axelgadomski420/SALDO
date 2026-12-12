"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

export default function RegisterPage() {
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [acceptPrivacy, setAcceptPrivacy] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName, email, password, acceptTerms, acceptPrivacy, marketingConsent }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        errors?: Record<string, string>;
      };
      if (!response.ok) {
        const details = data.errors ? Object.values(data.errors).join(" ") : "";
        setError(details || data.error || "Rejestracja nie powiodła się.");
        return;
      }
      window.location.href = "/onboarding";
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
        <span className="stage">Nowe konto</span>
      </header>
      <h1>Załóż konto SALDO</h1>
      <p className="lede">
        Jedno konto właściciela, potem dodasz swoją firmę lub organizację.
      </p>

      <form className="card" onSubmit={onSubmit}>
        {error && <div className="form-error" role="alert">{error}</div>}
        <label className="field">
          <span>Imię i nazwisko</span>
          <input
            autoComplete="name"
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </label>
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
          <span>Hasło (min. 12 znaków, litera i cyfra)</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <label className="field">
          <span>
            <input type="checkbox" required checked={acceptTerms}
              onChange={(e) => setAcceptTerms(e.target.checked)} />{" "}
            Akceptuję <Link href="/legal/regulamin">regulamin SALDO</Link> (szkic do weryfikacji prawnika)
          </span>
        </label>
        <label className="field">
          <span>
            <input type="checkbox" required checked={acceptPrivacy}
              onChange={(e) => setAcceptPrivacy(e.target.checked)} />{" "}
            Akceptuję <Link href="/legal/prywatnosc">politykę prywatności</Link> (szkic do weryfikacji prawnika)
          </span>
        </label>
        <label className="field">
          <span>
            <input type="checkbox" checked={marketingConsent}
              onChange={(e) => setMarketingConsent(e.target.checked)} />{" "}
            Zgadzam się na informacje marketingowe (opcjonalnie, odwoływalne)
          </span>
        </label>
        <button className="button" type="submit" disabled={busy}>
          {busy ? "Tworzenie konta…" : "Załóż konto"}
        </button>
      </form>

      <p className="auth-alt">
        Masz już konto? <Link href="/login">Zaloguj się</Link>
      </p>
    </main>
  );
}
