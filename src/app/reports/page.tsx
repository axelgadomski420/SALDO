"use client";

import HelpLink from "@/app/HelpLink";
import { ph } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";
import type { FinancialReport } from "@/domain/reports";
import EmptyState from "../EmptyState";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface SavedReport {
  id: string;
  kind: string;
  periodStart: string;
  periodEnd: string;
  generationSource: string;
  generatedAt: string;
}

function zl(minor: number | null): string {
  return minor === null
    ? ph("brak danych")
    : formatMoney({ minor, currency: "PLN" });
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function presets(): { id: string; label: string; from: string; to: string }[] {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const monthStart = (offset: number) => new Date(Date.UTC(year, month + offset, 1));
  const monthEnd = (offset: number) => new Date(Date.UTC(year, month + offset + 1, 0));
  const quarterStartMonth = Math.floor(month / 3) * 3;
  return [
    { id: "current-month", label: ph("Bieżący miesiąc"), from: iso(monthStart(0)), to: iso(now) },
    { id: "previous-month", label: ph("Poprzedni miesiąc"), from: iso(monthStart(-1)), to: iso(monthEnd(-1)) },
    {
      id: "quarter",
      label: ph("Bieżący kwartał"),
      from: iso(new Date(Date.UTC(year, quarterStartMonth, 1))),
      to: iso(now),
    },
    { id: "year", label: ph("Bieżący rok"), from: `${year}-01-01`, to: iso(now) },
  ];
}

function MonthlyChart({ report }: { report: FinancialReport }) {
  const width = 960;
  const height = 280;
  const pad = 16;
  const points = report.monthlySeries;
  const max = Math.max(1, ...points.flatMap((p) => [p.revenueMinor, p.costsMinor]));
  const slot = (width - pad * 2) / points.length;
  const barWidth = Math.max(4, slot / 3);
  const y = (v: number) => height - pad - (v / max) * (height - pad * 2);
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={ph("Wykres przychodów i kosztów miesięcznie za ostatnie 12 miesięcy")}
      style={{ width: "100%", height: "auto", display: "block" }}
    >
      {points.map((point, index) => {
        const x = pad + index * slot + slot / 2;
        return (
          <g key={point.month}>
            <rect
              x={x - barWidth - 1}
              y={y(Math.max(0, point.revenueMinor))}
              width={barWidth}
              height={height - pad - y(Math.max(0, point.revenueMinor))}
              fill="var(--accent)"
            />
            <rect
              x={x + 1}
              y={y(Math.max(0, point.costsMinor))}
              width={barWidth}
              height={height - pad - y(Math.max(0, point.costsMinor))}
              fill="var(--warning)"
            />
            <text
              x={x}
              y={height - 2}
              textAnchor="middle"
              fontSize="11"
              fill="var(--muted)"
            >
              {point.month.slice(2)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function CostBars({ report }: { report: FinancialReport }) {
  const lines = report.costStructure.byCostLine.slice(0, 8);
  const max = Math.max(1, ...lines.map((l) => Math.abs(l.amountMinor)));
  if (lines.length === 0) return <p>{ph("Brak kosztów w okresie.")}</p>;
  return (
    <div>
      {lines.map((line) => (
        <div key={line.key} style={{ marginBottom: 8 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: 12,
              fontSize: 14,
            }}
          >
            <span>
              {line.label}
              {line.sharePercent !== null ? ` · ${line.sharePercent}%` : ""}
              {line.classification !== "unclassified"
                ? ` · ${line.classification === "fixed" ? ph("stały") : "zmienny"}`
                : ""}
            </span>
            <strong>{zl(line.amountMinor)}</strong>
          </div>
          <div
            style={{
              height: 8,
              background: "var(--surface-muted, rgba(127,127,127,0.18))",
              borderRadius: 4,
            }}
          >
            <div
              style={{
                height: 8,
                width: `${Math.round((Math.abs(line.amountMinor) / max) * 100)}%`,
                background: "var(--accent)",
                borderRadius: 4,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function deltaArrow(delta: number | null, goodWhenUp: boolean): string {
  if (delta === null) return "";
  if (delta === 0) return ph("→ bez zmian");
  const up = delta > 0;
  const good = up === goodWhenUp;
  return ` ${up ? "▲" : "▼"} ${zl(Math.abs(delta))}${good ? "" : ph("(niekorzystna zmiana)")}`;
}

export default function ReportsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [from, setFrom] = useState(() => presets()[1]?.from ?? "");
  const [to, setTo] = useState(() => presets()[1]?.to ?? "");
  const [report, setReport] = useState<FinancialReport | null>(null);
  const [saved, setSaved] = useState<SavedReport[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (orgId: string, fromDate: string, toDate: string) => {
      if (!orgId) return;
      const query = `organizationId=${encodeURIComponent(orgId)}`;
      const [summary, list] = await Promise.all([
        fetchJson<{ report: FinancialReport }>(
          `/api/reports/summary?${query}&from=${fromDate}&to=${toDate}`,
        ),
        fetchJson<{ reports: SavedReport[] }>(`/api/reports?${query}`),
      ]);
      setReport(summary.report);
      setSaved(list.reports);
    },
    [],
  );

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
        if (orgId) await load(orgId, from, to);
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : ph("Brak połączenia z serwerem SALDO."),
        );
      }
    })();
    // Initial load only; subsequent loads go through the controls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function reload(nextFrom = from, nextTo = to, orgId = organizationId) {
    setBusy(true);
    setError(null);
    try {
      await load(orgId, nextFrom, nextTo);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Błąd raportu."));
    } finally {
      setBusy(false);
    }
  }

  async function generate(force: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await fetchJson<{ created: boolean }>(
        "/api/reports/generate",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ organizationId, from, to, force }),
        },
      );
      setNotice(
        result.created
          ? ph("Raport zapisany — znajdziesz go w historii poniżej, z eksportem CSV/HTML.")
          : ph("Raport za ten okres już istnieje (idempotencja). Użyj „Przelicz i nadpisz”, aby odświeżyć dane."),
      );
      await load(organizationId, from, to);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Błąd generowania."));
    } finally {
      setBusy(false);
    }
  }

  const pl = report?.profitAndLoss;
  const bs = report?.balanceSheet;
  const cf = report?.cashFlow;
  const cmp = report?.comparison;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/accounting">{ph("Księgowość")}</Link>
          <Link href="/future">Future</Link>
          <Link href="/briefing">Briefing</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO REPORTING · Autonomous Reporting")}</p>
        <h1>{ph("Raporty finansowe, policzone z ksiąg i dokumentów.")}</h1>
        <HelpLink taskId="reports-overview" />
        <p className="lede">
          {ph("Rachunek wyników, bilans uproszczony, przepływy i struktura kosztów — każda pozycja ze źródłem i kompletnością. Raport miesięczny generuje się autonomicznie pierwszego dnia miesiąca za miesiąc poprzedni.")}</p>
      </section>

      {error ? (
        <section className="card">
          <p role="alert">{error}</p>
          <p>
            {ph("Jeśli nie jesteś zalogowany,")}{" "}<Link href="/login">{ph("zaloguj się")}</Link>.
          </p>
        </section>
      ) : null}
      {notice ? (
        <section className="card">
          <p>{notice}</p>
        </section>
      ) : null}

      <section className="card">
        <h2>{ph("Okres raportu")}</h2>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
          <label>
            {ph("Organizacja")}{" "}
            <select
              value={organizationId}
              onChange={(event) => {
                setOrganizationId(event.target.value);
                void reload(from, to, event.target.value);
              }}
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.legalName}
                </option>
              ))}
            </select>
          </label>
          {presets().map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={busy}
              onClick={() => {
                setFrom(preset.from);
                setTo(preset.to);
                void reload(preset.from, preset.to);
              }}
            >
              {preset.label}
            </button>
          ))}
          <label>
            {ph("Od")}{" "}
            <input
              type="date"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          </label>
          <label>
            {ph("Do")}{" "}
            <input
              type="date"
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
          </label>
          <button type="button" disabled={busy} onClick={() => void reload()}>
            {ph("Pokaż raport")}</button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void generate(false)}
          >
            {ph("Zapisz raport")}</button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void generate(true)}
          >
            {ph("Przelicz i nadpisz")}</button>
        </div>
        {report ? (
          <p>
            {ph("Okres")}{" "}<strong>{report.period.label}</strong> ({report.period.from} –{" "}
            {report.period.to}{ph("), waluta")}{" "}{report.currency}{ph(". Źródło rachunku wyników:")}{" "}{pl?.sourceLabel}{ph(". Kompletność:")}{" "}
            {report.completeness.complete ? ph("pełna") : ph("niepełna")}.
          </p>
        ) : null}
      </section>

      {report && pl && bs && cf && cmp ? (
        <>
          <section className="card">
            <h2>{ph("Wynik, bilans i przepływy")}</h2>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 16,
              }}
            >
              <div>
                <p>{ph("Przychody")}</p>
                <strong>{zl(pl.totalRevenueMinor)}</strong>
                <p>{deltaArrow(cmp.revenueDeltaMinor, true)} {" "}{ph("vs poprzedni okres")}</p>
              </div>
              <div>
                <p>{ph("Koszty")}</p>
                <strong>{zl(pl.totalCostsMinor)}</strong>
                <p>{deltaArrow(cmp.costsDeltaMinor, false)} {" "}{ph("vs poprzedni okres")}</p>
              </div>
              <div>
                <p>{ph("Wynik operacyjny (przed podatkiem dochodowym)")}</p>
                <strong>{zl(pl.operatingResultMinor)}</strong>
                <p>
                  {ph("marża")}{" "}{pl.marginPercent === null ? ph("brak danych") : `${pl.marginPercent}%`}
                  {cmp.marginDeltaPp !== null
                    ? ` (${cmp.marginDeltaPp > 0 ? "+" : ""}${cmp.marginDeltaPp} pp)`
                    : ""}
                </p>
              </div>
              <div>
                <p>{ph("Aktywa / pasywa (bilans uproszczony)")}</p>
                <strong>
                  {zl(bs.totalAssetsMinor)} / {zl(bs.totalLiabilitiesAndEquityMinor)}
                </strong>
                <p>
                  {ph("kapitał/wyrównanie")}{" "}{zl(bs.equityBalancingMinor)} {" "}{ph("— pozycja wyrównująca, nie sprawozdanie finansowe")}</p>
              </div>
              <div>
                <p>{ph("Przepływ netto")}</p>
                <strong>{zl(cf.netMinor)}</strong>
                <p>
                  {ph("wpływy")}{" "}{zl(cf.inflowMinor)}{ph(", obciążenia")}{" "}{zl(cf.outflowMinor)}
                </p>
              </div>
              <div>
                <p>{ph("Gotówka")}</p>
                <strong>{zl(bs.cash.totalMinor)}</strong>
                <p>
                  {bs.cash.restrictedMinor > 0
                    ? ph("w tym zastrzeżona {0}, swobodna {1}", zl(bs.cash.restrictedMinor), zl(bs.cash.freeMinor))
                    : bs.cash.source}
                </p>
              </div>
            </div>
          </section>

          <section className="card">
            <h2>{ph("Przychody vs koszty — 12 miesięcy")}</h2>
            <MonthlyChart report={report} />
            <p>
              <span aria-hidden="true" style={{ color: "var(--accent)" }}>■</span> {ph("Przychody")}{" "}
              <span aria-hidden="true" style={{ color: "var(--warning)" }}>■</span> {ph("Koszty")}
            </p>
          </section>

          <section className="card">
            <h2>{ph("Rachunek wyników (uproszczony)")}</h2>
            <table>
              <tbody>
                {pl.revenueLines.map((line) => (
                  <tr key={line.key}>
                    <td>{line.label}</td>
                    <td>{zl(line.amountMinor)}</td>
                    <td>{line.source}</td>
                  </tr>
                ))}
                <tr>
                  <td>
                    <strong>{ph("Przychody razem")}</strong>
                  </td>
                  <td>
                    <strong>{zl(pl.totalRevenueMinor)}</strong>
                  </td>
                  <td />
                </tr>
                {pl.costLines.map((line) => (
                  <tr key={line.key}>
                    <td>{line.label}</td>
                    <td>{zl(line.amountMinor)}</td>
                    <td>{line.source}</td>
                  </tr>
                ))}
                <tr>
                  <td>
                    <strong>{ph("Koszty razem")}</strong>
                  </td>
                  <td>
                    <strong>{zl(pl.totalCostsMinor)}</strong>
                  </td>
                  <td />
                </tr>
                <tr>
                  <td>
                    <strong>{ph("Wynik operacyjny")}</strong>
                  </td>
                  <td>
                    <strong>{zl(pl.operatingResultMinor)}</strong>
                  </td>
                  <td>
                    {ph("poprzedni okres")}{" "}{zl(cmp.previous.operatingResultMinor)}
                  </td>
                </tr>
              </tbody>
            </table>
            {pl.kpir ? (
              <p>
                {ph("KPiR: przychody")}{" "}{zl(pl.kpir.revenueMinor)}{ph(", koszty")}{" "}
                {zl(pl.kpir.costsMinor)}{ph(", dochód")}{" "}{zl(pl.kpir.incomeMinor)} (
                {pl.kpir.sourceLabel}).
              </p>
            ) : null}
          </section>

          <section className="card">
            <h2>{ph("Bilans uproszczony na")}{" "}{bs.asOf}</h2>
            <table>
              <tbody>
                {bs.assets.map((line) => (
                  <tr key={line.key}>
                    <td>Aktywa: {line.label}</td>
                    <td>{zl(line.amountMinor)}</td>
                    <td>{line.source}</td>
                  </tr>
                ))}
                <tr>
                  <td>
                    <strong>{ph("Aktywa razem")}</strong>
                  </td>
                  <td>
                    <strong>{zl(bs.totalAssetsMinor)}</strong>
                  </td>
                  <td />
                </tr>
                {bs.liabilities.map((line) => (
                  <tr key={line.key}>
                    <td>Pasywa: {line.label}</td>
                    <td>{zl(line.amountMinor)}</td>
                    <td>{line.source}</td>
                  </tr>
                ))}
                <tr>
                  <td>
                    {ph("Kapitał / wynik skumulowany (pozycja wyrównująca — nie sprawozdanie finansowe)")}</td>
                  <td>{zl(bs.equityBalancingMinor)}</td>
                  <td>{ph("różnica aktywów i zobowiązań")}</td>
                </tr>
                <tr>
                  <td>
                    <strong>{ph("Pasywa razem")}</strong>
                  </td>
                  <td>
                    <strong>{zl(bs.totalLiabilitiesAndEquityMinor)}</strong>
                  </td>
                  <td>{bs.balanced ? ph("bilans się równoważy") : ""}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="card">
            <h2>{ph("Struktura kosztów i rentowność")}</h2>
            <CostBars report={report} />
            <p>
              {ph("Koszty stałe")}{" "}{zl(report.costStructure.fixedMinor)}{ph(", zmienne")}{" "}
              {zl(report.costStructure.variableMinor)}{ph(", nieklasyfikowane")}{" "}
              {zl(report.costStructure.unclassifiedMinor)} {" "}{ph("(klasyfikacja wg kont: stałe 403/404/405/406/550, zmienne 330/401/500/711/731).")}</p>
            <p>
              {ph("Koncentracja: największy dostawca")}{" "}
              {report.costStructure.concentrationTop1Percent === null
                ? ph("brak danych")
                : `${report.costStructure.concentrationTop1Percent}%`}
              {ph(", top 3")}{" "}
              {report.costStructure.concentrationTop3Percent === null
                ? ph("brak danych")
                : `${report.costStructure.concentrationTop3Percent}%`}
              .
            </p>
            {report.costStructure.topCounterparties.length > 0 ? (
              <ul>
                {report.costStructure.topCounterparties.map((item) => (
                  <li key={item.name}>
                    {item.name}: {zl(item.amountMinor)}
                    {item.sharePercent !== null ? ` (${item.sharePercent}%)` : ""}
                  </li>
                ))}
              </ul>
            ) : null}
            <p>
              {ph("Szacunkowy próg rentowności (przychody):")}{" "}
              <strong>{zl(report.costStructure.breakEven.revenueMinor)}</strong>
            </p>
            <ul>
              {report.costStructure.breakEven.assumptions.map((assumption) => (
                <li key={assumption}>{assumption}</li>
              ))}
            </ul>
          </section>

          <section className="card">
            <h2>{ph("Należności i zobowiązania")}</h2>
            <p>
              {ph("Należności otwarte")}{" "}
              {zl(report.receivablesPayables.receivables.totalOpenMinor)}{ph(", w tym przeterminowane")}{" "}
              {zl(report.receivablesPayables.receivables.overdueMinor)}{ph(". DSO:")}{" "}
              {report.receivablesPayables.receivables.dsoDays === null
                ? ph("brak danych")
                : `${report.receivablesPayables.receivables.dsoDays} dni`}
              .
            </p>
            <p>
              {ph("Zobowiązania otwarte")}{" "}
              {zl(report.receivablesPayables.payables.totalOpenMinor)}{ph(", w tym przeterminowane")}{" "}
              {zl(report.receivablesPayables.payables.overdueMinor)}{ph(". DPO:")}{" "}
              {report.receivablesPayables.payables.dpoDays === null
                ? ph("brak danych")
                : `${report.receivablesPayables.payables.dpoDays} dni`}
              .
            </p>
            <table>
              <thead>
                <tr>
                  <th>{ph("Wiekowanie")}</th>
                  <th>{ph("Należności")}</th>
                  <th>{ph("Zobowiązania")}</th>
                </tr>
              </thead>
              <tbody>
                {report.receivablesPayables.receivables.aging.map(
                  (bucket, index) => (
                    <tr key={bucket.label}>
                      <td>{bucket.label}</td>
                      <td>
                        {zl(bucket.totalMinor)} ({bucket.count})
                      </td>
                      <td>
                        {zl(
                          report.receivablesPayables.payables.aging[index]
                            ?.totalMinor ?? 0,
                        )}{" "}
                        (
                        {report.receivablesPayables.payables.aging[index]
                          ?.count ?? 0}
                        )
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </section>

          <section className="card">
            <h2>{ph("Kompletność danych")}</h2>
            <ul>
              {report.completeness.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
            <p>{report.disclaimer}</p>
          </section>
        </>
      ) : null}

      <section className="card">
        <h2>{ph("Historia zapisanych raportów")}</h2>
        {saved.length === 0 ? (
          <EmptyState
            title={ph("Brak zapisanych raportów")}
            description={ph("Raport miesięczny pojawi się automatycznie po zamknięciu miesiąca (harmonogram cron), a raport za wybrany okres zapiszesz przyciskiem powyżej. Raport liczy się z ksiąg i dokumentów — jeśli są puste, najpierw dodaj dane startowe.")}
            actionHref="/onboarding?step=data"
            actionLabel={ph("Dodaj dane startowe")}
            secondaryHref="/accounting"
            secondaryLabel={ph("Przejdź do księgowości")}
          />
        ) : (
          <table>
            <thead>
              <tr>
                <th>{ph("Rodzaj")}</th>
                <th>{ph("Okres")}</th>
                <th>{ph("Źródło")}</th>
                <th>{ph("Wygenerowano")}</th>
                <th>{ph("Eksport")}</th>
              </tr>
            </thead>
            <tbody>
              {saved.map((item) => (
                <tr key={item.id}>
                  <td>{item.kind === "monthly" ? ph("miesięczny") : ph("na żądanie")}</td>
                  <td>
                    {item.periodStart} – {item.periodEnd}
                  </td>
                  <td>
                    {item.generationSource === "cron"
                      ? ph("autonomiczny (cron)")
                      : ph("ręczny")}
                  </td>
                  <td>{item.generatedAt.slice(0, 10)}</td>
                  <td>
                    <a
                      href={`/api/reports/${item.id}/export?organizationId=${encodeURIComponent(organizationId)}&format=csv`}
                    >
                      CSV
                    </a>{" "}
                    ·{" "}
                    <a
                      href={`/api/reports/${item.id}/export?organizationId=${encodeURIComponent(organizationId)}&format=html`}
                    >
                      {ph("HTML (druk do PDF)")}</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
