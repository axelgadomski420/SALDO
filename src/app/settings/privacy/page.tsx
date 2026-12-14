"use client";

import HelpLink from "@/app/HelpLink";
import { ph, currentPhraseLocale } from "@/app/i18n-client";
import { CookieSettingsPanel } from "@/app/CookieConsent";
import { COOKIE_REGISTRY } from "@/domain/cookies";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface Organization {
  id: string;
  legalName: string;
  kind: string;
  role: string;
  deletionRequestedAt: string | null;
  deletionScheduledFor: string | null;
  deletedAt: string | null;
}
interface ExportJob {
  id: string;
  scope: string;
  organization_id: string | null;
  status: string;
  size_bytes: string | number | null;
  expires_at: string | null;
  downloaded_at: string | null;
  error: string | null;
  created_at: string;
}
interface DeletionRequest {
  id: string;
  scope: string;
  organization_id: string | null;
  status: string;
  scheduled_for: string;
  report: Record<string, unknown>;
  error: string | null;
  created_at: string;
}
interface Subprocessor {
  id: string;
  name: string;
  category: string;
  purpose: string;
  country: string;
  dpa_status: string;
  data_categories: string;
  optional: boolean;
  notes: string | null;
}
interface ConsentHistoryEntry {
  id: string;
  documentKind: string;
  documentVersion: string;
  granted: boolean;
  source: string;
  createdAt: string;
}
interface CookieConsentEntry {
  id: string;
  policyVersion: string;
  functional: boolean;
  analytics: boolean;
  marketing: boolean;
  source: string;
  createdAt: string;
}
interface PrivacyRequestEntry {
  id: string;
  type: string;
  status: string;
  note: string | null;
  resolutionNote: string | null;
  dueAt: string;
  overdue: boolean;
  resolvedAt: string | null;
  createdAt: string;
}
interface Privacy {
  consentHistory: ConsentHistoryEntry[];
  cookieConsents: CookieConsentEntry[];
  privacyRequests: PrivacyRequestEntry[];
  operatorContact: {
    adminEmail: string | null;
    adminName: string | null;
    dpo: { appointed: boolean; name: string | null; email: string | null };
  };
  profile: { email: string; displayName: string } | null;
  consents: {
    terms: { accepted: boolean; version: string | null; currentVersion: string };
    privacy: { accepted: boolean; version: string | null; currentVersion: string };
    marketing: { granted: boolean; version: string | null };
    missing: string[];
    acceptanceRequired: boolean;
  };
  legalDocuments: { kind: string; version: string; title: string; path: string; draft: boolean }[];
  organizations: Organization[];
  accountDeletion: {
    deletion_requested_at: string | null;
    deletion_scheduled_for: string | null;
    deleted_at: string | null;
  } | null;
  exports: ExportJob[];
  deletionRequests: DeletionRequest[];
  subprocessors: Subprocessor[];
  retentionPolicy: { category: string; labelPl: string; retentionPl: string; basisPl: string }[];
  legalHolds: {
    id: string;
    category: string;
    legal_basis: string;
    retain_until: string;
    status: string;
  }[];
  deletionGraceDays: number;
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

export default function PrivacySettingsPage() {
  const [privacy, setPrivacy] = useState<Privacy | null>(null);
  const [organizationId, setOrganizationId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloadPath, setDownloadPath] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [confirmationName, setConfirmationName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [requestType, setRequestType] = useState("restriction");
  const [requestNote, setRequestNote] = useState("");

  useEffect(() => {
    if (privacy?.profile) setDisplayName(privacy.profile.displayName);
  }, [privacy?.profile]);

  const load = useCallback(async (orgId?: string) => {
    const suffix = orgId ? `?organizationId=${encodeURIComponent(orgId)}` : "";
    const data = await api(`/api/privacy${suffix}`);
    const loaded = data.privacy as Privacy;
    setPrivacy(loaded);
    if (!orgId && loaded.organizations.length > 0) {
      setOrganizationId(loaded.organizations[0].id);
    }
  }, []);

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  useEffect(() => {
    if (organizationId) {
      load(organizationId).catch((e: Error) => setError(e.message));
    }
  }, [organizationId, load]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      await load(organizationId || undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  const organization = privacy?.organizations.find((o) => o.id === organizationId);
  const pendingDeletion = privacy?.deletionRequests.find(
    (r) => r.status === "pending",
  );

  function submitPrivacyRequest(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await api("/api/privacy/requests", {
        method: "POST",
        body: JSON.stringify({
          type: requestType,
          note: requestNote || undefined,
          organizationId: organizationId || undefined,
        }),
      });
      setRequestNote("");
      return ph("Żądanie RODO zostało zapisane. Termin odpowiedzi administratora to 30 dni od wpływu; status zobaczysz na liście poniżej.");
    });
  }

  function requestExport(scope: "organization" | "user") {
    void run(async () => {
      const data = await api("/api/privacy/exports", {
        method: "POST",
        body: JSON.stringify({
          scope,
          organizationId: scope === "organization" ? organizationId : undefined,
        }),
      });
      const exported = data.export as { downloadPath: string; status: string };
      setDownloadPath(exported.downloadPath);
      return exported.status === "ready"
        ? ph("Pakiet eksportu jest gotowy. Pobierz go linkiem poniżej — link jest jednorazowy i ważny 24 godziny.")
        : ph("Eksport zlecony do OPERATORA. Zapisz link pobrania poniżej — jest jednorazowy, ważny 24 godziny od gotowości pakietu. Status zobaczysz na liście eksportów po odświeżeniu.");
    });
  }

  function deleteOrganization(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const data = await api("/api/privacy/deletion", {
        method: "POST",
        body: JSON.stringify({
          scope: "organization",
          organizationId,
          confirmationName,
          password,
          code: code || undefined,
        }),
      });
      const deletion = data.deletion as {
        scheduledFor: string;
        graceDays: number;
        legalHolds: unknown[];
      };
      setPassword("");
      setCode("");
      setConfirmationName("");
      return ph("Usunięcie organizacji zaplanowane na {0} (karencja {1} dni, możesz cofnąć). Przed usunięciem wyeksportuj dane. Kategorie objęte legal hold: {2}.", new Date(deletion.scheduledFor).toLocaleString(currentPhraseLocale()), deletion.graceDays, deletion.legalHolds.length);
    });
  }

  function deleteAccount(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const data = await api("/api/privacy/deletion", {
        method: "POST",
        body: JSON.stringify({ scope: "user", password, code: code || undefined }),
      });
      const deletion = data.deletion as { scheduledFor: string; graceDays: number };
      setPassword("");
      setCode("");
      return ph("Usunięcie konta zaplanowane na {0} (karencja {1} dni, możesz cofnąć).", new Date(deletion.scheduledFor).toLocaleString(currentPhraseLocale()), deletion.graceDays);
    });
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>SALDO</Link>
        <nav className="nav-links" aria-label={ph("Ustawienia")}>
          <Link href="/settings/security">{ph("Bezpieczeństwo")}</Link>
          <Link href="/settings/integrations">{ph("Integracje: podpis i SMS")}</Link>
          <Link href="/settings/members">{ph("Członkowie")}</Link>
          <Link href="/billing">{ph("Rozliczenia")}</Link>
          <Link href="/">{ph("Pulpit")}</Link>
        </nav>
      </header>
      <h1>{ph("Prywatność i dane (RODO)")}</h1>
      <HelpLink taskId="privacy-rights" />
      <p className="lede">
        {ph("Eksport danych, zgody, retencja, podprocesorzy oraz usuwanie konta i organizacji. Dokumenty prawne są szkicami do weryfikacji prawnika.")}</p>
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <div className="form-ok" role="status">{notice}</div>}
      {!privacy && !error && <p className="status-empty">{ph("Ładowanie…")}</p>}
      {privacy && (
        <div className="settings-grid">
          <section className="settings-card" aria-labelledby="consents-heading">
            <h2 id="consents-heading">{ph("Dokumenty i zgody")}</h2>
            {privacy.consents.acceptanceRequired && (
              <p className="form-error">
                {ph("Obowiązuje nowa wersja dokumentów. Zaakceptuj regulamin i politykę prywatności, aby kontynuować pracę w organizacji. Eksport i rozliczenia działają bez akceptacji.")}</p>
            )}
            <ul>
              {privacy.legalDocuments.map((doc) => (
                <li key={doc.kind}>
                  <Link href={doc.path}>{doc.title}</Link> {" "}{ph("— wersja")}{" "}{doc.version}
                  {doc.draft ? ph("(szkic do weryfikacji prawnika)") : ""}
                </li>
              ))}
            </ul>
            <p>
              Regulamin: {privacy.consents.terms.accepted ? "zaakceptowany" : ph("niezaakceptowany (aktualna wersja)")}{ph("; polityka prywatności:")}{" "}{privacy.consents.privacy.accepted ? "zaakceptowana" : ph("niezaakceptowana (aktualna wersja)")}{ph("; marketing:")}{" "}{privacy.consents.marketing.granted ? ph("zgoda udzielona") : ph("brak zgody")}.
            </p>
            <div>
              {!privacy.consents.terms.accepted && (
                <button className="button-secondary" disabled={busy} onClick={() => void run(async () => {
                  await api("/api/privacy/consents", { method: "POST", body: JSON.stringify({ kind: "terms", granted: true }) });
                  return ph("Regulamin zaakceptowany.");
                })}>{ph("Akceptuję regulamin")}</button>
              )}{" "}
              {!privacy.consents.privacy.accepted && (
                <button className="button-secondary" disabled={busy} onClick={() => void run(async () => {
                  await api("/api/privacy/consents", { method: "POST", body: JSON.stringify({ kind: "privacy", granted: true }) });
                  return ph("Polityka prywatności zaakceptowana.");
                })}>{ph("Akceptuję politykę prywatności")}</button>
              )}{" "}
              <button className="button-secondary" disabled={busy} onClick={() => void run(async () => {
                const granted = !privacy.consents.marketing.granted;
                await api("/api/privacy/consents", { method: "POST", body: JSON.stringify({ kind: "marketing", granted }) });
                return granted ? ph("Zgoda marketingowa udzielona.") : ph("Zgoda marketingowa wycofana.");
              })}>
                {privacy.consents.marketing.granted ? ph("Wycofaj zgodę marketingową") : ph("Udziel zgody marketingowej")}
              </button>
            </div>
          </section>

          <section className="settings-card" aria-labelledby="profile-heading">
            <h2 id="profile-heading">{ph("Twoje dane i sprostowanie")}</h2>
            <p>
              {ph("Masz prawo do sprostowania swoich danych (RODO art. 16). Imię i nazwisko poprawisz tutaj od razu; adres e-mail jest identyfikatorem logowania i zmienisz go wyłącznie procedurą z potwierdzeniem własności — napisz w tej sprawie do administratora.")}
            </p>
            {privacy.profile && (
              <form onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  await api("/api/privacy/profile", {
                    method: "PATCH",
                    body: JSON.stringify({ displayName }),
                  });
                  return ph("Dane sprostowane.");
                });
              }}>
                <label className="field">
                  <span>{ph("Adres e-mail konta (identyfikator logowania)")}</span>
                  <input value={privacy.profile.email} readOnly />
                </label>
                <label className="field">
                  <span>{ph("Imię i nazwisko")}</span>
                  <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
                </label>
                <button className="button-secondary" type="submit" disabled={busy}>
                  {ph("Zapisz sprostowanie")}
                </button>
              </form>
            )}
            <h3>{ph("Kontakt w sprawach prywatności")}</h3>
            <p>
              {ph("Administrator danych:")}{" "}
              {privacy.operatorContact.adminName ?? ph("SALDO — dane podmiotu do uzupełnienia przez właściciela w dokumentach prawnych (szkice).")}{" "}
              {privacy.operatorContact.adminEmail
                ? privacy.operatorContact.adminEmail
                : ph("Adres kontaktowy administratora nie został jeszcze uzupełniony przez właściciela.")}
            </p>
            <p>
              {ph("Inspektor ochrony danych:")}{" "}
              {privacy.operatorContact.dpo.appointed
                ? `${privacy.operatorContact.dpo.name ?? ""} ${privacy.operatorContact.dpo.email ?? ""}`.trim()
                : ph("nie powołano — gdy zostanie powołany, jego dane kontaktowe pojawią się tutaj.")}
            </p>
          </section>

          <section className="settings-card" aria-labelledby="consent-history-heading">
            <h2 id="consent-history-heading">{ph("Historia zgód")}</h2>
            <p>
              {ph("Każda decyzja o dokumentach prawnych i kategoriach ciasteczek jest zapisywana z wersją i datą (rozliczalność, RODO art. 7). Pobierz pełną historię jako plik CSV.")}
            </p>
            <p>
              <a href="/api/privacy/cookie-consents?format=csv">{ph("Pobierz historię zgód (CSV)")}</a>
            </p>
            {privacy.consentHistory.length > 0 && (
              <>
                <h3>{ph("Dokumenty prawne")}</h3>
                <ul>
                  {privacy.consentHistory.map((entry) => (
                    <li key={entry.id}>
                      {new Date(entry.createdAt).toLocaleString(currentPhraseLocale())} — {entry.documentKind}{ph(", wersja")}{" "}{entry.documentVersion}{ph(", decyzja:")}{" "}{entry.granted ? ph("akceptacja/udzielona") : ph("brak/wycofana")}{ph(", źródło:")}{" "}{entry.source}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {privacy.cookieConsents.length > 0 && (
              <>
                <h3>{ph("Ciasteczka")}</h3>
                <ul>
                  {privacy.cookieConsents.map((entry) => (
                    <li key={entry.id}>
                      {new Date(entry.createdAt).toLocaleString(currentPhraseLocale())}{ph(" — wersja polityki")}{" "}{entry.policyVersion}{ph(", dozwolone:")}{" "}
                      {[
                        entry.functional ? ph("funkcjonalne") : null,
                        entry.analytics ? ph("analityczne") : null,
                        entry.marketing ? ph("marketingowe") : null,
                      ].filter(Boolean).join(", ") || ph("tylko niezbędne")}
                      {ph(", źródło:")}{" "}{entry.source}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {privacy.consentHistory.length === 0 && privacy.cookieConsents.length === 0 && (
              <p className="status-empty">{ph("Brak zapisanych decyzji.")}</p>
            )}
          </section>

          <section className="settings-card" aria-labelledby="requests-heading">
            <h2 id="requests-heading">{ph("Żądania RODO")}</h2>
            <p>
              {ph("Każde prawo z RODO złożysz jako żądanie ze statusem i terminem odpowiedzi 30 dni od wpływu (art. 12). Dostęp i przenoszenie zrealizujesz też od razu eksportem poniżej, sprostowanie formularzem wyżej, a usunięcie sekcją usuwania. Ograniczenie przetwarzania, sprzeciw i wycofanie zgody wymagają decyzji administratora — dlatego mają ten rejestr.")}
            </p>
            <form onSubmit={submitPrivacyRequest}>
              <label className="field">
                <span>{ph("Rodzaj żądania")}</span>
                <select value={requestType} onChange={(e) => setRequestType(e.target.value)}>
                  <option value="access">{ph("Dostęp do danych (art. 15)")}</option>
                  <option value="rectification">{ph("Sprostowanie (art. 16)")}</option>
                  <option value="erasure">{ph("Usunięcie (art. 17)")}</option>
                  <option value="restriction">{ph("Ograniczenie przetwarzania (art. 18)")}</option>
                  <option value="portability">{ph("Przenoszenie danych (art. 20)")}</option>
                  <option value="objection">{ph("Sprzeciw (art. 21)")}</option>
                  <option value="consent_withdrawal">{ph("Wycofanie zgody (art. 7)")}</option>
                </select>
              </label>
              <label className="field">
                <span>{ph("Uwagi do żądania (opcjonalnie)")}</span>
                <textarea value={requestNote} onChange={(e) => setRequestNote(e.target.value)} maxLength={2000} rows={3} />
              </label>
              <button className="button-secondary" type="submit" disabled={busy}>
                {ph("Złóż żądanie RODO")}
              </button>
            </form>
            {privacy.privacyRequests.length > 0 ? (
              <ul>
                {privacy.privacyRequests.map((entry) => (
                  <li key={entry.id}>
                    {new Date(entry.createdAt).toLocaleString(currentPhraseLocale())} — {entry.type}
                    {ph(", status:")} {entry.status}
                    {ph(", termin odpowiedzi:")} {new Date(entry.dueAt).toLocaleDateString(currentPhraseLocale())}
                    {entry.overdue ? ph(" — po terminie") : ""}
                    {entry.resolutionNote ? `${ph(", rozstrzygnięcie:")} ${entry.resolutionNote}` : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="status-empty">{ph("Brak złożonych żądań.")}</p>
            )}
          </section>

          <section className="settings-card" aria-labelledby="cookies-heading" id="cookies">
            <h2 id="cookies-heading">{ph("Ciasteczka")}</h2>
            <p>
              {ph("Wybór kategorii zmienisz w każdej chwili — tutaj, w stopce strony (Ustawienia ciasteczek) albo przy ponownej wizycie po zmianie polityki cookies. SALDO nie ładuje żadnych skryptów analitycznych ani marketingowych, więc kategorie te niczego dziś nie włączają.")}
            </p>
            <CookieSettingsPanel source="settings" />
            <h3>{ph("Rejestr ciasteczek")}</h3>
            <table className="cookie-table">
              <thead>
                <tr>
                  <th>{ph("Nazwa")}</th>
                  <th>{ph("Kategoria")}</th>
                  <th>{ph("Cel")}</th>
                  <th>{ph("Okres przechowywania")}</th>
                </tr>
              </thead>
              <tbody>
                {COOKIE_REGISTRY.map((entry) => (
                  <tr key={entry.name}>
                    <td>{entry.name}</td>
                    <td>{entry.category}</td>
                    <td>{currentPhraseLocale() === "en-GB" ? entry.purposeEn : entry.purposePl}</td>
                    <td>{currentPhraseLocale() === "en-GB" ? entry.retentionEn : entry.retentionPl}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>
              {ph("Pełna treść:")} <Link href="/legal/cookies">{ph("polityka cookies")}</Link>
            </p>
          </section>

          <section className="settings-card" aria-labelledby="export-heading">
            <h2 id="export-heading">{ph("Eksport danych")}</h2>
            <p>
              {ph("Pakiet ZIP: JSON per obszar, rejestry CSV, pliki dokumentów z manifestem Evidence ID i sumami SHA-256. Bez haseł, tokenów i pełnych numerów IBAN (SALDO przechowuje wyłącznie maskowane). Eksport działa także w trybie read-only po zaległości płatniczej.")}</p>
            {privacy.organizations.length > 0 && (
              <label className="field">
                <span>{ph("Organizacja")}</span>
                <select value={organizationId} onChange={(e) => setOrganizationId(e.target.value)}>
                  {privacy.organizations.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.legalName} ({org.role})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div>
              <button className="button-secondary" disabled={busy || !organizationId || organization?.role !== "owner"}
                onClick={() => requestExport("organization")}>
                {ph("Eksportuj dane organizacji (właściciel)")}</button>{" "}
              <button className="button-secondary" disabled={busy}
                onClick={() => requestExport("user")}>
                {ph("Eksportuj dane mojego konta")}</button>
            </div>
            {downloadPath && (
              <p>
                {ph("Link pobrania (jednorazowy, zapisz teraz):")}{" "}
                <a href={downloadPath}>{ph("pobierz pakiet ZIP")}</a>
              </p>
            )}
            {privacy.exports.length > 0 && (
              <ul>
                {privacy.exports.map((job) => (
                  <li key={job.id}>
                    {new Date(job.created_at).toLocaleString(currentPhraseLocale())} — {job.scope}{ph(", status")}{" "}{job.status}
                    {job.size_bytes ? `, ${job.size_bytes} B` : ""}
                    {job.error ? ph(", błąd: {0}", job.error) : ""}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="settings-card" aria-labelledby="retention-heading">
            <h2 id="retention-heading">{ph("Retencja")}</h2>
            <ul>
              {privacy.retentionPolicy.map((rule) => (
                <li key={rule.category}>
                  <strong>{rule.labelPl}:</strong> {rule.retentionPl} ({rule.basisPl})
                </li>
              ))}
            </ul>
            {privacy.legalHolds.length > 0 && (
              <>
                <h3>{ph("Legal hold tej organizacji")}</h3>
                <ul>
                  {privacy.legalHolds.map((hold) => (
                    <li key={hold.id}>
                      {hold.category} do {hold.retain_until} ({hold.status}) — {hold.legal_basis}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="settings-card" aria-labelledby="subprocessors-heading">
            <h2 id="subprocessors-heading">{ph("Podprocesorzy")}</h2>
            <p>{ph("Rejestr do uzupełnienia przez właściciela przed produkcją (dostawca, kraj, DPA).")}</p>
            <ul>
              {privacy.subprocessors.map((sub) => (
                <li key={sub.id}>
                  <strong>{sub.name}</strong> ({sub.category}
                  {sub.optional ? ph(", opcjonalny") : ""}) — {sub.purpose}{ph(". Kraj:")}{" "}{sub.country}{ph("; DPA:")}{" "}{sub.dpa_status}.
                  {sub.notes ? ` ${sub.notes}` : ""}
                </li>
              ))}
            </ul>
          </section>

          <section className="settings-card" aria-labelledby="deletion-heading">
            <h2 id="deletion-heading">{ph("Usuwanie danych")}</h2>
            <p>
              {ph("Usunięcie ma")}{" "}{privacy.deletionGraceDays}{ph("-dniowy okres karencji z możliwością cofnięcia. Przed usunięciem wyeksportuj dane. Kategorie objęte obowiązkiem przechowywania (księgowość/podatki) pozostaną pod legal hold do daty końca retencji, a dziennik audytu zostanie zanonimizowany z zachowanym łańcuchem hashy.")}</p>
            {pendingDeletion && (
              <p className="form-error">
                {ph("Zaplanowane usunięcie (")}{pendingDeletion.scope}{ph(") na")}{" "}
                {new Date(pendingDeletion.scheduled_for).toLocaleString(currentPhraseLocale())}.{" "}
                <button className="button-secondary" disabled={busy} onClick={() => void run(async () => {
                  await api(`/api/privacy/deletion/${pendingDeletion.id}/cancel`, { method: "POST", body: "{}" });
                  return ph("Usunięcie cofnięte.");
                })}>{ph("Cofnij usunięcie")}</button>
              </p>
            )}
            {privacy.deletionRequests.length > 0 && (
              <ul>
                {privacy.deletionRequests.map((req) => (
                  <li key={req.id}>
                    {new Date(req.created_at).toLocaleString(currentPhraseLocale())} — {req.scope}{ph(", status")}{" "}{req.status}{ph(", termin")}{" "}{new Date(req.scheduled_for).toLocaleString(currentPhraseLocale())}
                    {req.error ? ph(", błąd: {0}", req.error) : ""}
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={deleteOrganization}>
              <h3>{ph("Usuń organizację (właściciel)")}</h3>
              <label className="field">
                <span>{ph("Wpisz dokładnie nazwę organizacji")}{organization ? `: ${organization.legalName}` : ""}</span>
                <input value={confirmationName} onChange={(e) => setConfirmationName(e.target.value)} />
              </label>
              <label className="field">
                <span>{ph("Hasło")}</span>
                <input type="password" autoComplete="current-password" value={password}
                  onChange={(e) => setPassword(e.target.value)} />
              </label>
              <label className="field">
                <span>{ph("Kod MFA (jeśli włączone)")}</span>
                <input autoComplete="one-time-code" value={code}
                  onChange={(e) => setCode(e.target.value)} />
              </label>
              <button className="button-secondary" type="submit"
                disabled={busy || !organizationId || organization?.role !== "owner"}>
                {ph("Zaplanuj usunięcie organizacji")}</button>
            </form>
            <form onSubmit={deleteAccount}>
              <h3>{ph("Usuń moje konto")}</h3>
              <p>
                {ph("Jeśli jesteś jedynym właścicielem organizacji, najpierw przekaż własność albo usuń organizację.")}</p>
              <button className="button-secondary" type="submit" disabled={busy}>
                {ph("Zaplanuj usunięcie konta (hasło i kod MFA powyżej)")}</button>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}
