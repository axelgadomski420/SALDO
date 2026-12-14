"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Signal {
  type: string;
  title: string;
  description: string;
  evidence: { kind: string; id: string; label: string }[];
  estimatedValueMinor: number | null;
  valueBasis: string | null;
  recommendation: string;
}

interface FxRate {
  code: string;
  currency: string;
  mid: number;
  tableNo: string;
  effectiveDate: string;
  fetchedAt: string;
}

interface Source {
  id: string;
  name: string;
  url: string;
  purpose: string;
  access: string;
  status: string;
  statusNote: string;
}

interface Obligation {
  kind: string;
  title: string;
  legalBasis: string;
  appliesTo: string;
  fiscalYearLabel: string | null;
  dueDate: string | null;
  status: string;
  note: string;
  sourceUrl: string | null;
}

interface LegalChange {
  id: string;
  title: string;
  description: string;
  legalBasis: string;
  sourceName: string;
  sourceUrl: string;
  effectiveDate: string;
  appliesTo: string[];
  impact: string;
  origin: string;
}

const STATUS_LABELS: Record<string, string> = {
  overdue: "przeterminowany",
  get "due-soon"() { return ph("wkrótce"); },
  get upcoming() { return ph("nadchodzący"); },
  get standing() { return ph("stały (od zdarzenia)"); },
  get active() { return ph("obowiązuje"); },
};

function zl(minor: number | null): string {
  if (minor === null) return "niepoliczalna";
  return ph("{0} zł", (minor / 100).toLocaleString(currentPhraseLocale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }));
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function ScoutLegalPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [signals, setSignals] = useState<Signal[]>([]);
  const [fxRates, setFxRates] = useState<FxRate[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [obligations, setObligations] = useState<Obligation[]>([]);
  const [changes, setChanges] = useState<LegalChange[]>([]);
  const [disclaimer, setDisclaimer] = useState("");
  const [fiscalMonth, setFiscalMonth] = useState(12);
  const [oppStatus, setOppStatus] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [changeForm, setChangeForm] = useState({
    title: "",
    description: "",
    legalBasis: "",
    sourceName: "",
    sourceUrl: "",
    effectiveDate: "",
    impact: "",
  });

  const load = useCallback(async (orgId: string) => {
    const query = `organizationId=${encodeURIComponent(orgId)}`;
    const [scout, legal, legalChanges] = await Promise.all([
      fetchJson<{ signals: Signal[]; fxRates: FxRate[]; sources: Source[] }>(
        `/api/scout/signals?${query}`,
      ),
      fetchJson<{
        obligations: Obligation[];
        disclaimer: string;
        profile: { fiscalYearEndMonth: number; oppStatus: boolean };
      }>(`/api/legal/obligations?${query}`),
      fetchJson<{ changes: LegalChange[] }>(`/api/legal/changes?${query}`),
    ]);
    setSignals(scout.signals);
    setFxRates(scout.fxRates);
    setSources(scout.sources);
    setObligations(legal.obligations);
    setDisclaimer(legal.disclaimer);
    setFiscalMonth(legal.profile.fiscalYearEndMonth);
    setOppStatus(legal.profile.oppStatus);
    setChanges(legalChanges.changes);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const orgId = orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : ph("Brak połączenia z serwerem SALDO."),
        );
      }
    })();
  }, [load]);

  async function refreshFx() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const data = await fetchJson<{
        tableNo: string;
        effectiveDate: string;
        ratesCount: number;
      }>("/api/scout/refresh-fx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId }),
      });
      setNotice(
        ph("Pobrano tabelę NBP {0} z {1} ({2} kursów).", data.tableNo, data.effectiveDate, data.ratesCount),
      );
      await load(organizationId);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : ph("Odświeżenie kursów NBP nie powiodło się."),
      );
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fetchJson("/api/legal/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          fiscalYearEndMonth: fiscalMonth,
          oppStatus,
        }),
      });
      setNotice(ph("Profil prawny zapisany; kalendarz przeliczony."));
      await load(organizationId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : ph("Zapis profilu nie powiódł się."),
      );
    } finally {
      setBusy(false);
    }
  }

  async function addChange() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fetchJson("/api/legal/changes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          ...changeForm,
          appliesTo: ["jdg", "company", "ngo"],
        }),
      });
      setNotice(ph("Zmiana prawna dodana do rejestru ze źródłem."));
      setChangeForm({
        title: "",
        description: "",
        legalBasis: "",
        sourceName: "",
        sourceUrl: "",
        effectiveDate: "",
        impact: "",
      });
      await load(organizationId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : ph("Dodanie zmiany nie powiodło się."),
      );
    } finally {
      setBusy(false);
    }
  }

  const mainRates = fxRates.filter((r) =>
    ["EUR", "USD", "GBP", "CHF"].includes(r.code),
  );

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
          <Link href="/strategy">{ph("Strategia")}</Link>
          <Link href="/taxes">{ph("Podatki")}</Link>
          <Link href="/briefing">Briefing</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO COLLECTIVE · Etap III")}</p>
        <h1>{ph("SCOUT widzi okazje. LEGAL pilnuje terminów.")}</h1>
        <p className="lede">
          {ph("SCOUT wykrywa sygnały z Twoich danych (rosnący i uśpieni kontrahenci, koszty, sezonowość, nadwyżka) i wycenia faktury walutowe kursem średnim NBP z oficjalnego źródła. LEGAL prowadzi kalendarz compliance z podstawą prawną i rejestr zmian prawnych ze źródłami.")}{" "}{disclaimer}
        </p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      {organizations.length > 1 ? (
        <label className="field" style={{ maxWidth: 420, marginBottom: 16 }}>
          <span>{ph("Organizacja")}</span>
          <select
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              void load(e.target.value);
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.legalName}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <section className="panel">
        <h2>{ph("SYGNAŁY OKAZJI (SCOUT)")}</h2>
        {signals.length === 0 ? (
          <p className="status-empty">
            {ph("Brak sygnałów na podstawie dostępnych danych. SCOUT nie wymyśla okazji — potrzebuje faktur, transakcji i sald z prawdziwych źródeł.")}</p>
        ) : (
          <ul className="modules">
            {signals.map((signal) => (
              <li key={signal.type + signal.title} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <strong>{signal.title}</strong>
                  <span>{signal.description}</span>
                  <span>
                    {ph("Szacunkowa wartość:")}{" "}{zl(signal.estimatedValueMinor)}
                    {signal.valueBasis ? ` (${signal.valueBasis})` : ""}
                  </span>
                  <span>Rekomendacja: {signal.recommendation}</span>
                  {signal.evidence.length > 0 ? (
                    <span>
                      Dowody: {signal.evidence.map((e) => e.label).join("; ")}
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>{ph("KURSY NBP (TABELA A) I ŹRÓDŁA ZEWNĘTRZNE")}</h2>
        {fxRates.length === 0 ? (
          <p className="status-empty">
            {ph("Brak kursów w cache. SALDO pokazuje kursy wyłącznie po pobraniu z oficjalnego API NBP — nigdy kursów zastępczych.")}</p>
        ) : (
          <ul className="modules">
            {mainRates.map((rate) => (
              <li key={rate.code}>
                <span>
                  {rate.code} ({rate.currency}): {rate.mid} {" "}{ph("zł — tabela")}{" "}
                  {rate.tableNo} z {rate.effectiveDate}{ph(", pobrano")}{" "}
                  {rate.fetchedAt.slice(0, 10)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <button
          className="button"
          onClick={() => void refreshFx()}
          disabled={busy || !organizationId}
        >
          {busy ? ph("Pobieram z NBP…") : ph("Odśwież kursy NBP")}
        </button>
        <ul className="modules" style={{ marginTop: 16 }}>
          {sources.map((source) => (
            <li key={source.id} style={{ alignItems: "flex-start" }}>
              <div style={{ display: "grid", gap: 4 }}>
                <strong>
                  <a href={source.url} target="_blank" rel="noreferrer">
                    {source.name}
                  </a>{" "}
                  · {source.status === "active" ? "aktywne" : "zarejestrowane"}
                </strong>
                <span>{source.purpose}</span>
                <span>{ph("Dostęp:")}{" "}{source.access}</span>
                <span>{source.statusNote}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>{ph("KALENDARZ COMPLIANCE (LEGAL)")}</h2>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 16 }}>
          <label className="field" style={{ minWidth: 220 }}>
            <span>{ph("Miesiąc końca roku obrotowego")}</span>
            <select
              value={fiscalMonth}
              onChange={(e) => setFiscalMonth(Number(e.target.value))}
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((month) => (
                <option key={month} value={month}>
                  {month}
                </option>
              ))}
            </select>
          </label>
          <label className="field" style={{ minWidth: 220 }}>
            <span>{ph("Status OPP (tylko NGO)")}</span>
            <select
              value={oppStatus ? "yes" : "no"}
              onChange={(e) => setOppStatus(e.target.value === "yes")}
            >
              <option value="no">nie</option>
              <option value="yes">tak</option>
            </select>
          </label>
          <button
            className="button"
            onClick={() => void saveProfile()}
            disabled={busy || !organizationId}
          >
            {ph("Zapisz profil prawny")}</button>
        </div>
        <ul className="modules">
          {obligations.map((obligation) => (
            <li
              key={obligation.kind + (obligation.fiscalYearLabel ?? "")}
              style={{ alignItems: "flex-start" }}
            >
              <div style={{ display: "grid", gap: 4 }}>
                <strong>
                  {obligation.title}
                  {obligation.dueDate ? ` — ${obligation.dueDate}` : ""} ·{" "}
                  {STATUS_LABELS[obligation.status] ?? obligation.status}
                </strong>
                <span>{ph("Podstawa prawna:")}{" "}{obligation.legalBasis}</span>
                <span>{ph("Kogo dotyczy:")}{" "}{obligation.appliesTo}</span>
                <span>{obligation.note}</span>
                {obligation.sourceUrl ? (
                  <a href={obligation.sourceUrl} target="_blank" rel="noreferrer">
                    {ph("Źródło oficjalne")}</a>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>{ph("REJESTR ZMIAN PRAWNYCH")}</h2>
        <ul className="modules">
          {changes.map((change) => (
            <li key={change.id} style={{ alignItems: "flex-start" }}>
              <div style={{ display: "grid", gap: 4 }}>
                <strong>
                  {change.effectiveDate}: {change.title} (
                  {change.origin === "seed" ? ph("zweryfikowane źródło") : ph("wpis organizacji")})
                </strong>
                <span>{change.description}</span>
                <span>{ph("Wpływ:")}{" "}{change.impact}</span>
                <span>
                  Podstawa: {change.legalBasis} {" "}{ph("· Źródło:")}{" "}
                  <a href={change.sourceUrl} target="_blank" rel="noreferrer">
                    {change.sourceName}
                  </a>
                </span>
              </div>
            </li>
          ))}
        </ul>
        <h3>{ph("Dodaj zmianę (wymagane źródło)")}</h3>
        <div style={{ display: "grid", gap: 12, maxWidth: 640 }}>
          {(
            [
              ["title", ph("Tytuł zmiany")],
              ["description", ph("Opis")],
              ["legalBasis", ph("Podstawa prawna")],
              ["sourceName", ph("Nazwa źródła")],
              ["sourceUrl", ph("Link https do źródła")],
              ["effectiveDate", ph("Data wejścia w życie (RRRR-MM-DD)")],
              ["impact", ph("Wpływ na organizację")],
            ] as const
          ).map(([field, label]) => (
            <label key={field} className="field">
              <span>{label}</span>
              <input
                value={changeForm[field]}
                onChange={(e) =>
                  setChangeForm({ ...changeForm, [field]: e.target.value })
                }
              />
            </label>
          ))}
          <button
            className="button"
            onClick={() => void addChange()}
            disabled={busy || !organizationId}
          >
            {ph("Dodaj do rejestru")}</button>
        </div>
      </section>
    </main>
  );
}
