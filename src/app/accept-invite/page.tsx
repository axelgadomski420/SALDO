"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";

import Link from "next/link";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";

interface Invitation {
  organizationName: string;
  email: string;
  role: string;
  expiresAt: string;
  accountExists: boolean;
}

function AcceptInviteForm() {
  const token = useSearchParams().get("token") ?? "";
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [loggedInAsInvited, setLoggedInAsInvited] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [acceptPrivacy, setAcceptPrivacy] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) {
      setError(ph("Brak tokenu zaproszenia w linku."));
      return;
    }
    fetch("/api/auth/invitations/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
          invitation?: Invitation;
          loggedInAsInvited?: boolean;
        };
        if (!response.ok || !data.invitation) {
          throw new Error(data.error ?? ph("Zaproszenie jest nieprawidłowe albo wygasło."));
        }
        setInvitation(data.invitation);
        setLoggedInAsInvited(data.loggedInAsInvited === true);
      })
      .catch((e: Error) => setError(e.message));
  }, [token]);

  async function accept(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/invitations/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, displayName, password, acceptTerms, acceptPrivacy, marketingConsent }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        loginRequired?: boolean;
      };
      if (!response.ok) throw new Error(data.error ?? ph("Nie udało się przyjąć zaproszenia."));
      setNotice(ph("Zaproszenie przyjęte. Witaj w organizacji!"));
      window.setTimeout(() => { window.location.href = "/"; }, 800);
    } catch (e) {
      setError(e instanceof Error ? e.message : ph("Nie udało się przyjąć zaproszenia."));
    } finally {
      setBusy(false);
    }
  }

  if (!invitation) {
    return (
      <div className="card">
        {error
          ? <div className="form-error" role="alert">{error}</div>
          : <p style={{ margin: 0, color: "var(--muted)" }}>{ph("Sprawdzanie zaproszenia…")}</p>}
      </div>
    );
  }

  return (
    <form className="card" onSubmit={accept}>
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <div className="form-ok" role="status">{notice}</div>}
      <p style={{ margin: 0, lineHeight: 1.55 }}>
        {ph("Zaproszenie do organizacji")}{" "}<strong>{invitation.organizationName}</strong>
        {" "}{ph("dla adresu")}{" "}{invitation.email} (rola: {invitation.role}{ph("), ważne do")}{" "}{new Date(invitation.expiresAt).toLocaleDateString(currentPhraseLocale())}.
      </p>
      {invitation.accountExists && !loggedInAsInvited && (
        <p className="form-error">
          {ph("Konto z tym adresem już istnieje.")}{" "}<Link href="/login">{ph("Zaloguj się")}</Link>{ph(", a potem otwórz link zaproszenia ponownie.")}</p>
      )}
      {!invitation.accountExists && (
        <>
          <label className="field">
            <span>{ph("Imię i nazwisko lub nazwa")}</span>
            <input required value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </label>
          <label className="field">
            <span>{ph("Hasło (min. 12 znaków, litera i cyfra)")}</span>
            <input type="password" autoComplete="new-password" required
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        </>
      )}
      {!invitation.accountExists && (
        <>
          <label className="field">
            <span>
              <input type="checkbox" required checked={acceptTerms}
                onChange={(e) => setAcceptTerms(e.target.checked)} />{" "}
              {ph("Akceptuję")}{" "}<Link href="/legal/regulamin">{ph("regulamin SALDO")}</Link>
            </span>
          </label>
          <label className="field">
            <span>
              <input type="checkbox" required checked={acceptPrivacy}
                onChange={(e) => setAcceptPrivacy(e.target.checked)} />{" "}
              {ph("Akceptuję")}{" "}<Link href="/legal/prywatnosc">{ph("politykę prywatności")}</Link>
            </span>
          </label>
          <label className="field">
            <span>
              <input type="checkbox" checked={marketingConsent}
                onChange={(e) => setMarketingConsent(e.target.checked)} />{" "}
              {ph("Zgoda marketingowa (opcjonalnie)")}</span>
          </label>
        </>
      )}
      <button className="button" type="submit"
        disabled={busy || (invitation.accountExists && !loggedInAsInvited)}>
        {busy ? "Przyjmowanie…" : ph("Przyjmij zaproszenie")}
      </button>
    </form>
  );
}

export default function AcceptInvitePage() {
  return (
    <main id="main" tabIndex={-1} className="auth-shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>SALDO</Link>
        <span className="stage">{ph("Zaproszenie")}</span>
      </header>
      <h1>{ph("Dołącz do organizacji")}</h1>
      <Suspense fallback={<p className="status-empty">{ph("Ładowanie…")}</p>}>
        <AcceptInviteForm />
      </Suspense>
    </main>
  );
}
