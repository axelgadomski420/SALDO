"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Center { id: string; code: string; name: string; kind: string; managerName: string | null; isActive: boolean }
interface Budget {
  id: string; fiscalYear: number; name: string; version: number;
  status: string; alertThresholdBps: number;
}
interface VarianceRow {
  costCenterId: string | null; category: string; plannedYearMinor: number;
  plannedYtdMinor: number; actualYtdMinor: number; varianceMinor: number;
  variancePercent: number | null; usedPercent: number | null; alert: string;
}
interface ControllingData {
  year: number; throughMonth: number;
  categoryLabels: Record<string, string>;
  centers: Center[]; budgets: Budget[]; selectedBudget: Budget | null;
  lines: { costCenterId: string | null; category: string; accountCode: string | null; month: number; plannedMinor: number; costBehavior: string }[];
  mappings: { accountCode: string; centerName: string | null; category: string; costBehavior: string }[];
  accounts: { code: string; name: string; kind: string }[];
  variance: {
    rows: VarianceRow[];
    result: { plannedYtdMinor: number; actualYtdMinor: number; varianceMinor: number };
    capex: VarianceRow;
  } | null;
  forecast: {
    categories: { category: string; actualYtdMinor: number; forecastMinor: number; commitmentsMinor: number }[];
    result: { plannedYearMinor: number; forecastMinor: number; varianceMinor: number };
  } | null;
  commitmentsMinor: number;
  kpis: {
    resultMinor: number; marginPercent: number | null;
    ebitdaMinor: number | null; ebitdaMarginPercent: number | null;
    fixedSharePercent: number | null; breakEvenRevenueMinor: number | null;
    dsoDays: number | null; dpoDays: number | null;
    liquidityMonths: number | null; notesPl: string[];
  };
  profitability: { costCenterId: string | null; centerName: string | null; revenueMinor: number; costMinor: number; resultMinor: number; marginPercent: number | null }[];
  alerts: (VarianceRow & { centerName: string | null; categoryLabel: string })[];
  expenseChecks: { id: string; centerName: string | null; category: string; month: number; amountMinor: number; remainingMinor: number; status: string; justification: string | null }[];
  notesPl: string[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

function money(minor: number): string {
  return ph("{0} zł", (minor / 100).toFixed(2));
}

function parseMinor(value: string): number {
  const normalized = value.replace(/[\s ]/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : NaN;
}

const CATEGORIES = ["revenue", "operating_cost", "capex", "other_income", "other_cost"];

export default function ControllingPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [data, setData] = useState<ControllingData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [centerForm, setCenterForm] = useState({ code: "", name: "", kind: "cost", managerName: "" });
  const [budgetForm, setBudgetForm] = useState({ name: "", threshold: "90" });
  const [lineForm, setLineForm] = useState({ centerId: "", category: "operating_cost", month: "1", amount: "", costBehavior: "na" });
  const [csv, setCsv] = useState("");
  const [actualForm, setActualForm] = useState({ centerId: "", category: "operating_cost", date: new Date().toISOString().slice(0, 10), amount: "", title: "" });
  const [checkForm, setCheckForm] = useState({ centerId: "", category: "operating_cost", month: "12", amount: "", justification: "" });
  const [mapForm, setMapForm] = useState({ accountCode: "", centerId: "", category: "operating_cost", costBehavior: "na" });

  const load = useCallback(async (orgId: string, yearValue: number, budgetId?: string) => {
    const suffix = budgetId ? `&budgetId=${encodeURIComponent(budgetId)}` : "";
    setData(await fetchJson<ControllingData>(
      `/api/controlling?organizationId=${encodeURIComponent(orgId)}&year=${yearValue}${suffix}`,
    ));
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const result = await fetchJson<{ organizations: Organization[] }>("/api/organizations");
        const orgs = result.organizations ?? [];
        setOrganizations(orgs);
        const preferred = orgs.find((org) => org.kind !== "personal") ?? orgs[0];
        const orgId = preferred?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId, year);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ph("Brak połączenia z serwerem SALDO."));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await fetchJson<Record<string, unknown>>("/api/controlling", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(done);
      await load(organizationId, year, data?.selectedBudget?.id);
      return result;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Żądanie nie powiodło się."));
      return null;
    } finally { setBusy(false); }
  }

  const selected = data?.selectedBudget ?? null;
  const centerName = (id: string | null) =>
    id ? (data?.centers.find((c) => c.id === id)?.name ?? id) : ph("Cała organizacja");
  const categoryLabel = (category: string) =>
    data?.categoryLabels[category] ?? category;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Budżetowanie i kontroling")}>
          <a href="/">{ph("Start")}</a>
          <a href="/command">{ph("Centrum dowodzenia")}</a>
          <a href="/accounting">{ph("Księgowość")}</a>
          <a href="/reports">{ph("Raporty")}</a>
          <a href="/future">Future</a>
          <a href="/briefing">{ph("Briefing")}</a>
        </nav>
      </header>

      <section className="panel">
        <h1>{ph("Budżetowanie i kontroling")}</h1>
        <p>
          {ph("Budżety roczne i miesięczne z wersjami i rewizjami, centra kosztów, plan przychodów, kosztów, wyniku i capex, wykonanie z ksiąg i dokumentów, wariancja plan kontra wykonanie, prognoza końca roku, alerty progów i miękka blokada wydatku ponad budżet z uzasadnieniem.")}
        </p>
        <label>
          {ph("Organizacja")}
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              void load(event.target.value, year).catch((caught) =>
                setError(caught instanceof Error ? caught.message : String(caught)));
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </label>
        <label>
          {ph("Rok budżetu")}
          <input
            type="number" value={year}
            onChange={(event) => {
              const value = Number(event.target.value);
              setYear(value);
              if (organizationId && value >= 2000 && value <= 2100) {
                void load(organizationId, value).catch((caught) =>
                  setError(caught instanceof Error ? caught.message : String(caught)));
              }
            }}
          />
        </label>
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}

        {data ? (
          <>
            <h2>{ph("KPI kontrolingu")}</h2>
            <ul>
              <li>{ph("Wynik YTD: {0}, marża {1}.", money(data.kpis.resultMinor),
                data.kpis.marginPercent === null ? ph("brak danych") : `${data.kpis.marginPercent}%`)}</li>
              <li>{ph("EBITDA przybliżona: {0}.", data.kpis.ebitdaMinor === null
                ? ph("brak zaksięgowanej amortyzacji") : money(data.kpis.ebitdaMinor))}</li>
              <li>{ph("Udział kosztów stałych: {0}. Próg rentowności: {1}.",
                data.kpis.fixedSharePercent === null ? ph("brak danych") : `${data.kpis.fixedSharePercent}%`,
                data.kpis.breakEvenRevenueMinor === null ? ph("brak danych") : money(data.kpis.breakEvenRevenueMinor))}</li>
              <li>{ph("DSO {0} dni, DPO {1} dni, płynność {2} mies. kosztów.",
                data.kpis.dsoDays === null ? "—" : String(data.kpis.dsoDays),
                data.kpis.dpoDays === null ? "—" : String(data.kpis.dpoDays),
                data.kpis.liquidityMonths === null ? "—" : String(data.kpis.liquidityMonths))}</li>
            </ul>
            {data.kpis.notesPl.map((note) => <p key={note}>{note}</p>)}

            <h2>{ph("Budżety")}</h2>
            {data.budgets.length === 0
              ? <p>{ph("Brak budżetu na ten rok. Utwórz budżet roboczy, dodaj linie planu albo zaimportuj CSV, potem zatwierdź.")}</p>
              : (
                <ul>
                  {data.budgets.map((budget) => (
                    <li key={budget.id}>
                      {ph("{0} {1}, wersja {2}, status {3}, próg alertu {4}% planu YTD.",
                        budget.name, String(budget.fiscalYear), String(budget.version),
                        budget.status, String(budget.alertThresholdBps / 100))}
                      {" "}
                      <button type="button" disabled={busy}
                        onClick={() => void load(organizationId, year, budget.id)}>
                        {ph("Pokaż")}
                      </button>
                      {budget.status === "draft" ? (
                        <button type="button" disabled={busy}
                          onClick={() => void act({ action: "approve", budgetId: budget.id }, ph("Budżet zatwierdzony."))}>
                          {ph("Zatwierdź budżet")}
                        </button>
                      ) : null}
                      {budget.status === "approved" ? (
                        <button type="button" disabled={busy}
                          onClick={() => void act({ action: "revision", budgetId: budget.id }, ph("Utworzono rewizję budżetu (draft)."))}>
                          {ph("Nowa rewizja")}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({
                action: "budget", fiscalYear: year, name: budgetForm.name,
                alertThresholdBps: Math.round(Number(budgetForm.threshold) * 100),
              }, ph("Utworzono budżet roboczy."));
            }}>
              <label>{ph("Nazwa budżetu")}
                <input required value={budgetForm.name}
                  onChange={(e) => setBudgetForm({ ...budgetForm, name: e.target.value })} />
              </label>
              <label>{ph("Próg alertu (% planu YTD)")}
                <input type="number" min="1" max="200" value={budgetForm.threshold}
                  onChange={(e) => setBudgetForm({ ...budgetForm, threshold: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Utwórz budżet")}</button>
            </form>

            {selected ? (
              <>
                <h2>{ph("Wariancja plan kontra wykonanie")}</h2>
                <p>{ph("Do miesiąca {0}. Wynik: plan YTD {1}, wykonanie {2}, wariancja {3}. Capex: plan YTD {4}, wykonanie {5}.",
                  String(data.throughMonth),
                  money(data.variance?.result.plannedYtdMinor ?? 0),
                  money(data.variance?.result.actualYtdMinor ?? 0),
                  money(data.variance?.result.varianceMinor ?? 0),
                  money(data.variance?.capex.plannedYtdMinor ?? 0),
                  money(data.variance?.capex.actualYtdMinor ?? 0))}</p>
                {data.alerts.length > 0 ? (
                  <ul>
                    {data.alerts.map((alert) => (
                      <li key={`${alert.costCenterId}-${alert.category}`}>
                        {ph("Alert {0}: {1} / {2} — plan YTD {3}, wykonanie {4} ({5}% planu).",
                          alert.alert, alert.centerName ?? ph("Cała organizacja"),
                          alert.categoryLabel, money(alert.plannedYtdMinor),
                          money(alert.actualYtdMinor),
                          alert.usedPercent === null ? "—" : String(alert.usedPercent))}
                      </li>
                    ))}
                  </ul>
                ) : <p>{ph("Brak alertów progów budżetu.")}</p>}
                <table>
                  <caption>{ph("Wariancja per centrum i kategoria")}</caption>
                  <thead><tr>
                    <th scope="col">{ph("Centrum")}</th>
                    <th scope="col">{ph("Kategoria")}</th>
                    <th scope="col">{ph("Plan rok")}</th>
                    <th scope="col">{ph("Plan YTD")}</th>
                    <th scope="col">{ph("Wykonanie YTD")}</th>
                    <th scope="col">{ph("Wariancja")}</th>
                    <th scope="col">%</th>
                  </tr></thead>
                  <tbody>
                    {(data.variance?.rows ?? []).map((row) => (
                      <tr key={`${row.costCenterId}-${row.category}`}>
                        <td>{centerName(row.costCenterId)}</td>
                        <td>{categoryLabel(row.category)}</td>
                        <td>{money(row.plannedYearMinor)}</td>
                        <td>{money(row.plannedYtdMinor)}</td>
                        <td>{money(row.actualYtdMinor)}</td>
                        <td>{money(row.varianceMinor)}</td>
                        <td>{row.variancePercent === null ? "—" : `${row.variancePercent}%`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <h2>{ph("Prognoza końca roku")}</h2>
                <p>{ph("Wynik: plan {0}, prognoza {1}, wariancja {2}. Zobowiązania zakupowe w prognozie: {3}.",
                  money(data.forecast?.result.plannedYearMinor ?? 0),
                  money(data.forecast?.result.forecastMinor ?? 0),
                  money(data.forecast?.result.varianceMinor ?? 0),
                  money(data.commitmentsMinor))}</p>
                <ul>
                  {(data.forecast?.categories ?? []).map((row) => (
                    <li key={row.category}>
                      {ph("{0}: wykonanie YTD {1}, prognoza roku {2}.",
                        categoryLabel(row.category), money(row.actualYtdMinor),
                        money(row.forecastMinor))}
                    </li>
                  ))}
                </ul>

                <h2>{ph("Rentowność centrów")}</h2>
                <ul>
                  {data.profitability.map((row) => (
                    <li key={row.costCenterId ?? "org"}>
                      {ph("{0}: przychody {1}, koszty {2}, wynik {3}, marża {4}.",
                        row.centerName ?? ph("Cała organizacja"),
                        money(row.revenueMinor), money(row.costMinor),
                        money(row.resultMinor),
                        row.marginPercent === null ? ph("brak danych") : `${row.marginPercent}%`)}
                    </li>
                  ))}
                </ul>

                {selected.status === "draft" ? (
                  <>
                    <h2>{ph("Linie planu i import CSV")}</h2>
                    <form onSubmit={(event) => {
                      event.preventDefault();
                      void act({
                        action: "line", budgetId: selected.id,
                        costCenterId: lineForm.centerId || null,
                        category: lineForm.category,
                        month: Number(lineForm.month),
                        plannedMinor: parseMinor(lineForm.amount),
                        costBehavior: lineForm.costBehavior,
                      }, ph("Zapisano linię planu."));
                    }}>
                      <label>{ph("Centrum")}
                        <select value={lineForm.centerId}
                          onChange={(e) => setLineForm({ ...lineForm, centerId: e.target.value })}>
                          <option value="">{ph("Cała organizacja")}</option>
                          {data.centers.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
                        </select>
                      </label>
                      <label>{ph("Kategoria")}
                        <select value={lineForm.category}
                          onChange={(e) => setLineForm({ ...lineForm, category: e.target.value })}>
                          {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
                        </select>
                      </label>
                      <label>{ph("Miesiąc")}
                        <input type="number" min="1" max="12" required value={lineForm.month}
                          onChange={(e) => setLineForm({ ...lineForm, month: e.target.value })} />
                      </label>
                      <label>{ph("Kwota planu (zł)")}
                        <input required value={lineForm.amount}
                          onChange={(e) => setLineForm({ ...lineForm, amount: e.target.value })} />
                      </label>
                      <label>{ph("Zachowanie kosztu")}
                        <select value={lineForm.costBehavior}
                          onChange={(e) => setLineForm({ ...lineForm, costBehavior: e.target.value })}>
                          <option value="na">{ph("nie dotyczy")}</option>
                          <option value="fixed">{ph("stały")}</option>
                          <option value="variable">{ph("zmienny")}</option>
                        </select>
                      </label>
                      <button type="submit" disabled={busy}>{ph("Zapisz linię planu")}</button>
                    </form>
                    <form onSubmit={(event) => {
                      event.preventDefault();
                      void act({ action: "import-csv", budgetId: selected.id, csv },
                        ph("Zaimportowano plan z CSV."));
                    }}>
                      <label>{ph("CSV planu (center_code;category;account_code;month;amount;cost_behavior)")}
                        <textarea rows={6} value={csv}
                          onChange={(e) => setCsv(e.target.value)} />
                      </label>
                      <button type="submit" disabled={busy}>{ph("Importuj CSV")}</button>
                    </form>
                  </>
                ) : null}

                <h2>{ph("Miękka blokada wydatku")}</h2>
                <p>{ph("Wydatek ponad plan YTD centrum i kategorii wymaga uzasadnienia; kontrola zapisuje ślad decyzyjny.")}</p>
                <form onSubmit={(event) => {
                  event.preventDefault();
                  void act({
                    action: "check-expense", budgetId: selected.id,
                    costCenterId: checkForm.centerId || null,
                    category: checkForm.category,
                    month: Number(checkForm.month),
                    amountMinor: parseMinor(checkForm.amount),
                    justification: checkForm.justification || null,
                  }, ph("Kontrola wydatku zapisana."));
                }}>
                  <label>{ph("Centrum")}
                    <select value={checkForm.centerId}
                      onChange={(e) => setCheckForm({ ...checkForm, centerId: e.target.value })}>
                      <option value="">{ph("Cała organizacja")}</option>
                      {data.centers.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
                    </select>
                  </label>
                  <label>{ph("Kategoria")}
                    <select value={checkForm.category}
                      onChange={(e) => setCheckForm({ ...checkForm, category: e.target.value })}>
                      {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
                    </select>
                  </label>
                  <label>{ph("Miesiąc")}
                    <input type="number" min="1" max="12" required value={checkForm.month}
                      onChange={(e) => setCheckForm({ ...checkForm, month: e.target.value })} />
                  </label>
                  <label>{ph("Kwota wydatku (zł)")}
                    <input required value={checkForm.amount}
                      onChange={(e) => setCheckForm({ ...checkForm, amount: e.target.value })} />
                  </label>
                  <label>{ph("Uzasadnienie (wymagane ponad plan)")}
                    <input value={checkForm.justification}
                      onChange={(e) => setCheckForm({ ...checkForm, justification: e.target.value })} />
                  </label>
                  <button type="submit" disabled={busy}>{ph("Sprawdź wydatek")}</button>
                </form>
                <ul>
                  {data.expenseChecks.map((check) => (
                    <li key={check.id}>
                      {ph("{0} / {1}, miesiąc {2}: {3}, pozostało {4}, status {5}.",
                        check.centerName ?? ph("Cała organizacja"),
                        categoryLabel(check.category), String(check.month),
                        money(check.amountMinor), money(check.remainingMinor),
                        check.status)}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}

            <h2>{ph("Centra kosztów")}</h2>
            <ul>
              {data.centers.map((center) => (
                <li key={center.id}>
                  {ph("{0} — {1} ({2}){3}", center.code, center.name, center.kind,
                    center.managerName ? `, ${center.managerName}` : "")}
                </li>
              ))}
            </ul>
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({ action: "center", ...centerForm }, ph("Zapisano centrum kosztów."));
            }}>
              <label>{ph("Kod centrum")}
                <input required value={centerForm.code}
                  onChange={(e) => setCenterForm({ ...centerForm, code: e.target.value })} />
              </label>
              <label>{ph("Nazwa centrum")}
                <input required value={centerForm.name}
                  onChange={(e) => setCenterForm({ ...centerForm, name: e.target.value })} />
              </label>
              <label>{ph("Rodzaj centrum")}
                <select value={centerForm.kind}
                  onChange={(e) => setCenterForm({ ...centerForm, kind: e.target.value })}>
                  <option value="cost">{ph("kosztowe")}</option>
                  <option value="profit">{ph("wynikowe")}</option>
                  <option value="project">{ph("projekt")}</option>
                  <option value="department">{ph("dział")}</option>
                </select>
              </label>
              <label>{ph("Osoba odpowiedzialna")}
                <input value={centerForm.managerName}
                  onChange={(e) => setCenterForm({ ...centerForm, managerName: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Zapisz centrum")}</button>
            </form>

            <h2>{ph("Mapowanie kont na centra")}</h2>
            <ul>
              {data.mappings.map((mapping) => (
                <li key={mapping.accountCode}>
                  {ph("Konto {0} → {1} / {2} ({3})", mapping.accountCode,
                    mapping.centerName ?? ph("Cała organizacja"),
                    categoryLabel(mapping.category), mapping.costBehavior)}
                </li>
              ))}
            </ul>
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({
                action: "map-account", accountCode: mapForm.accountCode,
                costCenterId: mapForm.centerId || null,
                category: mapForm.category, costBehavior: mapForm.costBehavior,
              }, ph("Zapisano mapowanie konta."));
            }}>
              <label>{ph("Konto")}
                <select required value={mapForm.accountCode}
                  onChange={(e) => setMapForm({ ...mapForm, accountCode: e.target.value })}>
                  <option value="">{ph("Wybierz konto")}</option>
                  {data.accounts.map((a) => (
                    <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Centrum")}
                <select value={mapForm.centerId}
                  onChange={(e) => setMapForm({ ...mapForm, centerId: e.target.value })}>
                  <option value="">{ph("Cała organizacja")}</option>
                  {data.centers.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
                </select>
              </label>
              <label>{ph("Kategoria")}
                <select value={mapForm.category}
                  onChange={(e) => setMapForm({ ...mapForm, category: e.target.value })}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
                </select>
              </label>
              <label>{ph("Zachowanie kosztu")}
                <select value={mapForm.costBehavior}
                  onChange={(e) => setMapForm({ ...mapForm, costBehavior: e.target.value })}>
                  <option value="na">{ph("nie dotyczy")}</option>
                  <option value="fixed">{ph("stały")}</option>
                  <option value="variable">{ph("zmienny")}</option>
                </select>
              </label>
              <button type="submit" disabled={busy}>{ph("Mapuj konto")}</button>
            </form>

            <h2>{ph("Wpis wykonania z dokumentu")}</h2>
            <form onSubmit={(event) => {
              event.preventDefault();
              void act({
                action: "actual", costCenterId: actualForm.centerId || null,
                category: actualForm.category, entryDate: actualForm.date,
                amountMinor: parseMinor(actualForm.amount), title: actualForm.title,
              }, ph("Zapisano wpis wykonania."));
            }}>
              <label>{ph("Centrum")}
                <select value={actualForm.centerId}
                  onChange={(e) => setActualForm({ ...actualForm, centerId: e.target.value })}>
                  <option value="">{ph("Cała organizacja")}</option>
                  {data.centers.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
                </select>
              </label>
              <label>{ph("Kategoria")}
                <select value={actualForm.category}
                  onChange={(e) => setActualForm({ ...actualForm, category: e.target.value })}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
                </select>
              </label>
              <label>{ph("Data")}
                <input type="date" required value={actualForm.date}
                  onChange={(e) => setActualForm({ ...actualForm, date: e.target.value })} />
              </label>
              <label>{ph("Kwota (zł)")}
                <input required value={actualForm.amount}
                  onChange={(e) => setActualForm({ ...actualForm, amount: e.target.value })} />
              </label>
              <label>{ph("Tytuł wpisu")}
                <input required value={actualForm.title}
                  onChange={(e) => setActualForm({ ...actualForm, title: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Zapisz wykonanie")}</button>
            </form>

            {data.notesPl.map((note) => <p key={note}>{note}</p>)}
          </>
        ) : <p>{ph("Ładowanie danych kontrolingu…")}</p>}
      </section>
    </main>
  );
}
