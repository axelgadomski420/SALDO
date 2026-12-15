"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import LanguageSwitcher from "../LanguageSwitcher";
import LumenLine from "../LumenLine";
import { useT } from "../i18n-client";
import type { Locale } from "@/domain/i18n";

export default function LoginClient({ initialLocale }: { initialLocale: Locale }) {
  const { t } = useT(initialLocale);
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
        setError(data.error ?? t("auth.loginFailed"));
        return;
      }
      window.location.href = data.legalAcceptanceRequired ? "/settings/privacy" : "/onboarding";
    } catch {
      setError(t("auth.connectionFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" tabIndex={-1} className="auth-shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>
          SALDO
        </Link>
        <span className="stage">{t("auth.login")}</span>
        <LanguageSwitcher />
      </header>
      <h1>{t("auth.welcomeBack")}</h1>
      <p className="lede">{t("auth.loginLede")}</p>
      <LumenLine variant="signature" />

      <form className="card" onSubmit={onSubmit}>
        {error && <div className="form-error" role="alert">{error}</div>}
        <label className="field">
          <span>{t("auth.email")}</span>
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="field">
          <span>{t("auth.password")}</span>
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
            <span>{t("auth.mfaCode")}</span>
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
          {busy ? t("auth.loggingIn") : t("nav.login")}
        </button>
      </form>

      <p className="auth-alt">
        {t("auth.forgotPassword")} <Link href="/reset-password">{t("auth.resetPassword")}</Link>
      </p>
      <p className="auth-alt">
        {t("auth.noAccount")} <Link href="/register">{t("auth.createAccount")}</Link>
      </p>
    </main>
  );
}
