"use client";

import { ph } from "@/app/i18n-client";
import LumenLine from "@/app/LumenLine";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Scenario {
  assumptions: {
    id: string;
    label: string;
    description: string;
  };
  dailyBalanceMinor: number[];
  endingMinor: number;
  minBalanceMinor: number;
  minBalanceDate: string;
  firstNegativeDate: string | null;
  events: { date: string; kind: string; label: string; amountMinor: number }[];
}

interface Forecast {
  asOf: string;
  days: number;
  startingMinor: number;
  startingKnown: boolean;
  scenarios: Scenario[];
  uncertaintyRangeMinor: number;
  recurringCharges: {
    counterparty: string;
    category: string;
    amountMinor: number;
    occurrences: number;
    nextDate: string;
  }[];
  liquidityGap: {
    firstNegativeDate: string;
    gapMinor: number;
    preventiveActions: string[];
  } | null;
  sourceTotals: {
    kind: string; count: number; inflowMinor: number;
    outflowMinor: number; netMinor: number;
  }[];
  restrictedInflows: { date: string; label: string; amountMinor: number }[];
  expectedInflows: { date: string; label: string; amountMinor: number }[];
  seasonality: { sufficient: boolean; note: string };
  note: string;
}

interface RedTeam {
  status: string;
  issues: string[];
}

interface BrainAccuracy {
  available: boolean;
  reason?: string;
  message?: string;
  accuracy?: {
    by_task_type: {
      task_type: string;
      settled_count: number;
      mean_brier_score: number;
      calibration_status: string;
    }[];
    total_settled: number;
    min_sample_for_calibration: number;
    note: string;
  };
}

interface Twin {
  hasData: boolean;
  cash: { totalMinor: number | null; provenance: { note: string } };
  flows: {
    inflow30Minor: number;
    outflow30Minor: number;
    inflow90Minor: number;
    outflow90Minor: number;
  };
  receivables: {
    openMinor: number;
    overdueMinor: number;
    openCount: number;
    overdueCount: number;
    items: {
      invoiceId: string;
      number: string;
      buyerName: string;
      dueDate: string;
      openMinor: number;
      daysOverdue: number;
    }[];
  };
  tax: {
    vatOutputCurrentPeriodMinor: number;
    vatInputCurrentPeriodMinor: number;
    vatPayableMinor: number | null;
    vatExcessMinor: number;
    period: string;
    vatDueDate: string;
    complete: boolean;
    provenance: { note: string };
  };
  costsByCategory90: { category: string; outflowMinor: number }[];
  documents: { pendingCount: number; totalCount: number };
  health: {
    score: number | null;
    components: {
      id: string;
      label: string;
      weight: number;
      score: number | null;
      explanation: string;
    }[];
  };
}

function zl(minor: number): string {
  return formatMoney({ minor, currency: "PLN" });
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

const SCENARIO_COLORS: Record<string, string> = {
  base: "var(--accent)",
  optimistic: "var(--success)",
  pessimistic: "var(--warning)",
  crisis: "var(--danger)",
};

function ForecastChart({ forecast }: { forecast: Forecast }) {
  const width = 960;
  const height = 300;
  const pad = 12;
  const all = forecast.scenarios.flatMap((s) => s.dailyBalanceMinor);
  const min = Math.min(0, ...all);
  const max = Math.max(0, ...all);
  const range = max - min || 1;
  const x = (i: number) => pad + (i / forecast.days) * (width - pad * 2);
  const y = (v: number) => pad + ((max - v) / range) * (height - pad * 2);
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={ph("Wykres prognozy salda w czterech scenariuszach")}
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      <line x1={pad} x2={width - pad} y1={y(0)} y2={y(0)}
        stroke="var(--muted)" strokeDasharray="4 4" strokeWidth="1" />
      {forecast.scenarios.map((scenario) => (
        <polyline
          key={scenario.assumptions.id}
          fill="none"
          stroke={SCENARIO_COLORS[scenario.assumptions.id] ?? "var(--accent)"}
          strokeWidth={scenario.assumptions.id === "base" ? 2.5 : 1.5}
          points={scenario.dailyBalanceMinor
            .map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`)
            .join(" ")}
        />
      ))}
    </svg>
  );
}

export default function FuturePage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [twin, setTwin] = useState<Twin | null>(null);
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [redTeam, setRedTeam] = useState<RedTeam | null>(null);
  const [brainAccuracy, setBrainAccuracy] = useState<BrainAccuracy | null>(null);
  const [days, setDays] = useState(90);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (orgId: string, horizon = 90) => {
    if (!orgId) return;
    const query = `organizationId=${encodeURIComponent(orgId)}`;
    const [twinData, forecastData] = await Promise.all([
      fetchJson<{ twin: Twin }>(`/api/twin?${query}`),
      fetchJson<{ forecast: Forecast; redTeam: RedTeam }>(
        `/api/future/cashflow?${query}&days=${horizon}`),
    ]);
    setTwin(twinData.twin);
    setForecast(forecastData.forecast);
    setRedTeam(forecastData.redTeam);
    // Trafność prognoz MÓZGU (CORE FORECAST) — warstwa opcjonalna:
    // jej brak albo błąd nigdy nie blokuje prognoz SALDO powyżej.
    try {
      const brain = await fetchJson<{ forecastAccuracy: BrainAccuracy }>(
        `/api/core-brain?${query}`,
      );
      setBrainAccuracy(brain.forecastAccuracy);
    } catch {
      setBrainAccuracy(null);
    }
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

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
          <Link href="/banking">{ph("Bankowość")}</Link>
          <Link href="/invoices">{ph("Faktury")}</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO FUTURE · Digital Twin")}</p>
        <h1>{ph("Przyszłość firmy, policzona z jej danych.")}</h1>
        <p className="lede">
          {ph("Prognoza jest deterministyczna: należności w terminach, wykryte obciążenia cykliczne i szacowany VAT. Każdy scenariusz pokazuje swoje założenia — to projekcja, nie obietnica.")}</p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}

      {organizations.length > 1 ? (
        <label className="field" style={{ maxWidth: 420, marginBottom: 16 }}>
          <span>{ph("Organizacja")}</span>
          <select
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              void load(e.target.value).catch((caught) =>
                setError(caught instanceof Error ? caught.message : ph("Błąd.")),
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

      {twin && !twin.hasData ? (
        <section className="panel">
          <h2>{ph("DIGITAL TWIN")}</h2>
          <p className="status-empty">
            {ph("Brak danych przedsiębiorstwa. Zaimportuj wyciąg bankowy, wystaw fakturę lub podłącz KSeF — twin zbuduje się z prawdziwych danych, nigdy z przykładowych.")}</p>
        </section>
      ) : null}

      {twin?.hasData ? (
        <>
          <section className="panel">
            <h2>
              {ph("COMPANY HEALTH SCORE")}{twin.health.score !== null ? ` · ${twin.health.score}/100` : ""}
            </h2>
            <ul className="modules">
              {twin.health.components.map((component) => (
                <li key={component.id}>
                  <div>
                    <strong>
                      {component.label} (waga {component.weight})
                    </strong>
                    <span>{component.explanation}</span>
                  </div>
                  <span className="badge">
                    {component.score === null ? ph("brak danych") : `${component.score}/100`}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel">
            <h2>{ph("DIGITAL TWIN")}</h2>
            <ul className="modules">
              <li>
                <div>
                  <strong>{ph("Gotówka")}</strong>
                  <span>{twin.cash.provenance.note}</span>
                </div>
                <span className="badge">
                  {twin.cash.totalMinor === null ? ph("brak salda") : zl(twin.cash.totalMinor)}
                </span>
              </li>
              <li>
                <div>
                  <strong>{ph("Przepływy 30 dni")}</strong>
                  <span>{ph("Wpływy i obciążenia z transakcji")}</span>
                </div>
                <span className="badge">
                  +{zl(twin.flows.inflow30Minor)} / −{zl(twin.flows.outflow30Minor)}
                </span>
              </li>
              <li>
                <div>
                  <strong>{ph("Należności otwarte")}</strong>
                  <span>
                    {twin.receivables.openCount} {" "}{ph("faktur, w tym przeterminowane")}{" "}
                    {zl(twin.receivables.overdueMinor)}
                  </span>
                </div>
                <span className="badge">{zl(twin.receivables.openMinor)}</span>
              </li>
              <li>
                <div>
                  <strong>{ph("Szacowany VAT do zapłaty")}{" "}{twin.tax.period}</strong>
                  <span>
                    {ph("Należny")}{" "}{zl(twin.tax.vatOutputCurrentPeriodMinor)} {" "}{ph("minus naliczony")}{" "}{zl(twin.tax.vatInputCurrentPeriodMinor)} {" "}{ph("(Tax Engine")}{twin.tax.complete ? "" : ph(", dane niekompletne")}{ph("). Termin:")}{" "}{twin.tax.vatDueDate}.
                  </span>
                </div>
                <span className="badge">
                  {twin.tax.vatPayableMinor === null
                    ? ph("nie dotyczy")
                    : zl(twin.tax.vatPayableMinor)}
                </span>
              </li>
              <li>
                <div>
                  <strong>{ph("Dokumenty oczekujące")}</strong>
                  <span>Z {twin.documents.totalCount} {" "}{ph("w pipeline")}</span>
                </div>
                <span className="badge">{twin.documents.pendingCount}</span>
              </li>
            </ul>
            {twin.receivables.items.length > 0 ? (
              <>
                <h2 style={{ marginTop: 24 }}>{ph("NALEŻNOŚCI")}</h2>
                <ul className="modules">
                  {twin.receivables.items.map((item) => (
                    <li key={item.invoiceId}>
                      <div>
                        <strong>
                          {item.number} · {item.buyerName}
                        </strong>
                        <span>
                          {ph("Termin")}{" "}{item.dueDate}
                          {item.daysOverdue > 0
                            ? ` · ${item.daysOverdue} dni po terminie`
                            : ""}
                        </span>
                      </div>
                      <span className="badge">{zl(item.openMinor)}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>
        </>
      ) : null}

      {forecast ? (
        <section className="panel">
          <h2>{ph("PROGNOZA PŁYNNOŚCI ·")}{" "}{forecast.days} DNI</h2>
          <p className="status-empty">
            {ph("Saldo startowe:")}{" "}
            {forecast.startingKnown
              ? zl(forecast.startingMinor)
              : ph("nieznane (brak salda z banku) — wykres pokazuje przepływy od zera")}
            {ph(". Zakres niepewności (optymistyczny–kryzysowy):")}{" "}
            {zl(forecast.uncertaintyRangeMinor)}. {forecast.note}
          </p>
          <label className="field" style={{ maxWidth: 300, marginBottom: 16 }}>
            <span>{ph("Horyzont prognozy")}</span>
            <select
              value={days}
              onChange={(e) => {
                const horizon = Number(e.target.value);
                setDays(horizon);
                void load(organizationId, horizon).catch((caught) =>
                  setError(caught instanceof Error ? caught.message : ph("Błąd.")));
              }}
            >
              <option value={30}>{ph("30 dni")}</option>
              <option value={90}>{ph("90 dni")}</option>
              <option value={180}>{ph("180 dni")}</option>
            </select>
          </label>
          {redTeam ? (
            <p className={redTeam.status === "verified" ? "status-empty" : "form-error"}>
              {redTeam.status === "verified"
                ? ph("RED TEAM: prognoza przeliczona niezależnie — zgodna co do grosza.")
                : ph("RED TEAM: rozbieżność w prognozie — wynik do wyjaśnienia.")}
            </p>
          ) : null}
          {forecast.liquidityGap ? (
            <>
              <h2 style={{ marginTop: 24 }}>{ph("LUKA PŁYNNOŚCI")}</h2>
              <p className="form-error">
                {ph("Saldo spada poniżej zera {0}; brakuje {1}.",
                  forecast.liquidityGap.firstNegativeDate,
                  zl(forecast.liquidityGap.gapMinor))}
              </p>
              <ul className="modules">
                {forecast.liquidityGap.preventiveActions.map((action) => (
                  <li key={action}><div><span>{action}</span></div></li>
                ))}
              </ul>
            </>
          ) : null}
          {(() => {
            const base = forecast.scenarios.find(
              (s) => s.assumptions.id === "base",
            );
            return base ? (
              <LumenLine
                forecast={{
                  asOf: forecast.asOf,
                  days: forecast.days,
                  startingKnown: forecast.startingKnown,
                  startingMinor: forecast.startingMinor,
                  baseSeries: base.dailyBalanceMinor,
                  endingMinor: base.endingMinor,
                  events: base.events,
                }}
                deadline={
                  twin?.tax.vatDueDate
                    ? {
                        date: twin.tax.vatDueDate,
                        title: ph("Szacowany VAT do zapłaty"),
                      }
                    : null
                }
              />
            ) : null;
          })()}
          <ForecastChart forecast={forecast} />
          <ul className="modules" style={{ marginTop: 16 }}>
            {forecast.scenarios.map((scenario) => (
              <li key={scenario.assumptions.id}>
                <div>
                  <strong style={{ color: SCENARIO_COLORS[scenario.assumptions.id] }}>
                    {scenario.assumptions.label}
                  </strong>
                  <span>
                    {scenario.assumptions.description} {" "}{ph("Minimum")}{" "}
                    {zl(scenario.minBalanceMinor)} ({scenario.minBalanceDate})
                    {scenario.firstNegativeDate
                      ? ph("· poniżej zera od {0}", scenario.firstNegativeDate)
                      : ""}
                    .
                  </span>
                </div>
                <span className="badge">{zl(scenario.endingMinor)}</span>
              </li>
            ))}
          </ul>
          {forecast.sourceTotals.length > 0 ? (
            <>
              <h2 style={{ marginTop: 24 }}>{ph("ŹRÓDŁA PRZEPŁYWÓW (SCENARIUSZ BAZOWY)")}</h2>
              <ul className="modules">
                {forecast.sourceTotals.map((total) => (
                  <li key={total.kind}>
                    <div>
                      <strong>{total.kind}</strong>
                      <span>{total.count} {ph("zdarzeń")}</span>
                    </div>
                    <span className="badge">{zl(total.netMinor)}</span>
                  </li>
                ))}
              </ul>
              <p className="status-empty">{forecast.seasonality.note}</p>
            </>
          ) : null}
          {forecast.restrictedInflows.length > 0 ? (
            <>
              <h2 style={{ marginTop: 24 }}>{ph("Transze grantów (środki zastrzeżone, poza gotówką swobodną)")}</h2>
              <ul className="modules">
                {forecast.restrictedInflows.map((flow) => (
                  <li key={`${flow.date}-${flow.label}`}>
                    <div><strong>{flow.label}</strong><span>{flow.date}</span></div>
                    <span className="badge">{zl(flow.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {forecast.expectedInflows.length > 0 ? (
            <>
              <h2 style={{ marginTop: 24 }}>{ph("Wpływy oczekiwane (PFRON — poza gotówką swobodną do potwierdzenia wypłaty)")}</h2>
              <ul className="modules">
                {forecast.expectedInflows.map((flow) => (
                  <li key={`${flow.date}-${flow.label}`}>
                    <div><strong>{flow.label}</strong><span>{flow.date}</span></div>
                    <span className="badge">{zl(flow.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {forecast.recurringCharges.length > 0 ? (
            <>
              <h2 style={{ marginTop: 24 }}>{ph("WYKRYTE OBCIĄŻENIA CYKLICZNE")}</h2>
              <ul className="modules">
                {forecast.recurringCharges.map((charge) => (
                  <li key={`${charge.counterparty}-${charge.category}`}>
                    <div>
                      <strong>{charge.counterparty}</strong>
                      <span>
                        {charge.occurrences} {" "}{ph("wystąpień w historii · następne")}{" "}
                        {charge.nextDate}
                      </span>
                    </div>
                    <span className="badge">−{zl(charge.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}

      <section className="panel">
        <h2>{ph("Trafność prognoz mózgu CORE (FORECAST)")}</h2>
        <p>
          {ph("Gdy sprawa trafia do mózgu CORE, CORE zamraża prognozę wyniku przed wykonaniem i rozlicza ją po decyzji człowieka. Poniższa liczba pochodzi z CORE — SALDO jej nie liczy lokalnie.")}
        </p>
        {brainAccuracy?.available && brainAccuracy.accuracy ? (
          <>
            <ul className="modules">
              {brainAccuracy.accuracy.by_task_type.map((row) => (
                <li key={row.task_type}>
                  <div>
                    <strong>{row.task_type}</strong>
                    <span>
                      {row.settled_count} {ph("rozliczonych prognoz · kalibracja:")} {row.calibration_status}
                    </span>
                  </div>
                  <span className="badge">{ph("Brier")} {row.mean_brier_score}</span>
                </li>
              ))}
            </ul>
            <p>{brainAccuracy.accuracy.note}</p>
          </>
        ) : (
          <p>{brainAccuracy?.message ?? ph("Mózg CORE nie jest skonfigurowany — trafność prognoz mózgu jest niedostępna. Prognozy SALDO (Twin) działają bez zmian.")}</p>
        )}
        <p>
          <Link href="/core-brain">{ph("Otwórz panel Mózgu CORE")}</Link>
        </p>
      </section>
    </main>
  );
}
