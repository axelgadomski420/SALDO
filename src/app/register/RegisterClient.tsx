"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import LanguageSwitcher from "../LanguageSwitcher";
import { useT } from "../i18n-client";
import type { Locale } from "@/domain/i18n";

export default function RegisterClient({ initialLocale }: { initialLocale: Locale }) {
  const { t } = useT(initialLocale);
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
        setError(details || data.error || t("auth.registerFailed"));
        return;
      }
      window.location.href = "/onboarding";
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
        <span className="stage">{t("auth.newAccount")}</span>
        <LanguageSwitcher />
      </header>
      <h1>{t("auth.createAccount")}</h1>
      <p className="lede">{t("auth.registerLede")}</p>

      <form className="card" onSubmit={onSubmit}>
        {error && <div className="form-error" role="alert">{error}</div>}
        <label className="field">
          <span>{t("auth.fullName")}</span>
          <input
            autoComplete="name"
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </label>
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
          <span>{t("auth.passwordHint")}</span>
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
            {t("auth.acceptTermsBefore")} <Link href="/legal/regulamin">{t("auth.terms")}</Link> {t("auth.legalDraft")}
          </span>
        </label>
        <label className="field">
          <span>
            <input type="checkbox" required checked={acceptPrivacy}
              onChange={(e) => setAcceptPrivacy(e.target.checked)} />{" "}
            {t("auth.acceptPrivacyBefore")} <Link href="/legal/prywatnosc">{t("auth.privacyPolicy")}</Link> {t("auth.legalDraft")}
          </span>
        </label>
        <label className="field">
          <span>
            <input type="checkbox" checked={marketingConsent}
              onChange={(e) => setMarketingConsent(e.target.checked)} />{" "}
            {t("auth.marketingConsent")}
          </span>
        </label>
        <button className="button" type="submit" disabled={busy}>
          {busy ? t("auth.creatingAccount") : t("nav.register")}
        </button>
      </form>

      <p className="auth-alt">
        {t("auth.haveAccount")} <Link href="/login">{t("nav.login")}</Link>
      </p>
    </main>
  );
}
