"use client";

import HelpLink from "@/app/HelpLink";
import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Profitability {
  revenueMinor: number; unbilledMinor: number; timeCostMinor: number;
  directCostMinor: number; totalCostMinor: number; marginMinor: number;
  marginPercent: number | null; billableMinutes: number;
  nonBillableMinutes: number; totalMinutes: number;
  billableSharePercent: number | null;
}
interface Budget {
  budgetMinutes: number | null; usedMinutes: number;
  usedMinutesPercent: number | null; budgetCostMinor: number | null;
  usedCostMinor: number; usedCostPercent: number | null; alert: string;
}
interface Project {
  id: string; name: string; code: string | null;
  counterpartyId: string | null; counterpartyName: string | null;
  costCenterId: string | null; costCenterName: string | null;
  grantProjectId: string | null; grantProjectName: string | null;
  status: string; startDate: string | null; endDate: string | null;
  budgetMinutes: number | null; budgetCostMinor: number | null;
  defaultBillableRateMinor: number | null; defaultCostRateMinor: number | null;
  profitability: Profitability; budget: Budget;
}
interface Milestone { id: string; name: string; dueDate: string | null; status: string }
interface Task {
  id: string; title: string; status: string; assigneeName: string | null;
  dueDate: string | null; estimateMinutes: number | null;
}
interface Rate {
  id: string; employeeId: string | null; employeeName: string | null;
  billableRateMinor: number; costRateMinor: number;
}
interface TimeEntry {
  id: string; entryDate: string; minutes: number; billable: boolean;
  employeeName: string | null; amountMinor: number | null;
  costMinor: number | null; status: string; invoiceId: string | null;
  timerStartedAt: string | null; note: string | null;
}
interface CostEntry {
  id: string; kind: string; entryDate: string; amountMinor: number; title: string;
}
interface Detail {
  projectId: string; milestones: Milestone[]; tasks: Task[];
  rates: Rate[]; timeEntries: TimeEntry[]; costs: CostEntry[];
}
interface RegisterEmployee {
  employeeId: string; employeeName: string; totalMinutes: number;
  overtimeMinutes: number; absenceDays: number;
  days: { date: string; workedMinutes: number; overtimeMinutes: number; absenceKind: string | null }[];
}
interface ProjectsData {
  projects: Project[];
  detail: Detail | null;
  alerts: { projectId: string; projectName: string; alert: string }[];
  negativeMargin: { projectId: string; projectName: string; marginMinor: number }[];
  register: { month: string; employees: RegisterEmployee[] };
  employees: { id: string; name: string }[];
  counterparties: { id: string; name: string }[];
  costCenters: { id: string; code: string; name: string }[];
  grantProjects: { id: string; name: string }[];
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

function hours(minutes: number): string {
  return ph("{0} godz.", (minutes / 60).toFixed(1));
}

function parseMinor(value: string): number {
  const normalized = value.replace(/[\s ]/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
}

export default function ProjectsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<ProjectsData | null>(null);
  const [projectId, setProjectId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const [counterpartyId, setCounterpartyId] = useState("");
  const [budgetHours, setBudgetHours] = useState("");
  const [budgetCost, setBudgetCost] = useState("");
  const [rateBillable, setRateBillable] = useState("");
  const [rateCost, setRateCost] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [timeMinutes, setTimeMinutes] = useState("");
  const [timeEmployee, setTimeEmployee] = useState("");
  const [timeBillable, setTimeBillable] = useState(true);
  const [costTitle, setCostTitle] = useState("");
  const [costAmount, setCostAmount] = useState("");

  const load = useCallback(async (orgId: string, projId: string) => {
    const query = projId ? `&projectId=${projId}` : "";
    const result = await fetchJson<ProjectsData>(
      `/api/projects?organizationId=${orgId}${query}`);
    setData(result);
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then((result) => {
        setOrganizations(result.organizations);
        if (result.organizations[0]) {
          setOrganizationId(result.organizations[0].id);
        }
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!organizationId) return;
    load(organizationId, projectId).catch((e: Error) => setError(e.message));
  }, [organizationId, projectId, load]);

  const post = useCallback(async (payload: Record<string, unknown>) => {
    setError("");
    setNotice("");
    try {
      const result = await fetchJson<Record<string, unknown>>("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...payload }),
      });
      await load(organizationId, projectId);
      return result;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }, [organizationId, projectId, load]);

  const selected = data?.projects.find((p) => p.id === (projectId || data.projects[0]?.id));

  return (
    <main id="main" tabIndex={-1} className="shell">
      <h1>{ph("Projekty i czas pracy")}</h1>
        <HelpLink taskId="projects-time" />
      <label>
        {ph("Organizacja")}
        <select value={organizationId} onChange={(e) => setOrganizationId(e.target.value)}>
          {organizations.map((org) => (
            <option key={org.id} value={org.id}>{org.legalName}</option>
          ))}
        </select>
      </label>
      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p>{notice}</p> : null}

      <section aria-label={ph("Nowy projekt")}>
        <h2>{ph("Nowy projekt")}</h2>
        <label>
          {ph("Nazwa projektu")}
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          {ph("Klient (kontrahent)")}
          <select value={counterpartyId} onChange={(e) => setCounterpartyId(e.target.value)}>
            <option value="">{ph("Projekt wewnętrzny")}</option>
            {data?.counterparties.map((cp) => (
              <option key={cp.id} value={cp.id}>{cp.name}</option>
            ))}
          </select>
        </label>
        <label>
          {ph("Budżet godzin")}
          <input value={budgetHours} onChange={(e) => setBudgetHours(e.target.value)} inputMode="decimal" />
        </label>
        <label>
          {ph("Budżet kosztów (zł)")}
          <input value={budgetCost} onChange={(e) => setBudgetCost(e.target.value)} inputMode="decimal" />
        </label>
        <button type="button" onClick={async () => {
          const result = await post({
            action: "project", name, counterpartyId: counterpartyId || null,
            budgetMinutes: budgetHours ? Math.round(Number(budgetHours.replace(",", ".")) * 60) : null,
            budgetCostMinor: budgetCost ? parseMinor(budgetCost) : null,
            status: "active",
          });
          if (result) { setName(""); setNotice(ph("Projekt utworzony.")); }
        }}>
          {ph("Utwórz projekt")}
        </button>
      </section>

      <section aria-label={ph("Projekty")}>
        <h2>{ph("Projekty")}</h2>
        {data && data.projects.length === 0 ? <p>{ph("Brak projektów.")}</p> : null}
        <ul>
          {data?.projects.map((project) => (
            <li key={project.id}>
              <button type="button" onClick={() => setProjectId(project.id)}>
                {project.name}
              </button>
              {" — "}{project.counterpartyName ?? ph("Projekt wewnętrzny")}
              {" — "}{ph("Przychód")}: {money(project.profitability.revenueMinor)}
              {", "}{ph("Koszty")}: {money(project.profitability.totalCostMinor)}
              {", "}{ph("Marża")}: {money(project.profitability.marginMinor)}
              {project.profitability.marginPercent !== null
                ? ` (${project.profitability.marginPercent}%)` : ""}
              {", "}{ph("Czas")}: {hours(project.profitability.totalMinutes)}
              {project.budget.alert !== "none"
                ? ` — ${ph("Alert budżetu")}: ${project.budget.alert}` : ""}
            </li>
          ))}
        </ul>
      </section>

      {selected && data?.detail ? (
        <section aria-label={ph("Szczegóły projektu")}>
          <h2>{ph("Szczegóły projektu")}: {selected.name}</h2>
          <p>
            {ph("Czas fakturowalny")}: {hours(selected.profitability.billableMinutes)}
            {", "}{ph("Czas niefakturowalny")}: {hours(selected.profitability.nonBillableMinutes)}
            {", "}{ph("Do zafakturowania")}: {money(selected.profitability.unbilledMinor)}
          </p>

          <h3>{ph("Zadania")}</h3>
          <ul>
            {data.detail.tasks.map((task) => (
              <li key={task.id}>
                {task.title} — {task.status}
                {task.assigneeName ? ` — ${task.assigneeName}` : ""}
                {task.dueDate ? ` — ${task.dueDate}` : ""}
                <button type="button" onClick={() => post({
                  action: "task-status", taskId: task.id, status: "done",
                })}>
                  {ph("Oznacz jako ukończone")}
                </button>
              </li>
            ))}
          </ul>
          <label>
            {ph("Tytuł zadania")}
            <input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} />
          </label>
          <button type="button" onClick={async () => {
            const result = await post({
              action: "task", projectId: selected.id, title: taskTitle,
            });
            if (result) setTaskTitle("");
          }}>
            {ph("Dodaj zadanie")}
          </button>

          <h3>{ph("Stawki godzinowe (zł/godz.)")}</h3>
          <ul>
            {data.detail.rates.map((rate) => (
              <li key={rate.id}>
                {rate.employeeName ?? ph("Stawka projektowa")}
                {": "}{money(rate.billableRateMinor)} / {money(rate.costRateMinor)}
              </li>
            ))}
          </ul>
          <label>
            {ph("Stawka fakturowalna")}
            <input value={rateBillable} onChange={(e) => setRateBillable(e.target.value)} inputMode="decimal" />
          </label>
          <label>
            {ph("Stawka kosztowa")}
            <input value={rateCost} onChange={(e) => setRateCost(e.target.value)} inputMode="decimal" />
          </label>
          <button type="button" onClick={() => post({
            action: "rate", projectId: selected.id,
            billableRateMinor: parseMinor(rateBillable),
            costRateMinor: parseMinor(rateCost),
          })}>
            {ph("Zapisz stawkę projektową")}
          </button>

          <h3>{ph("Czas pracy")}</h3>
          <ul>
            {data.detail.timeEntries.map((entry) => (
              <li key={entry.id}>
                {entry.entryDate} — {hours(entry.minutes)}
                {entry.employeeName ? ` — ${entry.employeeName}` : ""}
                {" — "}{entry.billable ? ph("Fakturowalny") : ph("Niefakturowalny")}
                {" — "}{entry.status}
                {entry.amountMinor !== null ? ` — ${money(entry.amountMinor)}` : ""}
                {entry.invoiceId ? ` — ${ph("Na fakturze")}` : ""}
                {entry.status === "draft" ? (
                  <button type="button" onClick={() => post({
                    action: "time-submit", entryId: entry.id,
                  })}>
                    {ph("Zgłoś do zatwierdzenia")}
                  </button>
                ) : null}
                {entry.status === "submitted" ? (
                  <button type="button" onClick={() => post({
                    action: "time-approve", entryId: entry.id,
                  })}>
                    {ph("Zatwierdź czas")}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          <label>
            {ph("Minuty")}
            <input value={timeMinutes} onChange={(e) => setTimeMinutes(e.target.value)} inputMode="numeric" />
          </label>
          <label>
            {ph("Pracownik")}
            <select value={timeEmployee} onChange={(e) => setTimeEmployee(e.target.value)}>
              <option value="">—</option>
              {data.employees.map((employee) => (
                <option key={employee.id} value={employee.id}>{employee.name}</option>
              ))}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={timeBillable}
              onChange={(e) => setTimeBillable(e.target.checked)} />
            {ph("Fakturowalny")}
          </label>
          <button type="button" onClick={async () => {
            const result = await post({
              action: "time", projectId: selected.id,
              employeeId: timeEmployee || null,
              minutes: Number(timeMinutes) || 0, billable: timeBillable,
            });
            if (result) setTimeMinutes("");
          }}>
            {ph("Dodaj czas")}
          </button>
          <button type="button" onClick={() => post({
            action: "timer-start", projectId: selected.id,
            employeeId: timeEmployee || null, billable: timeBillable,
          })}>
            {ph("Start timera")}
          </button>
          <button type="button" onClick={async () => {
            const result = await post({
              action: "bill-time", projectId: selected.id,
            });
            if (result) {
              setNotice(ph("Wystawiono fakturę za zatwierdzony czas."));
            }
          }}>
            {ph("Zafakturuj zatwierdzony czas")}
          </button>

          <h3>{ph("Koszty i przychody projektu")}</h3>
          <ul>
            {data.detail.costs.map((cost) => (
              <li key={cost.id}>
                {cost.entryDate} — {cost.title} — {money(cost.amountMinor)}
                {" — "}{cost.kind}
              </li>
            ))}
          </ul>
          <label>
            {ph("Tytuł wpisu")}
            <input value={costTitle} onChange={(e) => setCostTitle(e.target.value)} />
          </label>
          <label>
            {ph("Kwota (zł)")}
            <input value={costAmount} onChange={(e) => setCostAmount(e.target.value)} inputMode="decimal" />
          </label>
          <button type="button" onClick={async () => {
            const result = await post({
              action: "cost", projectId: selected.id, kind: "cost",
              title: costTitle, amountMinor: parseMinor(costAmount),
            });
            if (result) { setCostTitle(""); setCostAmount(""); }
          }}>
            {ph("Dodaj koszt bezpośredni")}
          </button>
        </section>
      ) : null}

      <section aria-label={ph("Ewidencja czasu pracy")}>
        <h2>{ph("Ewidencja czasu pracy")}</h2>
        {data?.register.employees.length === 0
          ? <p>{ph("Brak wpisów w ewidencji za ten miesiąc.")}</p> : null}
        <ul>
          {data?.register.employees.map((employee) => (
            <li key={employee.employeeId}>
              {employee.employeeName}
              {": "}{hours(employee.totalMinutes)}
              {", "}{ph("w tym nadgodziny (ponad 8 godz. dziennie)")}: {hours(employee.overtimeMinutes)}
              {", "}{ph("dni z nieobecnością")}: {employee.absenceDays}
            </li>
          ))}
        </ul>
      </section>

      {data?.notesPl.map((note) => <p key={note}>{note}</p>)}
    </main>
  );
}
