"use client";

import HelpLink from "@/app/HelpLink";
import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface CategoryLine {
  category: string; labelPl: string; plannedMinor: number;
  actualMinor: number; varianceMinor: number; usedPercent: number | null;
  fixed: boolean;
}
interface Entry {
  id: string; kind: string; category: string; categoryLabel: string;
  amountMinor: number; entryDate: string; title: string; source: string;
  evidenceId: string | null; categorySource: string;
}
interface Bill {
  id: string; title: string; payee: string | null; categoryLabel: string;
  amountMinor: number; nextDueDate: string; recurrence: string;
  active: boolean; lastPaidDate: string | null;
}
interface Subscription {
  id: string; name: string; amountMinor: number;
  previousAmountMinor: number | null; period: string;
  yearlyCostMinor: number; nextRenewalDate: string; status: string;
}
interface Goal {
  id: string; name: string; kind: string; targetMinor: number;
  currentMinor: number; deadline: string | null;
  progress: { remainingMinor: number; percent: number; monthlyNeededMinor: number | null };
}
interface Debt {
  id: string; name: string; lender: string | null; balanceMinor: number;
  installmentMinor: number; dueDay: number; status: string;
}
interface HouseholdData {
  month: string;
  categories: { id: string; labelPl: string }[];
  summary: {
    incomePlannedMinor: number; incomeActualMinor: number;
    expensePlannedMinor: number; expenseActualMinor: number;
    balanceActualMinor: number; categories: CategoryLine[];
    savingsRatePercent: number | null; fixedExpenseMinor: number;
    variableExpenseMinor: number; fixedSharePercent: number | null;
  };
  entries: Entry[];
  bills: Bill[];
  subscriptions: Subscription[];
  subscriptionsYearlyMinor: number;
  subscriptionAlerts: { subscriptionId: string; name: string; kind: string; detailPl: string }[];
  goals: Goal[];
  emergencyFund: { fundMinor: number; monthsOfExpenses: number | null; notePl: string };
  debts: Debt[];
  debtsTotalBalanceMinor: number;
  debtsMonthlyInstallmentsMinor: number;
  anomalies: { category: string; labelPl: string; detailPl: string }[];
  recommendations: { code: string; titlePl: string; detailPl: string; evidencePl: string }[];
  monthEndForecast: {
    monthEnd: string; startingMinor: number; startingKnown: boolean;
    startingSourcePl: string; baseEndingMinor: number;
    pessimisticEndingMinor: number; firstNegativeDate: string | null;
    flows: { date: string; label: string; amountMinor: number }[];
    notePl: string;
  };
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

/** Parse a Polish amount ("1 000,50") into grosze; NaN when invalid. */
function parseMinor(value: string): number {
  const normalized = value.replace(/[\s ]/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : NaN;
}

export default function HouseholdPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [data, setData] = useState<HouseholdData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const [planForm, setPlanForm] = useState({ category: "food", amount: "" });
  const [entryForm, setEntryForm] = useState({
    kind: "expense", category: "food", amount: "", date: today, title: "",
  });
  const [billForm, setBillForm] = useState({
    title: "", payee: "", category: "utilities", amount: "",
    dueDate: today, recurrence: "monthly",
  });
  const [subForm, setSubForm] = useState({
    name: "", amount: "", period: "monthly", renewalDate: today,
  });
  const [goalForm, setGoalForm] = useState({
    name: "", kind: "savings", target: "", current: "0", deadline: "",
  });
  const [debtForm, setDebtForm] = useState({
    name: "", lender: "", balance: "", installment: "", dueDay: "10",
  });

  const load = useCallback(async (orgId: string, monthValue: string) => {
    setData(await fetchJson<HouseholdData>(
      `/api/household?organizationId=${encodeURIComponent(orgId)}&month=${monthValue}`,
    ));
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const result = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = result.organizations ?? [];
        setOrganizations(orgs);
        const personal = orgs.find((org) => org.kind === "personal") ?? orgs[0];
        const orgId = personal?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId, month);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ph("Brak połączenia z serwerem SALDO."));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await fetchJson("/api/household", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, month, ...body }),
      });
      setNotice(done);
      await load(organizationId, month);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Żądanie nie powiodło się."));
    } finally { setBusy(false); }
  }

  const expenseCategories = (data?.categories ?? []).filter((c) => c.id !== "income");

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Budżet domowy")}>
          <a href="/">{ph("Start")}</a>
          <a href="/command">{ph("Centrum dowodzenia")}</a>
          <a href="/banking">{ph("Bankowość")}</a>
          <a href="/future">Future</a>
          <a href="/briefing">{ph("Briefing")}</a>
        </nav>
      </header>

      <section className="panel">
        <h1>{ph("Budżet domowy PRIVATE")}</h1>
        <HelpLink taskId="household-budget" />
        <p>
          {ph("Plan miesięczny kontra wykonanie z transakcji bankowych i wpisów ręcznych, rachunki cykliczne, subskrypcje z kosztem rocznym, cele oszczędnościowe, fundusz awaryjny i zobowiązania. Dane tylko z Twoich prawdziwych źródeł; prognoza końca miesiąca z Future Engine.")}
        </p>
        <label>
          {ph("Organizacja")}
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              void load(event.target.value, month).catch((caught) =>
                setError(caught instanceof Error ? caught.message : String(caught)),
              );
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </label>
        <label>
          {ph("Miesiąc")}
          <input
            type="month"
            value={month}
            onChange={(event) => {
              setMonth(event.target.value);
              if (organizationId) {
                void load(organizationId, event.target.value).catch((caught) =>
                  setError(caught instanceof Error ? caught.message : String(caught)),
                );
              }
            }}
          />
        </label>
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
        {data ? (
          <>
            <p>
              {ph("Dochody: plan {0}, wykonanie {1}. Wydatki: plan {2}, wykonanie {3}. Saldo miesiąca: {4}.",
                money(data.summary.incomePlannedMinor), money(data.summary.incomeActualMinor),
                money(data.summary.expensePlannedMinor), money(data.summary.expenseActualMinor),
                money(data.summary.balanceActualMinor))}
            </p>
            <p>
              {data.summary.savingsRatePercent !== null
                ? ph("Stopa oszczędzania: {0}%. Wydatki stałe {1}, zmienne {2}.",
                    String(data.summary.savingsRatePercent),
                    money(data.summary.fixedExpenseMinor),
                    money(data.summary.variableExpenseMinor))
                : ph("Stopa oszczędzania: brak dochodów w tym miesiącu, więc SALDO jej nie zgaduje.")}
            </p>
            <p>{data.emergencyFund.notePl}</p>
            <button
              type="button"
              disabled={busy || !organizationId}
              onClick={() => void act({ action: "import-bank" },
                ph("Zaimportowano transakcje bankowe miesiąca do budżetu."))}
            >
              {ph("Importuj transakcje bankowe miesiąca")}
            </button>
          </>
        ) : (
          <p>{ph("Ładowanie budżetu domowego…")}</p>
        )}
      </section>

      {data ? (
        <>
          <section className="panel">
            <h2>{ph("Plan kontra wykonanie")}</h2>
            <table>
              <thead>
                <tr>
                  <th>{ph("Kategoria")}</th>
                  <th>{ph("Plan")}</th>
                  <th>{ph("Wykonanie")}</th>
                  <th>{ph("Odchylenie")}</th>
                  <th>{ph("Wykorzystanie planu")}</th>
                </tr>
              </thead>
              <tbody>
                {data.summary.categories.map((line) => (
                  <tr key={line.category}>
                    <td>{line.labelPl}{line.fixed ? ` (${ph("stałe")})` : ""}</td>
                    <td>{money(line.plannedMinor)}</td>
                    <td>{money(line.actualMinor)}</td>
                    <td>{money(line.varianceMinor)}</td>
                    <td>{line.usedPercent !== null ? `${line.usedPercent}%` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "plan", category: planForm.category,
                  plannedMinor: parseMinor(planForm.amount),
                }, ph("Zapisano plan kategorii."));
              }}
            >
              <label>{ph("Kategoria planu")}
                <select value={planForm.category}
                  onChange={(e) => setPlanForm({ ...planForm, category: e.target.value })}>
                  {(data.categories ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.labelPl}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Kwota planu (zł)")}
                <input required inputMode="decimal" value={planForm.amount}
                  onChange={(e) => setPlanForm({ ...planForm, amount: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Zapisz plan")}</button>
            </form>
          </section>

          <section className="panel">
            <h2>{ph("Wpisy miesiąca")}</h2>
            {data.entries.length === 0 ? (
              <p>{ph("Brak wpisów w tym miesiącu. Dodaj wpis ręczny albo zaimportuj transakcje bankowe.")}</p>
            ) : (
              <ul>
                {data.entries.map((entry) => (
                  <li key={entry.id}>
                    {entry.entryDate} · {entry.title} · {entry.categoryLabel} ·{" "}
                    {entry.kind === "income" ? "+" : "−"}{money(entry.amountMinor)}
                    {entry.source === "bank" ? ` (${ph("bank")})` : ""}
                    {entry.evidenceId ? ` · ${entry.evidenceId}` : ""}
                    {entry.kind === "expense" ? (
                      <label>
                        {ph("Zmień kategorię")}
                        <select
                          value={entry.category}
                          disabled={busy}
                          onChange={(e) => void act(
                            { action: "recategorize", entryId: entry.id, category: e.target.value },
                            ph("Zmieniono kategorię; SALDO zapamięta korektę przy kolejnych importach."),
                          )}
                        >
                          {expenseCategories.map((c) => (
                            <option key={c.id} value={c.id}>{c.labelPl}</option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "entry", kind: entryForm.kind,
                  category: entryForm.category,
                  amountMinor: parseMinor(entryForm.amount),
                  entryDate: entryForm.date, title: entryForm.title,
                }, ph("Dodano wpis do budżetu."));
              }}
            >
              <label>{ph("Rodzaj wpisu")}
                <select value={entryForm.kind}
                  onChange={(e) => setEntryForm({ ...entryForm, kind: e.target.value })}>
                  <option value="expense">{ph("Wydatek")}</option>
                  <option value="income">{ph("Dochód")}</option>
                </select>
              </label>
              <label>{ph("Kategoria")}
                <select value={entryForm.category}
                  onChange={(e) => setEntryForm({ ...entryForm, category: e.target.value })}>
                  {expenseCategories.map((c) => (
                    <option key={c.id} value={c.id}>{c.labelPl}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Kwota (zł)")}
                <input required inputMode="decimal" value={entryForm.amount}
                  onChange={(e) => setEntryForm({ ...entryForm, amount: e.target.value })} />
              </label>
              <label>{ph("Data")}
                <input required type="date" value={entryForm.date}
                  onChange={(e) => setEntryForm({ ...entryForm, date: e.target.value })} />
              </label>
              <label>{ph("Tytuł")}
                <input required value={entryForm.title}
                  onChange={(e) => setEntryForm({ ...entryForm, title: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Dodaj wpis")}</button>
            </form>
          </section>

          <section className="panel">
            <h2>{ph("Rachunki cykliczne")}</h2>
            {data.bills.length === 0 ? (
              <p>{ph("Brak rachunków cyklicznych.")}</p>
            ) : (
              <ul>
                {data.bills.map((bill) => (
                  <li key={bill.id}>
                    {bill.title}{bill.payee ? ` · ${bill.payee}` : ""} · {bill.categoryLabel} ·{" "}
                    {money(bill.amountMinor)} · {ph("termin")} {bill.nextDueDate} · {bill.recurrence}
                    {bill.active ? (
                      <button type="button" disabled={busy}
                        onClick={() => void act(
                          { action: "bill-pay", billId: bill.id, paidDate: today },
                          ph("Oznaczono rachunek jako opłacony i przesunięto termin."),
                        )}>
                        {ph("Opłacony")}
                      </button>
                    ) : ` (${ph("nieaktywny")})`}
                  </li>
                ))}
              </ul>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "bill", title: billForm.title,
                  payee: billForm.payee || null, category: billForm.category,
                  amountMinor: parseMinor(billForm.amount),
                  nextDueDate: billForm.dueDate, recurrence: billForm.recurrence,
                }, ph("Dodano rachunek cykliczny."));
              }}
            >
              <label>{ph("Tytuł rachunku")}
                <input required value={billForm.title}
                  onChange={(e) => setBillForm({ ...billForm, title: e.target.value })} />
              </label>
              <label>{ph("Odbiorca")}
                <input value={billForm.payee}
                  onChange={(e) => setBillForm({ ...billForm, payee: e.target.value })} />
              </label>
              <label>{ph("Kategoria")}
                <select value={billForm.category}
                  onChange={(e) => setBillForm({ ...billForm, category: e.target.value })}>
                  {expenseCategories.map((c) => (
                    <option key={c.id} value={c.id}>{c.labelPl}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Kwota (zł)")}
                <input required inputMode="decimal" value={billForm.amount}
                  onChange={(e) => setBillForm({ ...billForm, amount: e.target.value })} />
              </label>
              <label>{ph("Termin płatności")}
                <input required type="date" value={billForm.dueDate}
                  onChange={(e) => setBillForm({ ...billForm, dueDate: e.target.value })} />
              </label>
              <label>{ph("Cykliczność")}
                <select value={billForm.recurrence}
                  onChange={(e) => setBillForm({ ...billForm, recurrence: e.target.value })}>
                  <option value="monthly">{ph("miesięczna")}</option>
                  <option value="quarterly">{ph("kwartalna")}</option>
                  <option value="yearly">{ph("roczna")}</option>
                </select>
              </label>
              <button type="submit" disabled={busy}>{ph("Dodaj rachunek")}</button>
            </form>
          </section>

          <section className="panel">
            <h2>{ph("Subskrypcje")}</h2>
            <p>{ph("Łączny koszt roczny aktywnych subskrypcji: {0}.",
              money(data.subscriptionsYearlyMinor))}</p>
            {data.subscriptionAlerts.map((alert) => (
              <p key={`${alert.subscriptionId}-${alert.kind}`} role="status">
                {alert.name}: {alert.detailPl}
              </p>
            ))}
            {data.subscriptions.length === 0 ? (
              <p>{ph("Brak subskrypcji w rejestrze.")}</p>
            ) : (
              <ul>
                {data.subscriptions.map((sub) => (
                  <li key={sub.id}>
                    {sub.name} · {money(sub.amountMinor)} / {sub.period} ·{" "}
                    {ph("rocznie")} {money(sub.yearlyCostMinor)} · {ph("odnowienie")}{" "}
                    {sub.nextRenewalDate} · {sub.status}
                    {sub.status === "active" ? (
                      <button type="button" disabled={busy}
                        onClick={() => void act(
                          { action: "subscription-cancel", subscriptionId: sub.id },
                          ph("Anulowano subskrypcję w rejestrze."),
                        )}>
                        {ph("Anuluj")}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "subscription", name: subForm.name,
                  amountMinor: parseMinor(subForm.amount), period: subForm.period,
                  nextRenewalDate: subForm.renewalDate,
                }, ph("Dodano subskrypcję."));
              }}
            >
              <label>{ph("Nazwa subskrypcji")}
                <input required value={subForm.name}
                  onChange={(e) => setSubForm({ ...subForm, name: e.target.value })} />
              </label>
              <label>{ph("Kwota (zł)")}
                <input required inputMode="decimal" value={subForm.amount}
                  onChange={(e) => setSubForm({ ...subForm, amount: e.target.value })} />
              </label>
              <label>{ph("Okres")}
                <select value={subForm.period}
                  onChange={(e) => setSubForm({ ...subForm, period: e.target.value })}>
                  <option value="monthly">{ph("miesięczna")}</option>
                  <option value="yearly">{ph("roczna")}</option>
                </select>
              </label>
              <label>{ph("Data odnowienia")}
                <input required type="date" value={subForm.renewalDate}
                  onChange={(e) => setSubForm({ ...subForm, renewalDate: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Dodaj subskrypcję")}</button>
            </form>
          </section>

          <section className="panel">
            <h2>{ph("Cele oszczędnościowe i fundusz awaryjny")}</h2>
            {data.goals.length === 0 ? (
              <p>{ph("Brak celów oszczędnościowych.")}</p>
            ) : (
              <ul>
                {data.goals.map((goal) => (
                  <li key={goal.id}>
                    {goal.name} ({goal.kind}) · {money(goal.currentMinor)} /{" "}
                    {money(goal.targetMinor)} · {goal.progress.percent}% ·{" "}
                    {ph("pozostało")} {money(goal.progress.remainingMinor)}
                    {goal.progress.monthlyNeededMinor !== null
                      ? ` · ${ph("miesięcznie potrzeba")} ${money(goal.progress.monthlyNeededMinor)}`
                      : ""}
                    <button type="button" disabled={busy}
                      onClick={() => void act(
                        { action: "goal-contribute", goalId: goal.id, amountMinor: 100_00 },
                        ph("Dodano wpłatę 100 zł na cel."),
                      )}>
                      {ph("Wpłać 100 zł")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "goal", name: goalForm.name, kind: goalForm.kind,
                  targetMinor: parseMinor(goalForm.target),
                  currentMinor: parseMinor(goalForm.current || "0"),
                  deadline: goalForm.deadline || null,
                }, ph("Dodano cel oszczędnościowy."));
              }}
            >
              <label>{ph("Nazwa celu")}
                <input required value={goalForm.name}
                  onChange={(e) => setGoalForm({ ...goalForm, name: e.target.value })} />
              </label>
              <label>{ph("Rodzaj celu")}
                <select value={goalForm.kind}
                  onChange={(e) => setGoalForm({ ...goalForm, kind: e.target.value })}>
                  <option value="savings">{ph("oszczędnościowy")}</option>
                  <option value="emergency">{ph("fundusz awaryjny")}</option>
                </select>
              </label>
              <label>{ph("Kwota docelowa (zł)")}
                <input required inputMode="decimal" value={goalForm.target}
                  onChange={(e) => setGoalForm({ ...goalForm, target: e.target.value })} />
              </label>
              <label>{ph("Stan obecny (zł)")}
                <input inputMode="decimal" value={goalForm.current}
                  onChange={(e) => setGoalForm({ ...goalForm, current: e.target.value })} />
              </label>
              <label>{ph("Termin celu")}
                <input type="date" value={goalForm.deadline}
                  onChange={(e) => setGoalForm({ ...goalForm, deadline: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Dodaj cel")}</button>
            </form>
          </section>

          <section className="panel">
            <h2>{ph("Zobowiązania kredytowe")}</h2>
            <p>{ph("Saldo zobowiązań: {0}. Raty miesięczne razem: {1}.",
              money(data.debtsTotalBalanceMinor),
              money(data.debtsMonthlyInstallmentsMinor))}</p>
            {data.debts.length === 0 ? (
              <p>{ph("Brak zobowiązań kredytowych.")}</p>
            ) : (
              <ul>
                {data.debts.map((debt) => (
                  <li key={debt.id}>
                    {debt.name}{debt.lender ? ` · ${debt.lender}` : ""} ·{" "}
                    {ph("saldo")} {money(debt.balanceMinor)} · {ph("rata")}{" "}
                    {money(debt.installmentMinor)} · {ph("dzień")} {debt.dueDay} · {debt.status}
                    {debt.status === "active" ? (
                      <button type="button" disabled={busy}
                        onClick={() => void act(
                          { action: "debt-pay", debtId: debt.id, paidDate: today },
                          ph("Zaksięgowano ratę i obniżono saldo zobowiązania."),
                        )}>
                        {ph("Opłać ratę")}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void act({
                  action: "debt", name: debtForm.name,
                  lender: debtForm.lender || null,
                  balanceMinor: parseMinor(debtForm.balance),
                  installmentMinor: parseMinor(debtForm.installment),
                  dueDay: Number(debtForm.dueDay),
                }, ph("Dodano zobowiązanie."));
              }}
            >
              <label>{ph("Nazwa zobowiązania")}
                <input required value={debtForm.name}
                  onChange={(e) => setDebtForm({ ...debtForm, name: e.target.value })} />
              </label>
              <label>{ph("Kredytodawca")}
                <input value={debtForm.lender}
                  onChange={(e) => setDebtForm({ ...debtForm, lender: e.target.value })} />
              </label>
              <label>{ph("Saldo (zł)")}
                <input required inputMode="decimal" value={debtForm.balance}
                  onChange={(e) => setDebtForm({ ...debtForm, balance: e.target.value })} />
              </label>
              <label>{ph("Rata miesięczna (zł)")}
                <input required inputMode="decimal" value={debtForm.installment}
                  onChange={(e) => setDebtForm({ ...debtForm, installment: e.target.value })} />
              </label>
              <label>{ph("Dzień raty")}
                <input required type="number" min="1" max="28" value={debtForm.dueDay}
                  onChange={(e) => setDebtForm({ ...debtForm, dueDay: e.target.value })} />
              </label>
              <button type="submit" disabled={busy}>{ph("Dodaj zobowiązanie")}</button>
            </form>
          </section>

          <section className="panel">
            <h2>{ph("Prognoza końca miesiąca i rekomendacje")}</h2>
            <p>{data.monthEndForecast.startingSourcePl}</p>
            <p>
              {ph("Saldo startowe {0}; prognoza na {1}: scenariusz bazowy {2}, pesymistyczny {3}.",
                money(data.monthEndForecast.startingMinor),
                data.monthEndForecast.monthEnd,
                money(data.monthEndForecast.baseEndingMinor),
                money(data.monthEndForecast.pessimisticEndingMinor))}
            </p>
            {data.monthEndForecast.firstNegativeDate ? (
              <p role="alert">
                {ph("Saldo spadnie poniżej zera: {0}.",
                  data.monthEndForecast.firstNegativeDate)}
              </p>
            ) : null}
            <ul>
              {data.monthEndForecast.flows.map((flow, index) => (
                <li key={`${flow.date}-${index}`}>
                  {flow.date} · {flow.label} · {money(flow.amountMinor)}
                </li>
              ))}
            </ul>
            <p>{data.monthEndForecast.notePl}</p>
            {data.anomalies.map((anomaly) => (
              <p key={anomaly.category}>{anomaly.detailPl}</p>
            ))}
            {data.recommendations.length === 0 ? (
              <p>{ph("Brak rekomendacji — budżet nie wykazuje problemów w danych tego miesiąca.")}</p>
            ) : (
              <ul>
                {data.recommendations.map((rec) => (
                  <li key={rec.code}>
                    <strong>{rec.titlePl}</strong> {rec.detailPl} {rec.evidencePl}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </main>
  );
}
