"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import { useCallback, useEffect, useState } from "react";
import { formatMoney, money } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface Vehicle {
  id: string; registrationNumber: string; make: string | null; model: string | null;
  vehicleKind: string; engineCapacityCm3: number | null; ownership: string;
  usageMode: string; vat26Filed: boolean; mileageLogKept: boolean;
  fuelNormL100km: number | null; assignedEmployeeName: string | null; status: string;
}
interface PurchaseCost {
  documentId: string; sellerName: string | null; invoiceNumber: string | null;
  issueDate: string | null; netMinor: number | null; vatMinor: number | null;
  grossMinor: number | null; proposedVehicleId: string | null; proposalBasis: string | null;
}
interface VehicleCost {
  id: string; vehicleId: string; costKind: string; assignmentStatus: string;
  assignmentBasis: string | null; liters: number | null; sellerName: string | null;
  invoiceNumber: string | null; issueDate: string | null; netMinor: number | null;
  vatMinor: number | null; grossMinor: number | null; proposalId: string | null;
}
interface Deduction {
  status: string; ruleVersion: string; reasons: string[];
  vatPct: number | null; vatDeductibleMinor: number | null;
  incomePct: number | null; incomeCostMinor: number | null;
  lines: { label: string; legalBasis: string; minor: number }[];
}
interface FuelTx {
  id: string; vehicleId: string | null; cardLabel: string; transactedAt: string;
  station: string | null; liters: number; grossMinor: number; odometerKm: number | null;
}
interface Mileage {
  id: string; vehicleId: string; entryDate: string; routeFrom: string; routeTo: string;
  purpose: string; km: number; rateMinorPerKm: number; amountMinor: number;
}
interface Template { id: string; label: string; routeFrom: string; routeTo: string; purpose: string; km: number; vehicleId: string | null }
interface Employee { id: string; name: string }
interface Overview {
  vehicles: Vehicle[]; costs: VehicleCost[]; purchaseCosts: PurchaseCost[];
  fuelCardTransactions: FuelTx[]; mileage: Mileage[]; templates: Template[];
  employees: Employee[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

const zl = (minor: number) => formatMoney(money(minor, "PLN"));
const post = (body: Record<string, unknown>) =>
  fetchJson<Record<string, unknown>>("/api/vehicles", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export default function VehiclesPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const [reg, setReg] = useState("");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [kind, setKind] = useState("passenger_car");
  const [capacity, setCapacity] = useState("");
  const [ownership, setOwnership] = useState("owned");
  const [usage, setUsage] = useState("mixed");
  const [vat26, setVat26] = useState(false);
  const [logKept, setLogKept] = useState(false);
  const [norm, setNorm] = useState("");
  const [vehicleEmployee, setVehicleEmployee] = useState("");

  const [assignVehicle, setAssignVehicle] = useState<Record<string, string>>({});
  const [assignKind, setAssignKind] = useState<Record<string, string>>({});
  const [assignLiters, setAssignLiters] = useState<Record<string, string>>({});
  const [deduction, setDeduction] = useState<Deduction | null>(null);

  const [cardLabel, setCardLabel] = useState("");
  const [cardCsv, setCardCsv] = useState("");

  const [mVehicle, setMVehicle] = useState("");
  const [mDate, setMDate] = useState("");
  const [mFrom, setMFrom] = useState("");
  const [mTo, setMTo] = useState("");
  const [mPurpose, setMPurpose] = useState("");
  const [mKm, setMKm] = useState("");
  const [tLabel, setTLabel] = useState("");
  const [summaryPeriod, setSummaryPeriod] = useState("");
  const [summaryText, setSummaryText] = useState("");
  const [consumption, setConsumption] = useState("");

  const load = useCallback(async (orgId: string) => {
    const data = await fetchJson<Overview>(`/api/vehicles?organizationId=${orgId}`);
    setOverview(data);
  }, []);

  useEffect(() => {
    fetch("/api/organizations")
      .then((r) => r.json())
      .then((data: { organizations?: Organization[] }) => {
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) setOrganizationId(orgs[0].id);
      })
      .catch(() => setError(ph("Nie udało się wczytać organizacji.")));
  }, []);

  useEffect(() => {
    if (!organizationId) return;
    load(organizationId).catch((e: Error) => setError(e.message));
  }, [organizationId, load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
      await load(organizationId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const vehicleName = (id: string) =>
    overview?.vehicles.find((v) => v.id === id)?.registrationNumber ?? id;

  return (
    <main id="main" className="page-stack">
      <header className="page-head">
        <h1>{ph("Pojazdy i paliwo")}</h1>
        <HelpLink taskId="vehicles-trips" />
        <p>{ph("Ewidencja pojazdów, koszty paliwa z prawdziwych faktur, kilometrówka i karty paliwowe. Odliczenia liczy silnik reguł ze źródłami prawnymi; przypisanie faktury do pojazdu i dekretację zatwierdza człowiek.")}</p>
      </header>

      <label>
        {ph("Organizacja")}
        <select value={organizationId} onChange={(e) => setOrganizationId(e.target.value)}>
          {organizations.map((o) => (
            <option key={o.id} value={o.id}>{o.legalName}</option>
          ))}
        </select>
      </label>
      {error ? <p role="alert" className="error">{error}</p> : null}
      {notice ? <p role="status" className="notice">{notice}</p> : null}
      {!overview ? <p>{ph("Ładowanie…")}</p> : null}

      {overview ? (
        <>
          <section aria-label={ph("Pojazdy")}>
            <h2>{ph("Pojazdy")}</h2>
            <ul className="list-rows">
              {overview.vehicles.map((v) => (
                <li key={v.id}>
                  <strong>{v.registrationNumber}</strong>{" "}
                  {[v.make, v.model].filter(Boolean).join(" ")} · {v.usageMode} ·{" "}
                  {v.engineCapacityCm3 ? `${v.engineCapacityCm3} cm³` : "—"}
                  {v.assignedEmployeeName ? ` · ${v.assignedEmployeeName}` : ""}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const r = await post({ organizationId, action: "consumption", vehicleId: v.id });
                        const c = r.consumption as { note: string };
                        setConsumption(`${v.registrationNumber}: ${c.note}`);
                      })
                    }
                  >
                    {ph("Sprawdź spalanie")}
                  </button>
                </li>
              ))}
            </ul>
            {consumption ? <p>{consumption}</p> : null}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  await post({
                    organizationId, action: "create-vehicle",
                    registrationNumber: reg, make, model, vehicleKind: kind,
                    engineCapacityCm3: capacity ? Number(capacity) : null,
                    ownership, usageMode: usage, vat26Filed: vat26,
                    mileageLogKept: logKept,
                    fuelNormL100km: norm ? Number(norm) : null,
                    assignedEmployeeId: vehicleEmployee || null,
                  });
                  setNotice(ph("Dodano pojazd."));
                  setReg("");
                });
              }}
            >
              <h3>{ph("Dodaj pojazd")}</h3>
              <label>{ph("Numer rejestracyjny")}<input value={reg} onChange={(e) => setReg(e.target.value)} required /></label>
              <label>{ph("Marka")}<input value={make} onChange={(e) => setMake(e.target.value)} /></label>
              <label>{ph("Model")}<input value={model} onChange={(e) => setModel(e.target.value)} /></label>
              <label>
                {ph("Rodzaj pojazdu")}
                <select value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="passenger_car">{ph("Samochód osobowy")}</option>
                  <option value="truck">{ph("Ciężarowy")}</option>
                  <option value="motorcycle">{ph("Motocykl")}</option>
                  <option value="moped">{ph("Motorower")}</option>
                  <option value="other">{ph("Inny")}</option>
                </select>
              </label>
              <label>{ph("Pojemność silnika (cm³)")}<input inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value)} /></label>
              <label>
                {ph("Forma własności")}
                <select value={ownership} onChange={(e) => setOwnership(e.target.value)}>
                  <option value="owned">{ph("Własność")}</option>
                  <option value="leasing">{ph("Leasing")}</option>
                  <option value="rental">{ph("Najem")}</option>
                  <option value="lent">{ph("Użyczenie")}</option>
                  <option value="employee_private">{ph("Prywatny pracownika")}</option>
                </select>
              </label>
              <label>
                {ph("Sposób używania")}
                <select value={usage} onChange={(e) => setUsage(e.target.value)}>
                  <option value="business_only">{ph("Wyłącznie firmowy")}</option>
                  <option value="mixed">{ph("Mieszany")}</option>
                  <option value="private_with_log">{ph("Prywatny z ewidencją przebiegu")}</option>
                </select>
              </label>
              <label>
                <input type="checkbox" checked={vat26} onChange={(e) => setVat26(e.target.checked)} />{" "}
                {ph("Zgłoszenie VAT-26 złożone")}
              </label>
              <label>
                <input type="checkbox" checked={logKept} onChange={(e) => setLogKept(e.target.checked)} />{" "}
                {ph("Prowadzona pełna ewidencja przebiegu")}
              </label>
              <label>{ph("Norma spalania (l/100 km)")}<input inputMode="decimal" value={norm} onChange={(e) => setNorm(e.target.value)} /></label>
              <label>
                {ph("Przypisany pracownik")}
                <select value={vehicleEmployee} onChange={(e) => setVehicleEmployee(e.target.value)}>
                  <option value="">—</option>
                  {overview.employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>{emp.name}</option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={busy}>{ph("Dodaj pojazd")}</button>
            </form>
          </section>

          <section aria-label={ph("Faktury kosztowe do przypisania")}>
            <h2>{ph("Faktury kosztowe do przypisania")}</h2>
            <p>{ph("Propozycja z numeru rejestracyjnego w treści dokumentu nie jest przypisaniem — zatwierdzasz ją poniżej.")}</p>
            <ul className="list-rows">
              {overview.purchaseCosts.map((c) => (
                <li key={c.documentId}>
                  <strong>{c.invoiceNumber ?? "—"}</strong> {c.sellerName ?? ""} ·{" "}
                  {c.grossMinor != null ? zl(c.grossMinor) : "—"}
                  {c.proposalBasis ? <em> {c.proposalBasis}</em> : null}
                  <select
                    aria-label={ph("Pojazd")}
                    value={assignVehicle[c.documentId] ?? c.proposedVehicleId ?? ""}
                    onChange={(e) => setAssignVehicle({ ...assignVehicle, [c.documentId]: e.target.value })}
                  >
                    <option value="">—</option>
                    {overview.vehicles.map((v) => (
                      <option key={v.id} value={v.id}>{v.registrationNumber}</option>
                    ))}
                  </select>
                  <select
                    aria-label={ph("Rodzaj kosztu")}
                    value={assignKind[c.documentId] ?? "fuel"}
                    onChange={(e) => setAssignKind({ ...assignKind, [c.documentId]: e.target.value })}
                  >
                    <option value="fuel">{ph("Paliwo")}</option>
                    <option value="service">{ph("Serwis")}</option>
                    <option value="insurance">{ph("Ubezpieczenie")}</option>
                    <option value="tires">{ph("Opony")}</option>
                    <option value="other">{ph("Inny koszt")}</option>
                  </select>
                  <input
                    aria-label={ph("Litry paliwa")}
                    inputMode="decimal"
                    placeholder={ph("Litry")}
                    value={assignLiters[c.documentId] ?? ""}
                    onChange={(e) => setAssignLiters({ ...assignLiters, [c.documentId]: e.target.value })}
                  />
                  <button
                    type="button"
                    disabled={busy || !(assignVehicle[c.documentId] ?? c.proposedVehicleId)}
                    onClick={() =>
                      run(async () => {
                        await post({
                          organizationId, action: "assign-cost",
                          vehicleId: assignVehicle[c.documentId] ?? c.proposedVehicleId,
                          documentId: c.documentId,
                          costKind: assignKind[c.documentId] ?? "fuel",
                          liters: assignLiters[c.documentId] ? Number(assignLiters[c.documentId]) : null,
                          basis: c.proposalBasis,
                        });
                        setNotice(ph("Zaproponowano przypisanie kosztu — potwierdź je na liście kosztów."));
                      })
                    }
                  >
                    {ph("Zaproponuj przypisanie")}
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section aria-label={ph("Koszty pojazdów")}>
            <h2>{ph("Koszty pojazdów")}</h2>
            <ul className="list-rows">
              {overview.costs.map((c) => (
                <li key={c.id}>
                  <strong>{vehicleName(c.vehicleId)}</strong> · {c.costKind} ·{" "}
                  {c.invoiceNumber ?? "—"} · {c.grossMinor != null ? zl(c.grossMinor) : "—"} ·{" "}
                  {c.assignmentStatus}
                  {c.assignmentStatus === "proposed" ? (
                    <>
                      <button type="button" disabled={busy} onClick={() => run(async () => { await post({ organizationId, action: "decide-assignment", costId: c.id, decision: "confirmed" }); setNotice(ph("Potwierdzono przypisanie kosztu.")); })}>{ph("Potwierdź")}</button>
                      <button type="button" disabled={busy} onClick={() => run(async () => { await post({ organizationId, action: "decide-assignment", costId: c.id, decision: "rejected" }); setNotice(ph("Odrzucono przypisanie kosztu.")); })}>{ph("Odrzuć")}</button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const r = await post({ organizationId, action: "deduction", costId: c.id });
                        setDeduction(r.deduction as Deduction);
                      })
                    }
                  >
                    {ph("Policz odliczenie")}
                  </button>
                  {c.assignmentStatus === "confirmed" && !c.proposalId ? (
                    <button type="button" disabled={busy} onClick={() => run(async () => { await post({ organizationId, action: "propose-posting", costId: c.id }); setNotice(ph("Utworzono propozycję dekretacji — zatwierdza ją człowiek w księgowości.")); })}>{ph("Zaproponuj dekretację")}</button>
                  ) : null}
                </li>
              ))}
            </ul>
            {deduction ? (
              <div>
                <h3>{ph("Odliczenie podatkowe")}</h3>
                <p>{deduction.status} · {deduction.ruleVersion}</p>
                {deduction.reasons.map((r) => <p key={r} role="alert">{r}</p>)}
                <ul>
                  {deduction.lines.map((l) => (
                    <li key={l.label}>{l.label}: <strong>{zl(l.minor)}</strong> <small>{l.legalBasis}</small></li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>

          <section aria-label={ph("Karty paliwowe")}>
            <h2>{ph("Karty paliwowe")}</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  const r = await post({ organizationId, action: "import-fuel-card", cardLabel, csv: cardCsv });
                  setNotice(`${ph("Zaimportowano transakcji:")} ${String(r.imported ?? 0)}; ${ph("duplikaty pominięte:")} ${String(r.duplicates ?? 0)}`);
                  setCardCsv("");
                });
              }}
            >
              <label>{ph("Nazwa karty")}<input value={cardLabel} onChange={(e) => setCardLabel(e.target.value)} required /></label>
              <label>
                {ph("Plik CSV (data; stacja; litry; kwota brutto; licznik; rejestracja)")}
                <textarea value={cardCsv} onChange={(e) => setCardCsv(e.target.value)} rows={6} required />
              </label>
              <button type="submit" disabled={busy}>{ph("Importuj transakcje karty")}</button>
            </form>
            <ul className="list-rows">
              {overview.fuelCardTransactions.slice(0, 50).map((t) => (
                <li key={t.id}>
                  {`${t.transactedAt} · ${t.cardLabel} · ${t.station ?? "—"} · ${t.liters} l · ${zl(t.grossMinor)}`}
                  {t.vehicleId ? ` · ${vehicleName(t.vehicleId)}` : ""}
                </li>
              ))}
            </ul>
          </section>

          <section aria-label={ph("Kilometrówka")}>
            <h2>{ph("Kilometrówka")}</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  const r = await post({
                    organizationId, action: "add-mileage", vehicleId: mVehicle,
                    entryDate: mDate, routeFrom: mFrom, routeTo: mTo,
                    purpose: mPurpose, km: Number(mKm),
                  });
                  setNotice(`${ph("Dodano przejazd:")} ${zl(Number(r.amountMinor ?? 0))}`);
                });
              }}
            >
              <label>
                {ph("Pojazd")}
                <select value={mVehicle} onChange={(e) => setMVehicle(e.target.value)} required>
                  <option value="">—</option>
                  {overview.vehicles.map((v) => (
                    <option key={v.id} value={v.id}>{v.registrationNumber}</option>
                  ))}
                </select>
              </label>
              <label>{ph("Data")}<input type="date" value={mDate} onChange={(e) => setMDate(e.target.value)} required /></label>
              <label>{ph("Trasa z")}<input value={mFrom} onChange={(e) => setMFrom(e.target.value)} required /></label>
              <label>{ph("Trasa do")}<input value={mTo} onChange={(e) => setMTo(e.target.value)} required /></label>
              <label>{ph("Cel przejazdu")}<input value={mPurpose} onChange={(e) => setMPurpose(e.target.value)} required /></label>
              <label>{ph("Kilometry")}<input inputMode="decimal" value={mKm} onChange={(e) => setMKm(e.target.value)} required /></label>
              <button type="submit" disabled={busy}>{ph("Dodaj przejazd")}</button>
            </form>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  await post({
                    organizationId, action: "create-template", label: tLabel,
                    vehicleId: mVehicle || null, routeFrom: mFrom, routeTo: mTo,
                    purpose: mPurpose, km: Number(mKm),
                  });
                  setNotice(ph("Zapisano szablon trasy."));
                  setTLabel("");
                });
              }}
            >
              <label>{ph("Nazwa szablonu trasy")}<input value={tLabel} onChange={(e) => setTLabel(e.target.value)} required /></label>
              <button type="submit" disabled={busy}>{ph("Zapisz trasę jako szablon")}</button>
            </form>
            <ul className="list-rows">
              {overview.templates.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setMFrom(t.routeFrom); setMTo(t.routeTo);
                      setMPurpose(t.purpose); setMKm(String(t.km));
                      if (t.vehicleId) setMVehicle(t.vehicleId);
                    }}
                  >
                    {t.label}: {t.routeFrom} → {t.routeTo} ({t.km} km)
                  </button>
                </li>
              ))}
            </ul>
            <ul className="list-rows">
              {overview.mileage.slice(0, 100).map((m) => (
                <li key={m.id}>
                  {`${m.entryDate} · ${vehicleName(m.vehicleId)} · ${m.routeFrom} → ${m.routeTo} · ${m.purpose} · ${m.km} km × ${zl(m.rateMinorPerKm)}/km = `}<strong>{zl(m.amountMinor)}</strong>
                </li>
              ))}
            </ul>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  const r = await post({ organizationId, action: "monthly-summary", vehicleId: mVehicle, period: summaryPeriod });
                  setSummaryText(String(r.text ?? ""));
                });
              }}
            >
              <label>{ph("Miesiąc zestawienia (RRRR-MM)")}<input value={summaryPeriod} onChange={(e) => setSummaryPeriod(e.target.value)} placeholder="2026-05" required /></label>
              <button type="submit" disabled={busy || !mVehicle}>{ph("Generuj zestawienie miesięczne")}</button>
            </form>
            {summaryText ? <pre>{summaryText}</pre> : null}
          </section>
        </>
      ) : null}
    </main>
  );
}
