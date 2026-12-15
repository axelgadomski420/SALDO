"use client";

import HelpLink from "@/app/HelpLink";
import PfronSection from "@/app/payroll/PfronSection";
import ShowMore from "@/app/ShowMore";
import { ph } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface Employee {
  id: string; firstName: string; lastName: string; peselMasked: string;
  birthDate: string | null; ibanMasked: string | null; status: string;
}
interface Contract {
  id: string; employeeId: string; employeeName: string; kind: string;
  position: string | null; grossMinor: number; startDate: string;
  endDate: string | null; status: string;
}
interface RunItem {
  id: string; employeeName: string; contractKind: string;
  result: {
    grossMinor: number; netMinor: number; zusTotalMinor: number;
    pitAdvanceMinor: number; employerCostMinor: number;
    employee: { socialTotalMinor: number; healthMinor: number };
    warnings: string[];
  };
}
interface Run {
  id: string; period: string; status: string; paymentDate: string;
  grossTotalMinor: number; netTotalMinor: number; zusTotalMinor: number;
  pitTotalMinor: number; employerCostTotalMinor: number;
  proposalId: string | null; items: RunItem[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
const zlToMinor = (value: string): number =>
  Math.round(Number(value.replace(",", ".")) * 100) || 0;
const money = (minor: number) => formatMoney({ minor, currency: "PLN" });

export default function PayrollPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [emp, setEmp] = useState({ firstName: "", lastName: "", pesel: "", iban: "", email: "" });
  const [contract, setContract] = useState({
    employeeId: "", kind: "employment", position: "", gross: "",
    startDate: "", endDate: "", pit2: "30000", kupKind: "standard",
    youthExemption: false, studentUnder26: false, otherTitleMinimum: false,
    voluntarySickness: false, creativeKup50: false, ppk: false,
  });
  const [absence, setAbsence] = useState({
    employeeId: "", kind: "vacation", startDate: "", endDate: "", days: "",
  });

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await fetchJson<{ employees: Employee[]; contracts: Contract[] }>(
      `/api/payroll?organizationId=${orgId}`,
    );
    setEmployees(data.employees);
    setContracts(data.contracts);
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then((data) => {
        setOrganizations(data.organizations);
        if (data.organizations[0]) setOrganizationId(data.organizations[0].id);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    load(organizationId).catch((e: Error) => setError(e.message));
  }, [organizationId, load]);

  const post = async (body: Record<string, unknown>, success: string) => {
    setError(""); setMessage("");
    try {
      const data = await fetchJson<{ run?: Run }>("/api/payroll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      if (data.run) setRun(data.run);
      setMessage(success);
      await load(organizationId);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const loadRun = async () => {
    setError("");
    try {
      const data = await fetchJson<{ run: Run | null }>(
        `/api/payroll?organizationId=${organizationId}&period=${period}`,
      );
      setRun(data.run);
      if (!data.run) setMessage(ph("Brak listy płac za ten okres — wygeneruj ją."));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links">
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/accounting">{ph("Księgowość")}</Link>
          <Link href="/taxes">{ph("Podatki")}</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
        </nav>
      </header>
      <section className="hero">
        <p className="eyebrow">{ph("SALDO HR / PAYROLL")}</p>
        <h1>{ph("Kadry i płace")}</h1>
        <HelpLink taskId="payroll-basics" />
        <p className="lede">
          {ph("Pracownicy i listy płac w jednym miejscu. SALDO samo liczy składki i podatki oraz przygotowuje dane do deklaracji.")}
        </p>
      </section>
      {error ? <p className="error" role="alert">{error}</p> : null}
      {message ? <p className="notice" role="status">{message}</p> : null}

      <section className="panel">
        <label>
          {ph("Organizacja")}
          <select value={organizationId} onChange={(e) => setOrganizationId(e.target.value)}>
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </label>
      </section>

      <section className="panel">
        <h2>{ph("Pracownicy")}</h2>
        {employees.length === 0 ? <p>{ph("Brak pracowników. Dodaj pierwszą osobę poniżej.")}</p> : (
          <table>
            <thead><tr>
              <th>{ph("Pracownik")}</th><th>PESEL</th><th>IBAN</th><th>{ph("Status")}</th>
            </tr></thead>
            <tbody>
              {employees.map((employee) => (
                <tr key={employee.id}>
                  <td>{employee.firstName} {employee.lastName}</td>
                  <td>{employee.peselMasked}</td>
                  <td>{employee.ibanMasked ?? "—"}</td>
                  <td>{employee.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <ShowMore prefKey="payroll.employee-form" organizationId={organizationId} label={ph("Dodaj pracownika")}>
        <form onSubmit={(e) => {
          e.preventDefault();
          void post({ action: "create-employee", ...emp, iban: emp.iban || null, email: emp.email || null },
            ph("Pracownik dodany; PESEL i IBAN zapisane szyfrowane."));
        }}>
          <label>{ph("Imię")}<input required value={emp.firstName}
            onChange={(e) => setEmp({ ...emp, firstName: e.target.value })} /></label>
          <label>{ph("Nazwisko")}<input required value={emp.lastName}
            onChange={(e) => setEmp({ ...emp, lastName: e.target.value })} /></label>
          <label>PESEL<input required inputMode="numeric" value={emp.pesel}
            onChange={(e) => setEmp({ ...emp, pesel: e.target.value })} /></label>
          <label>{ph("Rachunek IBAN (opcjonalnie)")}<input value={emp.iban}
            onChange={(e) => setEmp({ ...emp, iban: e.target.value })} /></label>
          <label>E-mail<input type="email" value={emp.email}
            onChange={(e) => setEmp({ ...emp, email: e.target.value })} /></label>
          <button type="submit">{ph("Dodaj pracownika")}</button>
        </form>
        </ShowMore>
      </section>

      <section className="panel">
        <h2>{ph("Umowy")}</h2>
        {contracts.length === 0 ? <p>{ph("Brak umów.")}</p> : (
          <table>
            <thead><tr>
              <th>{ph("Pracownik")}</th><th>{ph("Rodzaj umowy")}</th>
              <th>{ph("Stanowisko")}</th><th>{ph("Brutto")}</th><th>{ph("Od")}</th><th>{ph("Do")}</th>
            </tr></thead>
            <tbody>
              {contracts.map((c) => (
                <tr key={c.id}>
                  <td>{c.employeeName}</td><td>{c.kind}</td><td>{c.position ?? "—"}</td>
                  <td>{money(c.grossMinor)}</td><td>{c.startDate}</td><td>{c.endDate ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <ShowMore prefKey="payroll.contract-form" organizationId={organizationId} label={ph("Dodaj umowę")}>
        <form onSubmit={(e) => {
          e.preventDefault();
          void post({
            action: "create-contract",
            employeeId: contract.employeeId || employees[0]?.id,
            kind: contract.kind, position: contract.position || null,
            grossMinor: zlToMinor(contract.gross),
            startDate: contract.startDate, endDate: contract.endDate || null,
            pit2ReductionMinor: Number(contract.pit2), kupKind: contract.kupKind,
            youthExemption: contract.youthExemption,
            studentUnder26: contract.studentUnder26,
            otherTitleMinimum: contract.otherTitleMinimum,
            voluntarySickness: contract.voluntarySickness,
            creativeKup50: contract.creativeKup50,
            ppkEmployeeBps: contract.ppk ? 200 : 0,
            ppkEmployerBps: contract.ppk ? 150 : 0,
          }, ph("Umowa dodana. Umowy B2B są jawnie poza listą płac."));
        }}>
          <label>{ph("Pracownik")}
            <select value={contract.employeeId}
              onChange={(e) => setContract({ ...contract, employeeId: e.target.value })}>
              <option value="">{ph("Wybierz pracownika")}</option>
              {employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.firstName} {employee.lastName}
                </option>
              ))}
            </select>
          </label>
          <label>{ph("Rodzaj umowy")}
            <select value={contract.kind}
              onChange={(e) => setContract({ ...contract, kind: e.target.value })}>
              <option value="employment">{ph("Umowa o pracę")}</option>
              <option value="mandate">{ph("Umowa zlecenia")}</option>
              <option value="specific-work">{ph("Umowa o dzieło")}</option>
              <option value="b2b">B2B</option>
            </select>
          </label>
          <label>{ph("Stanowisko")}<input value={contract.position}
            onChange={(e) => setContract({ ...contract, position: e.target.value })} /></label>
          <label>{ph("Wynagrodzenie brutto (zł)")}<input required inputMode="decimal" value={contract.gross}
            onChange={(e) => setContract({ ...contract, gross: e.target.value })} /></label>
          <label>{ph("Data rozpoczęcia")}<input required type="date" value={contract.startDate}
            onChange={(e) => setContract({ ...contract, startDate: e.target.value })} /></label>
          <label>{ph("Data zakończenia (opcjonalnie)")}<input type="date" value={contract.endDate}
            onChange={(e) => setContract({ ...contract, endDate: e.target.value })} /></label>
          <label>PIT-2
            <select value={contract.pit2}
              onChange={(e) => setContract({ ...contract, pit2: e.target.value })}>
              <option value="30000">{ph("300 zł")}</option>
              <option value="15000">{ph("150 zł")}</option>
              <option value="10000">{ph("100 zł")}</option>
              <option value="0">{ph("0 zł")}</option>
            </select>
          </label>
          <label>{ph("Koszty uzyskania")}
            <select value={contract.kupKind}
              onChange={(e) => setContract({ ...contract, kupKind: e.target.value })}>
              <option value="standard">{ph("250 zł")}</option>
              <option value="commuter">{ph("300 zł (dojazd)")}</option>
              <option value="none">{ph("0 zł")}</option>
            </select>
          </label>
          {([
            ["youthExemption", ph("Ulga dla młodych do 26 lat")],
            ["studentUnder26", ph("Student/uczeń do 26 lat (zlecenie bez składek)")],
            ["otherTitleMinimum", ph("Inny tytuł co najmniej płaca minimalna (zlecenie: tylko zdrowotna)")],
            ["voluntarySickness", ph("Dobrowolna składka chorobowa (zlecenie)")],
            ["creativeKup50", ph("Koszty autorskie 50%")],
            ["ppk", ph("PPK: pracownik 2%, pracodawca 1,5%")],
          ] as const).map(([field, label]) => (
            <label key={field}>
              <input type="checkbox" checked={contract[field]}
                onChange={(e) => setContract({ ...contract, [field]: e.target.checked })} />
              {label}
            </label>
          ))}
          <button type="submit">{ph("Dodaj umowę")}</button>
        </form>
        </ShowMore>
      </section>

      <ShowMore prefKey="payroll.absences" organizationId={organizationId} label={ph("Nieobecności")}>
      <section className="panel">
        <h2>{ph("Nieobecności")}</h2>
        <p>{ph("Model uproszczony: urlop płatny bez wpływu na płacę, nieobecność bezpłatna obniża brutto proporcjonalnie, chorobowe 80% podstawy dzielonej przez 30. Bez pełnej ewidencji czasu pracy i zasiłków ZUS.")}</p>
        <form onSubmit={(e) => {
          e.preventDefault();
          void post({
            action: "add-absence",
            employeeId: absence.employeeId || employees[0]?.id,
            kind: absence.kind, startDate: absence.startDate,
            endDate: absence.endDate, days: Number(absence.days) || 0,
          }, ph("Nieobecność zapisana."));
        }}>
          <label>{ph("Pracownik")}
            <select value={absence.employeeId}
              onChange={(e) => setAbsence({ ...absence, employeeId: e.target.value })}>
              <option value="">{ph("Wybierz pracownika")}</option>
              {employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.firstName} {employee.lastName}
                </option>
              ))}
            </select>
          </label>
          <label>{ph("Rodzaj nieobecności")}
            <select value={absence.kind}
              onChange={(e) => setAbsence({ ...absence, kind: e.target.value })}>
              <option value="vacation">{ph("Urlop")}</option>
              <option value="sick">{ph("Chorobowe")}</option>
              <option value="unpaid">{ph("Bezpłatna")}</option>
              <option value="other">{ph("Inna")}</option>
            </select>
          </label>
          <label>{ph("Od")}<input required type="date" value={absence.startDate}
            onChange={(e) => setAbsence({ ...absence, startDate: e.target.value })} /></label>
          <label>{ph("Do")}<input required type="date" value={absence.endDate}
            onChange={(e) => setAbsence({ ...absence, endDate: e.target.value })} /></label>
          <label>{ph("Dni")}<input required inputMode="numeric" value={absence.days}
            onChange={(e) => setAbsence({ ...absence, days: e.target.value })} /></label>
          <button type="submit">{ph("Zapisz nieobecność")}</button>
        </form>
      </section>
      </ShowMore>

      <section className="panel">
        <h2>{ph("Lista płac")}</h2>
        <label>{ph("Okres (RRRR-MM)")}<input value={period}
          onChange={(e) => setPeriod(e.target.value)} /></label>
        <button type="button" onClick={() => void loadRun()}>{ph("Wczytaj listę")}</button>
        <button type="button" onClick={() => void post(
          { action: "generate-run", period },
          ph("Lista płac wygenerowana jako szkic."),
        )}>{ph("Generuj listę płac")}</button>
        {run ? (
          <>
            <p>
              {run.period} · {run.status} · {ph("wypłata")} {run.paymentDate} ·{" "}
              {ph("brutto")} {money(run.grossTotalMinor)} · {ph("netto")} {money(run.netTotalMinor)} ·{" "}
              ZUS {money(run.zusTotalMinor)} {ph("· PIT")} {money(run.pitTotalMinor)} ·{" "}
              {ph("koszt pracodawcy")} {money(run.employerCostTotalMinor)}
            </p>
            <table>
              <thead><tr>
                <th>{ph("Pracownik")}</th><th>{ph("Brutto")}</th><th>{ph("Składki społeczne")}</th>
                <th>{ph("Zdrowotna")}</th><th>PIT</th><th>{ph("Netto")}</th>
                <th>{ph("Koszt pracodawcy")}</th><th>{ph("Pasek")}</th>
              </tr></thead>
              <tbody>
                {run.items.map((item) => (
                  <tr key={item.id}>
                    <td>{item.employeeName}</td>
                    <td>{money(item.result.grossMinor)}</td>
                    <td>{money(item.result.employee.socialTotalMinor)}</td>
                    <td>{money(item.result.employee.healthMinor)}</td>
                    <td>{money(item.result.pitAdvanceMinor)}</td>
                    <td>{money(item.result.netMinor)}</td>
                    <td>{money(item.result.employerCostMinor)}</td>
                    <td>
                      <a href={`/api/payroll?organizationId=${organizationId}&period=${run.period}&payslip=${item.id}`}
                        target="_blank" rel="noreferrer">{ph("Pasek płac")}</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {run.items.flatMap((item) => item.result.warnings).map((warning, i) => (
              <p key={i} className="notice">{warning}</p>
            ))}
            {run.status === "draft" ? (
              <button type="button" onClick={() => void post(
                { action: "approve-run", period: run.period },
                ph("Lista płac zatwierdzona; propozycja dekretacji utworzona w księgowości."),
              )}>{ph("Zatwierdź listę płac")}</button>
            ) : null}
            {run.status === "approved" ? (
              <button type="button" onClick={() => void post(
                { action: "mark-paid", period: run.period },
                ph("Lista płac oznaczona jako wypłacona."),
              )}>{ph("Oznacz jako wypłaconą")}</button>
            ) : null}
          </>
        ) : null}
      </section>

      <PfronSection
        organizationId={organizationId}
        employees={employees}
        period={period}
      />

      <ShowMore prefKey="payroll.declarations" organizationId={organizationId} label={ph("Zestawienia do deklaracji")}>
      <section className="panel">
        <h2>{ph("Zestawienia do deklaracji")}</h2>
        <p>{ph("Eksport przygotowawczy CSV/JSON. SALDO nie wysyła deklaracji — DRA złóż w PUE ZUS, PIT-4R/PIT-11 przez e-Deklaracje.")}</p>
        <ul>
          <li><a href={`/api/payroll?organizationId=${organizationId}&declaration=dra&period=${period}&format=csv`}>
            {ph("Zestawienie DRA (CSV)")}</a></li>
          <li><a href={`/api/payroll?organizationId=${organizationId}&declaration=pit-4r&period=${period.slice(0, 4)}&format=csv`}>
            {ph("Sumy PIT-4R (CSV)")}</a></li>
          <li><a href={`/api/payroll?organizationId=${organizationId}&declaration=pit-11&period=${period.slice(0, 4)}&format=csv`}>
            {ph("Dane PIT-11 (CSV, PESEL w masce)")}</a></li>
        </ul>
      </section>
      </ShowMore>
    </main>
  );
}
