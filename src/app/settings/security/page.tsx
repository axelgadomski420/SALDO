"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import LanguageSwitcher from "../../LanguageSwitcher";
import { useT } from "../../i18n-client";
import OrganizationSettings from "../OrganizationSettings";

interface Policy {
  organizationId: string;
  organizationName: string;
  role: string;
  mfaPolicy: string;
  mfaDeadline: string | null;
  requireVerifiedEmail: boolean;
}
interface Security {
  email: string;
  displayName: string;
  emailVerified: boolean;
  emailDeliveryConfigured: boolean;
  mfaEnabled: boolean;
  mfaEnrollmentPending: boolean;
  recoveryCodesRemaining: number;
  sessionIdleTimeoutMinutes: number | null;
  policies: Policy[];
}
interface SessionInfo {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  expiresAt: string;
  userAgent: string | null;
  ipAddress: string | null;
}
interface Enrollment {
  manualCode: string;
  otpauthUri: string;
  qrDataUrl: string;
  expiresAt: string;
}

async function api(path: string, init?: RequestInit) {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof data.error === "string" ? data.error : ph("Operacja nie powiodła się."));
  }
  return data;
}

export default function SecuritySettingsPage() {
  const { t } = useT();
  const [security, setSecurity] = useState<Security | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [idleMinutes, setIdleMinutes] = useState("");

  const load = useCallback(async () => {
    const [securityData, sessionData] = await Promise.all([
      api("/api/auth/security"),
      api("/api/auth/sessions"),
    ]);
    const loaded = securityData.security as Security;
    setSecurity(loaded);
    setSessions(sessionData.sessions as SessionInfo[]);
    setIdleMinutes(
      loaded.sessionIdleTimeoutMinutes ? String(loaded.sessionIdleTimeoutMinutes) : "",
    );
  }, []);

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  function startEnrollment(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const data = await api("/api/auth/mfa/enroll/start", {
        method: "POST",
        body: JSON.stringify({ password, code: code || undefined }),
      });
      setEnrollment(data.enrollment as Enrollment);
      setCode("");
      return ph("Zeskanuj kod QR aplikacją uwierzytelniającą i potwierdź kodem. Konfiguracja jest ważna 15 minut.");
    });
  }

  function confirmEnrollment(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const data = await api("/api/auth/mfa/enroll/confirm", {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      const result = data.result as { recoveryCodes: string[] };
      setRecoveryCodes(result.recoveryCodes);
      setEnrollment(null);
      setPassword("");
      setCode("");
      return ph("MFA włączone. Zapisz kody odzyskiwania — pokażemy je tylko raz. Pozostałe sesje zostały wylogowane.");
    });
  }

  function disableMfa(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await api("/api/auth/mfa/disable", {
        method: "POST",
        body: JSON.stringify({ password, code }),
      });
      setPassword("");
      setCode("");
      setRecoveryCodes([]);
      return ph("MFA wyłączone. Pozostałe sesje zostały wylogowane.");
    });
  }

  function regenerateCodes(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const data = await api("/api/auth/mfa/recovery-codes/regenerate", {
        method: "POST",
        body: JSON.stringify({ password, code }),
      });
      const result = data.result as { recoveryCodes: string[] };
      setRecoveryCodes(result.recoveryCodes);
      setPassword("");
      setCode("");
      return ph("Wygenerowano nowe kody odzyskiwania. Poprzednie przestały działać.");
    });
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>SALDO</Link>
        <nav className="nav-links" aria-label={t("settings.title")}>
          <Link href="/settings/members">{t("nav.members")}</Link>
          <Link href="/settings/privacy">{t("nav.privacy")}</Link>
          <Link href="/settings/integrations">{ph("Integracje: podpis i SMS")}</Link>
          <Link href="/">{t("nav.dashboard")}</Link>
          <LanguageSwitcher />
        </nav>
      </header>
      <h1>{t("nav.security")}</h1>
      <HelpLink taskId="security-mfa" />
      <p className="lede">{ph("MFA, weryfikacja adresu email, hasło i aktywne sesje.")}</p>
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <div className="form-ok" role="status">{notice}</div>}
      {!security && !error && <p className="status-empty">{t("common.loading")}</p>}
      <OrganizationSettings />
      {security && (
        <div className="settings-grid">
          <section className="settings-card" aria-labelledby="email-heading">
            <h2 id="email-heading">{ph("Adres email")}</h2>
            <p>
              {security.email} — {security.emailVerified
                ? ph("adres zweryfikowany.")
                : ph("adres niezweryfikowany.")}
            </p>
            {!security.emailVerified && (
              <>
                {!security.emailDeliveryConfigured && (
                  <p>{ph("Wysyłka email nie jest skonfigurowana na serwerze (brak SMTP), więc linku nie da się teraz wysłać.")}</p>
                )}
                <div>
                  <button className="button-secondary" disabled={busy} onClick={() => void run(async () => {
                    await api("/api/auth/email-verification/resend", { method: "POST", body: "{}" });
                    return ph("Wysłaliśmy link weryfikacyjny. Jest ważny 24 godziny.");
                  })}>
                    {ph("Wyślij link weryfikacyjny ponownie")}</button>
                </div>
              </>
            )}
            {security.policies.filter((p) => p.requireVerifiedEmail).map((policy) => (
              <p key={policy.organizationId}>
                {ph("Organizacja")}{" "}{policy.organizationName} {" "}{ph("wymaga zweryfikowanego adresu dla ról uprzywilejowanych.")}</p>
            ))}
          </section>

          <section className="settings-card" aria-labelledby="mfa-heading">
            <h2 id="mfa-heading">{ph("Uwierzytelnianie dwuskładnikowe (MFA)")}</h2>
            <p>
              {security.mfaEnabled
                ? ph("MFA jest włączone. Pozostało kodów odzyskiwania: {0}.", security.recoveryCodesRemaining)
                : ph("MFA jest wyłączone. Włącz je, aby logowanie wymagało kodu z aplikacji uwierzytelniającej.")}
            </p>
            {security.policies.filter((p) => p.mfaPolicy === "grace" || p.mfaPolicy === "blocked").map((policy) => (
              <p key={policy.organizationId}>
                {ph("Organizacja")}{" "}{policy.organizationName} {" "}{ph("wymaga MFA dla Twojej roli")}{policy.mfaDeadline ? ph("(termin: {0})", new Date(policy.mfaDeadline).toLocaleDateString(currentPhraseLocale())) : ""}.
              </p>
            ))}
            {enrollment && (
              <>
                {/* QR generated locally on the server; the secret never
                    leaves SALDO for an external QR service. */}
                <img className="qr-image" src={enrollment.qrDataUrl} alt={ph("Kod QR do konfiguracji MFA")} />
                <p>{ph("Nie możesz zeskanować? Wpisz kod ręcznie:")}</p>
                <div className="mono">{enrollment.manualCode}</div>
              </>
            )}
            {recoveryCodes.length > 0 && (
              <>
                <p><strong>{ph("Kody odzyskiwania — zapisz je teraz, każdy działa tylko raz:")}</strong></p>
                <ul className="code-list">
                  {recoveryCodes.map((recoveryCode) => <li key={recoveryCode}>{recoveryCode}</li>)}
                </ul>
              </>
            )}
            <form onSubmit={enrollment ? confirmEnrollment : startEnrollment} className="settings-grid" style={{ marginTop: 0 }}>
              {!enrollment && (
                <label className="field">
                  <span>{ph("Hasło konta")}</span>
                  <input type="password" autoComplete="current-password" required
                    value={password} onChange={(e) => setPassword(e.target.value)} />
                </label>
              )}
              {(enrollment || security.mfaEnabled) && (
                <label className="field">
                  <span>{enrollment ? ph("Kod z aplikacji uwierzytelniającej") : ph("Bieżący kod MFA albo kod odzyskiwania")}</span>
                  <input autoComplete="one-time-code" required
                    value={code} onChange={(e) => setCode(e.target.value)} />
                </label>
              )}
              <div className="settings-row">
                <button className="button" type="submit" disabled={busy}>
                  {enrollment ? ph("Potwierdź i włącz MFA") : security.mfaEnabled ? ph("Skonfiguruj MFA ponownie") : ph("Rozpocznij konfigurację MFA")}
                </button>
                {security.mfaEnabled && !enrollment && (
                  <>
                    <button className="button-secondary" type="button" disabled={busy}
                      onClick={(event) => regenerateCodes(event as unknown as FormEvent)}>
                      {ph("Nowe kody odzyskiwania")}</button>
                    <button className="button-danger" type="button" disabled={busy}
                      onClick={(event) => disableMfa(event as unknown as FormEvent)}>
                      {ph("Wyłącz MFA")}</button>
                  </>
                )}
              </div>
            </form>
          </section>

          <section className="settings-card" aria-labelledby="password-heading">
            <h2 id="password-heading">{ph("Hasło")}</h2>
            <p>{ph("Zmiana hasła wyloguje wszystkie pozostałe sesje.")}</p>
            <form className="settings-grid" style={{ marginTop: 0 }} onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await api("/api/auth/password/change", {
                  method: "POST",
                  body: JSON.stringify({ currentPassword, newPassword }),
                });
                setCurrentPassword("");
                setNewPassword("");
                return ph("Hasło zmienione. Pozostałe sesje zostały wylogowane.");
              });
            }}>
              <label className="field">
                <span>{ph("Bieżące hasło")}</span>
                <input type="password" autoComplete="current-password" required
                  value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
              </label>
              <label className="field">
                <span>{ph("Nowe hasło (min. 12 znaków, litera i cyfra)")}</span>
                <input type="password" autoComplete="new-password" required
                  value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
              </label>
              <div><button className="button" type="submit" disabled={busy}>{ph("Zmień hasło")}</button></div>
            </form>
          </section>

          <section className="settings-card" aria-labelledby="sessions-heading">
            <h2 id="sessions-heading">{ph("Aktywne sesje")}</h2>
            <p>{ph("Sesja wygasa po 30 dniach. Możesz dodatkowo ustawić limit bezczynności.")}</p>
            <form className="settings-row" onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await api("/api/auth/security", {
                  method: "PUT",
                  body: JSON.stringify({
                    sessionIdleTimeoutMinutes: idleMinutes === "" ? null : Number(idleMinutes),
                  }),
                });
                return idleMinutes === ""
                  ? ph("Limit bezczynności sesji wyłączony.")
                  : ph("Limit bezczynności sesji: {0} minut.", idleMinutes);
              });
            }}>
              <label className="field">
                <span>{ph("Limit bezczynności (minuty, puste = wyłączony)")}</span>
                <input type="number" min={15} max={10080} value={idleMinutes}
                  onChange={(e) => setIdleMinutes(e.target.value)} />
              </label>
              <button className="button-secondary" type="submit" disabled={busy}>{ph("Zapisz limit")}</button>
              <button className="button-secondary" type="button" disabled={busy} onClick={() => void run(async () => {
                const data = await api("/api/auth/sessions/revoke-others", { method: "POST", body: "{}" });
                return ph("Wylogowano pozostałe sesje: {0}.", String(data.revoked));
              })}>
                {ph("Wyloguj pozostałe sesje")}</button>
            </form>
            <ul className="member-list">
              {sessions.map((session) => (
                <li key={session.id}>
                  <div>
                    <strong>{session.current ? ph("Ta sesja") : ph("Sesja")}</strong>
                    <span>
                      {session.userAgent ?? ph("Nieznane urządzenie")}
                      {session.ipAddress ? ` · IP ${session.ipAddress}` : ""}
                      {ph("· ostatnia aktywność")}
                      {session.lastSeenAt
                        ? new Date(session.lastSeenAt).toLocaleString(currentPhraseLocale())
                        : new Date(session.createdAt).toLocaleString(currentPhraseLocale())}
                    </span>
                  </div>
                  {!session.current && (
                    <button className="button-danger" disabled={busy} onClick={() => void run(async () => {
                      await api(`/api/auth/sessions/${session.id}`, { method: "DELETE" });
                      return ph("Sesja wylogowana.");
                    })}>
                      {ph("Wyloguj")}</button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </main>
  );
}
