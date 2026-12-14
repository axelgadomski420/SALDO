"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization {
  id: string;
  legalName: string;
  kind: string;
  taxRegime: string;
  role: string;
}

interface TaxSettings {
  incomeTaxForm: string;
  ryczaltRateBps: number | null;
  vatPayer: boolean;
  vatPeriod: string;
  incomeTaxPeriod: string;
  citSmallTaxpayer: boolean;
  zusVariant: string;
  zusSicknessInsurance: boolean;
  zusEmployer: boolean;
  businessStartDate: string | null;
  configured: boolean;
}

interface Obligation {
  id: string;
  kind: string;
  period: string;
  dueDate: string;
  statutoryDueDate: string;
  title: string;
  note: string | null;
  ruleId: string;
  status: string;
  estimatedAmountMinor: number | null;
  actualAmountMinor: number | null;
  amountComplete: boolean;
}

interface Calculation {
  kind: string;
  period: string;
  amountMinor: number | null;
  excessMinor?: number;
  disclaimer: string;
  completeness: { complete: boolean; inputs: string[]; warnings: string[] };
  breakdown: { label: string; amountMinor: number | null; note: string | null }[];
  rules: {
    id: string;
    version: string;
    title: string;
    legalBasis: string;
    sourceUrl: string;
  }[];
  evidence: { kind: string; id: string; label: string; evidenceId: string | null }[];
}

const STATUS_LABELS: Record<string, string> = {
  get upcoming() { return ph("nadchodzący"); },
  get due() { return ph("termin w ciągu 7 dni"); },
  overdue: "przeterminowany",
  done: "wykonany",
};

const RYCZALT_RATES = [1700, 1500, 1400, 1250, 1200, 1000, 850, 550, 300, 200];

function zl(minor: number | null): string {
  return minor === null
    ? ph("kwota nieznana")
    : formatMoney({ minor, currency: "PLN" });
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    errors?: Record<string, string>;
  };
  if (!response.ok) {
    const details = data.errors ? ` ${Object.values(data.errors).join(" ")}` : "";
    throw new Error((data.error ?? ph("Żądanie nie powiodło się.")) + details);
  }
  return data;
}

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

export default function TaxesPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [settings, setSettings] = useState<TaxSettings | null>(null);
  const [obligations, setObligations] = useState<Obligation[]>([]);
  const [calculations, setCalculations] = useState<Calculation[]>([]);
  const [period, setPeriod] = useState(currentMonth());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actualAmounts, setActualAmounts] = useState<Record<string, string>>({});

  const organization = organizations.find((o) => o.id === organizationId);
  const isJdg = organization?.kind === "jdg";

  const loadCalculations = useCallback(
    async (orgId: string, orgKind: string, calcPeriod: string) => {
      const kinds =
        orgKind === "jdg" ? ["vat", "pit", "zus"] : ["vat", "cit"];
      const results: Calculation[] = [];
      for (const kind of kinds) {
        const data = await fetchJson<{ calculation: Calculation }>(
          `/api/tax/calculation?organizationId=${encodeURIComponent(orgId)}&kind=${kind}&period=${encodeURIComponent(calcPeriod)}`,
        );
        results.push(data.calculation);
      }
      setCalculations(results);
    },
    [],
  );

  const load = useCallback(
    async (orgId: string, orgKind: string, calcPeriod: string) => {
      const [settingsData, obligationsData] = await Promise.all([
        fetchJson<{ settings: TaxSettings }>(
          `/api/tax/settings?organizationId=${encodeURIComponent(orgId)}`,
        ),
        fetchJson<{ obligations: Obligation[] }>(
          `/api/tax/obligations?organizationId=${encodeURIComponent(orgId)}`,
        ),
      ]);
      setSettings(settingsData.settings);
      setObligations(obligationsData.obligations);
      await loadCalculations(orgId, orgKind, calcPeriod);
    },
    [loadCalculations],
  );

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const first = orgs[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id, first.kind, currentMonth());
        }
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : ph("Brak połączenia z serwerem SALDO."),
        );
      }
    })();
  }, [load]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  const saveSettings = () =>
    run(async () => {
      if (!settings || !organization) return "";
      const result = await fetchJson<{
        settings: TaxSettings;
        obligationsGenerated: number;
      }>("/api/tax/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, settings }),
      });
      setSettings(result.settings);
      await load(organizationId, organization.kind, period);
      return ph("Ustawienia zapisane. Kalendarz obowiązków odświeżony ({0} obowiązków).", result.obligationsGenerated);
    });

  const generate = () =>
    run(async () => {
      if (!organization) return "";
      const data = await fetchJson<{ obligations: Obligation[] }>(
        "/api/tax/obligations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId }),
        },
      );
      setObligations(data.obligations);
      return ph("Kalendarz wygenerowany na 12 miesięcy w przód ({0} obowiązków).", data.obligations.length);
    });

  const toggleDone = (obligation: Obligation) =>
    run(async () => {
      const rawActual = (actualAmounts[obligation.id] ?? "").replace(/[\s\u00a0]/g, "").replace(",", ".");
      const actualAmountMinor =
        obligation.status !== "done" && rawActual !== ""
          ? Math.round(Number(rawActual) * 100)
          : null;
      if (
        actualAmountMinor !== null &&
        (!Number.isSafeInteger(actualAmountMinor) || actualAmountMinor < 0)
      ) {
        throw new Error(ph("Kwota faktycznie zapłacona musi być liczbą nieujemną."));
      }
      await fetchJson("/api/tax/obligations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          obligationId: obligation.id,
          status: obligation.status === "done" ? "open" : "done",
          actualAmountMinor,
        }),
      });
      const data = await fetchJson<{ obligations: Obligation[] }>(
        `/api/tax/obligations?organizationId=${encodeURIComponent(organizationId)}`,
      );
      setObligations(data.obligations);
      return obligation.status === "done"
        ? ph("Obowiązek otwarty ponownie.")
        : ph("Obowiązek oznaczony jako wykonany (wpis w audycie).");
    });

  const update = (patch: Partial<TaxSettings>) =>
    setSettings((current) => (current ? { ...current, ...patch } : current));

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/future">Future</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
          <Link href="/invoices">{ph("Faktury")}</Link>
          <Link href="/documents">{ph("Dokumenty")}</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO TAX ENGINE · Etap II")}</p>
        <h1>{ph("Podatki policzone regułami, nie zgadywane.")}</h1>
      <HelpLink taskId="taxes-deadlines" />
        <p className="lede">
          {ph("Wersjonowane reguły ze źródłami prawnymi, kalendarz obowiązków z przesunięciami terminów i obliczenia VAT/PIT/CIT/ZUS z rozbiciem, dowodami i ostrzeżeniami o brakach danych. To szacunki do weryfikacji księgowej — nie deklaracje.")}</p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      {organizations.length > 1 ? (
        <label className="field" style={{ maxWidth: 420, marginBottom: 16 }}>
          <span>{ph("Organizacja")}</span>
          <select
            value={organizationId}
            onChange={(e) => {
              const org = organizations.find((o) => o.id === e.target.value);
              setOrganizationId(e.target.value);
              if (org) void load(org.id, org.kind, period).catch((c) =>
                setError(c instanceof Error ? c.message : ph("Błąd wczytywania.")),
              );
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

      {organization && settings ? (
        <>
          <section className="panel">
            <h2>{ph("USTAWIENIA PODATKOWE")}{settings.configured ? "" : ph("(niepotwierdzone — wartości domyślne)")}</h2>
            <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
              {isJdg ? (
                <label className="field">
                  <span>{ph("Forma opodatkowania")}</span>
                  <select
                    value={settings.incomeTaxForm}
                    onChange={(e) => update({ incomeTaxForm: e.target.value })}
                  >
                    <option value="pit-scale">{ph("Skala podatkowa (12%/32%)")}</option>
                    <option value="pit-flat">{ph("Podatek liniowy 19%")}</option>
                    <option value="ryczalt">{ph("Ryczałt od przychodów")}</option>
                  </select>
                </label>
              ) : null}
              {isJdg && settings.incomeTaxForm === "ryczalt" ? (
                <label className="field">
                  <span>{ph("Stawka ryczałtu (wg rodzaju działalności)")}</span>
                  <select
                    value={settings.ryczaltRateBps ?? ""}
                    onChange={(e) =>
                      update({
                        ryczaltRateBps: e.target.value
                          ? Number(e.target.value)
                          : null,
                      })
                    }
                  >
                    <option value="">{ph("Wybierz stawkę…")}</option>
                    {RYCZALT_RATES.map((rate) => (
                      <option key={rate} value={rate}>
                        {String(rate / 100).replace(".", ",")}%
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className="field">
                <span>{ph("Okres rozliczenia VAT")}</span>
                <select
                  value={settings.vatPeriod}
                  onChange={(e) => update({ vatPeriod: e.target.value })}
                  disabled={!settings.vatPayer}
                >
                  <option value="monthly">{ph("Miesięczny (JPK_V7M)")}</option>
                  <option value="quarterly">{ph("Kwartalny (JPK_V7K)")}</option>
                </select>
              </label>
              <label className="field">
                <span>{ph("Zaliczki na podatek dochodowy")}</span>
                <select
                  value={settings.incomeTaxPeriod}
                  onChange={(e) => update({ incomeTaxPeriod: e.target.value })}
                >
                  <option value="monthly">{ph("Miesięcznie")}</option>
                  <option value="quarterly">{ph("Kwartalnie (jeśli uprawniony)")}</option>
                </select>
              </label>
              {isJdg ? (
                <label className="field">
                  <span>{ph("Wariant ZUS (składki własne)")}</span>
                  <select
                    value={settings.zusVariant}
                    onChange={(e) => update({ zusVariant: e.target.value })}
                  >
                    <option value="full">{ph("Pełny ZUS")}</option>
                    <option value="preferential">{ph("Składki preferencyjne (24 mies.)")}</option>
                    <option value="startup-relief">{ph("Ulga na start (6 mies.)")}</option>
                  </select>
                </label>
              ) : null}
              <label className="field">
                <span>{ph("Data rozpoczęcia działalności")}</span>
                <input
                  type="date"
                  value={settings.businessStartDate ?? ""}
                  onChange={(e) =>
                    update({ businessStartDate: e.target.value || null })
                  }
                />
              </label>
            </div>
            <div style={{ display: "flex", gap: 20, flexWrap: "wrap", marginTop: 16, fontSize: 14 }}>
              <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={settings.vatPayer}
                  onChange={(e) => update({ vatPayer: e.target.checked })}
                />
                {ph("Czynny podatnik VAT")}</label>
              {!isJdg ? (
                <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={settings.citSmallTaxpayer}
                    onChange={(e) => update({ citSmallTaxpayer: e.target.checked })}
                  />
                  {ph("Mały podatnik / start działalności (CIT 9%)")}</label>
              ) : null}
              {isJdg ? (
                <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={settings.zusSicknessInsurance}
                    onChange={(e) =>
                      update({ zusSicknessInsurance: e.target.checked })
                    }
                  />
                  {ph("Dobrowolne ubezpieczenie chorobowe")}</label>
              ) : null}
              <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={settings.zusEmployer}
                  onChange={(e) => update({ zusEmployer: e.target.checked })}
                />
                {ph("Opłacam ZUS za pracowników/zleceniobiorców")}</label>
            </div>
            <div style={{ display: "flex", gap: 12, marginTop: 20, flexWrap: "wrap" }}>
              <button className="button" onClick={() => void saveSettings()} disabled={busy}>
                {ph("Zapisz ustawienia i odśwież kalendarz")}</button>
              <button className="button" onClick={() => void generate()} disabled={busy}>
                {ph("Generuj kalendarz (12 mies.)")}</button>
              <Link className="button" href="/taxes/jpk">
                {ph("Generuj JPK_V7 (XML)")}
              </Link>
            </div>
          </section>

          <section className="panel">
            <h2>{ph("KALENDARZ OBOWIĄZKÓW (")}{obligations.length})</h2>
            {obligations.length === 0 ? (
              <p className="status-empty">
                {ph("Brak wygenerowanych obowiązków. Zapisz ustawienia albo użyj przycisku generowania kalendarza.")}</p>
            ) : (
              <ul className="modules">
                {obligations.map((obligation) => (
                  <li key={obligation.id} style={{ alignItems: "flex-start" }}>
                    <div style={{ display: "grid", gap: 4 }}>
                      <strong>{obligation.title}</strong>
                      <span>
                        {ph("Termin:")}{" "}{obligation.dueDate}
                        {obligation.dueDate !== obligation.statutoryDueDate
                          ? ph("(ustawowo {0}, przesunięty na dzień roboczy)", obligation.statutoryDueDate)
                          : ""}
                        {" · "}
                        {STATUS_LABELS[obligation.status] ?? obligation.status}
                        {" · "}
                        {zl(obligation.estimatedAmountMinor)}
                        {obligation.estimatedAmountMinor !== null &&
                        !obligation.amountComplete
                          ? ph("(szacunek, dane niekompletne)")
                          : ""}
                      </span>
                      {obligation.note ? <span>{obligation.note}</span> : null}
                      {obligation.actualAmountMinor !== null ? (
                        <span>
                          {ph("Faktycznie zapłacono:")}{" "}{zl(obligation.actualAmountMinor)}{" "}
                          {ph("(doświadczenie agenta TAX)")}</span>
                      ) : null}
                      <span>{ph("Reguła:")}{" "}{obligation.ruleId}</span>
                      {obligation.status !== "done" ? (
                        <label className="field" style={{ maxWidth: 260 }}>
                          <span>{ph("Kwota faktycznie zapłacona (zł, opcjonalnie)")}</span>
                          <input
                            inputMode="decimal"
                            placeholder={ph("np. 1 234,56")}
                            value={actualAmounts[obligation.id] ?? ""}
                            onChange={(event) =>
                              setActualAmounts((current) => ({
                                ...current,
                                [obligation.id]: event.target.value,
                              }))
                            }
                          />
                        </label>
                      ) : null}
                    </div>
                    <button
                      className="button"
                      style={{ flex: "none" }}
                      onClick={() => void toggleDone(obligation)}
                      disabled={busy}
                    >
                      {obligation.status === "done" ? ph("Otwórz") : ph("Wykonane")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <h2>OBLICZENIA</h2>
            <div style={{ display: "flex", gap: 12, alignItems: "end", flexWrap: "wrap", marginBottom: 16 }}>
              <label className="field" style={{ minWidth: 200 }}>
                <span>{ph("Okres (miesiąc)")}</span>
                <input
                  type="month"
                  value={period}
                  onChange={(e) => setPeriod(e.target.value)}
                />
              </label>
              <button
                className="button"
                disabled={busy || !period}
                onClick={() =>
                  void run(async () => {
                    await loadCalculations(organizationId, organization.kind, period);
                    return ph("Obliczenia za {0} odświeżone.", period);
                  })
                }
              >
                {ph("Przelicz")}</button>
            </div>
            <div style={{ display: "grid", gap: 16 }}>
              {calculations.map((calculation) => (
                <article
                  key={calculation.kind}
                  style={{
                    border: "1px solid var(--panel-border)",
                    borderRadius: 14,
                    padding: 16,
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <strong style={{ fontSize: 18 }}>
                    {calculation.kind.toUpperCase()} {calculation.period}:{" "}
                    {zl(calculation.amountMinor)}
                    {calculation.excessMinor
                      ? ph("· nadwyżka do zwrotu/przeniesienia {0}", zl(calculation.excessMinor))
                      : ""}
                  </strong>
                  <span style={{ color: "var(--muted)", fontSize: 13 }}>
                    {calculation.completeness.complete
                      ? ph("Dane kompletne według SALDO.")
                      : ph("Dane niekompletne — zobacz ostrzeżenia.")}{" "}
                    {calculation.disclaimer}
                  </span>
                  <ul className="modules">
                    {calculation.breakdown.map((line, index) => (
                      <li key={index}>
                        <div>
                          <strong>{line.label}</strong>
                          {line.note ? <span>{line.note}</span> : null}
                        </div>
                        <span className="badge">{zl(line.amountMinor)}</span>
                      </li>
                    ))}
                  </ul>
                  {calculation.completeness.warnings.length > 0 ? (
                    <div style={{ display: "grid", gap: 4 }}>
                      {calculation.completeness.warnings.map((warning, index) => (
                        <p key={index} className="form-error" style={{ margin: 0 }}>
                          {warning}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  <span style={{ color: "var(--muted)", fontSize: 13 }}>
                    {ph("Dane wejściowe:")}{" "}{calculation.completeness.inputs.join(" · ")}
                  </span>
                  {calculation.evidence.length > 0 ? (
                    <span style={{ color: "var(--muted)", fontSize: 13 }}>
                      Dowody:{" "}
                      {calculation.evidence
                        .map((e) => e.evidenceId ?? e.label)
                        .join(" · ")}
                    </span>
                  ) : null}
                  <span style={{ color: "var(--muted)", fontSize: 13 }}>
                    {ph("Reguły:")}{" "}
                    {calculation.rules.map((rule, index) => (
                      <span key={rule.id}>
                        {index > 0 ? " · " : ""}
                        <a href={rule.sourceUrl} target="_blank" rel="noreferrer">
                          {rule.id} v{rule.version}
                        </a>{" "}
                        ({rule.legalBasis})
                      </span>
                    ))}
                  </span>
                </article>
              ))}
            </div>
          </section>
        </>
      ) : (
        <section className="panel">
          <p className="status-empty">
            {ph("Zaloguj się i załóż organizację, aby zobaczyć kalendarz obowiązków i obliczenia podatkowe.")}</p>
        </section>
      )}
    </main>
  );
}
