"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import { useCallback, useEffect, useState } from "react";
import { formatMoney, money } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface SettlementLine { label: string; minor: number | null }
interface Settlement {
  status: string; ruleVersion: string; currency: string;
  totalDueMinor: number | null; advanceMinor: number;
  differenceMinor: number | null; totalDuePlnMinor: number | null;
  hotelCapNote: string | null; lines: SettlementLine[];
  perDiem: { note: string };
}
interface Trip {
  id: string; travelerLabel: string; purpose: string; destination: string;
  countryCode: string; transport: string; startsAt: string; endsAt: string;
  advanceMinor: number; advanceCurrency: string; status: string;
  settlement: Settlement | null;
}
interface Employee { id: string; name: string }

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

const fmt = (minor: number, currency: string) =>
  formatMoney(money(minor, currency as "PLN"));
const post = (url: string, body: Record<string, unknown>) =>
  fetchJson<Record<string, unknown>>(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export default function TripsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [trips, setTrips] = useState<Trip[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const [traveler, setTraveler] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [purpose, setPurpose] = useState("");
  const [destination, setDestination] = useState("");
  const [country, setCountry] = useState("PL");
  const [transport, setTransport] = useState("car");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [advance, setAdvance] = useState("");

  const [costTrip, setCostTrip] = useState("");
  const [costKind, setCostKind] = useState("hotel");
  const [costDate, setCostDate] = useState("");
  const [costAmount, setCostAmount] = useState("");

  const [settleTripId, setSettleTripId] = useState("");
  const [breakfasts, setBreakfasts] = useState("0");
  const [lunches, setLunches] = useState("0");
  const [dinners, setDinners] = useState("0");
  const [nights, setNights] = useState("0");
  const [localTransport, setLocalTransport] = useState(false);
  const [settlement, setSettlement] = useState<Settlement | null>(null);

  const load = useCallback(async (orgId: string) => {
    const data = await fetchJson<{ trips: Trip[] }>(`/api/trips?organizationId=${orgId}`);
    setTrips(data.trips);
    const vehicles = await fetchJson<{ employees: Employee[] }>(`/api/vehicles?organizationId=${orgId}`);
    setEmployees(vehicles.employees);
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

  return (
    <main id="main" className="page-stack">
      <header className="page-head">
        <h1>{ph("Delegacje")}</h1>
        <HelpLink taskId="vehicles-trips" />
        <p>{ph("Polecenie wyjazdu jako sprawa, diety i ryczałty liczone silnikiem reguł z rozporządzenia o podróżach służbowych, zaliczka i rozliczenie z różnicą do zwrotu albo dopłaty.")}</p>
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

      <section aria-label={ph("Nowa delegacja")}>
        <h2>{ph("Nowa delegacja")}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const emp = employees.find((x) => x.id === employeeId);
              await post("/api/trips", {
                organizationId, action: "create-trip",
                employeeId: employeeId || null,
                travelerLabel: traveler || emp?.name || "",
                purpose, destination, countryCode: country, transport,
                startsAt: new Date(startsAt).toISOString(),
                endsAt: new Date(endsAt).toISOString(),
                advanceMinor: Math.round(Number(advance || "0") * 100),
              });
              setNotice(ph("Utworzono delegację jako sprawę z terminem rozliczenia (termin wewnętrzny)."));
            });
          }}
        >
          <label>
            {ph("Pracownik")}
            <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">—</option>
              {employees.map((emp) => (
                <option key={emp.id} value={emp.id}>{emp.name}</option>
              ))}
            </select>
          </label>
          <label>{ph("Osoba delegowana (gdy nie z listy)")}<input value={traveler} onChange={(e) => setTraveler(e.target.value)} /></label>
          <label>{ph("Cel delegacji")}<input value={purpose} onChange={(e) => setPurpose(e.target.value)} required /></label>
          <label>{ph("Miejscowość docelowa")}<input value={destination} onChange={(e) => setDestination(e.target.value)} required /></label>
          <label>{ph("Kod kraju (PL, DE, CZ…)")}<input value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} maxLength={2} /></label>
          <label>
            {ph("Środek transportu")}
            <select value={transport} onChange={(e) => setTransport(e.target.value)}>
              <option value="car">{ph("Samochód")}</option>
              <option value="train">{ph("Pociąg")}</option>
              <option value="plane">{ph("Samolot")}</option>
              <option value="bus">{ph("Autobus")}</option>
              <option value="other">{ph("Inny")}</option>
            </select>
          </label>
          <label>{ph("Początek")}<input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} required /></label>
          <label>{ph("Koniec")}<input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} required /></label>
          <label>{ph("Zaliczka (zł)")}<input inputMode="decimal" value={advance} onChange={(e) => setAdvance(e.target.value)} /></label>
          <button type="submit" disabled={busy}>{ph("Utwórz delegację")}</button>
        </form>
      </section>

      <section aria-label={ph("Lista delegacji")}>
        <h2>{ph("Lista delegacji")}</h2>
        <ul className="list-rows">
          {trips.map((t) => (
            <li key={t.id}>
              <strong>{t.destination}</strong> ({t.countryCode}) · {t.travelerLabel} · {t.purpose} ·{" "}
              {t.startsAt.slice(0, 16).replace("T", " ")} → {t.endsAt.slice(0, 16).replace("T", " ")} ·{" "}
              {t.status}
              {t.settlement && t.settlement.differenceMinor != null ? (
                <> · {ph("różnica:")} {fmt(t.settlement.differenceMinor, t.settlement.currency)}</>
              ) : null}
              {t.status !== "settled" ? (
                <button type="button" onClick={() => { setSettleTripId(t.id); setCostTrip(t.id); }}>
                  {ph("Rozlicz tę delegację")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={ph("Koszt delegacji")}>
        <h2>{ph("Dodaj udokumentowany koszt")}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              await post("/api/trips", {
                organizationId, action: "add-cost", tripId: costTrip,
                costKind, costDate,
                amountMinor: Math.round(Number(costAmount || "0") * 100),
              });
              setNotice(ph("Dodano koszt delegacji."));
            });
          }}
        >
          <label>
            {ph("Delegacja")}
            <select value={costTrip} onChange={(e) => setCostTrip(e.target.value)} required>
              <option value="">—</option>
              {trips.map((t) => (
                <option key={t.id} value={t.id}>{t.destination} — {t.travelerLabel}</option>
              ))}
            </select>
          </label>
          <label>
            {ph("Rodzaj kosztu")}
            <select value={costKind} onChange={(e) => setCostKind(e.target.value)}>
              <option value="hotel">{ph("Nocleg")}</option>
              <option value="transport">{ph("Przejazd")}</option>
              <option value="other">{ph("Inny koszt")}</option>
            </select>
          </label>
          <label>{ph("Data")}<input type="date" value={costDate} onChange={(e) => setCostDate(e.target.value)} required /></label>
          <label>{ph("Kwota (w walucie delegacji)")}<input inputMode="decimal" value={costAmount} onChange={(e) => setCostAmount(e.target.value)} required /></label>
          <button type="submit" disabled={busy}>{ph("Dodaj koszt")}</button>
        </form>
      </section>

      <section aria-label={ph("Rozliczenie delegacji")}>
        <h2>{ph("Rozliczenie delegacji")}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const r = await post("/api/trips", {
                organizationId, action: "settle", tripId: settleTripId,
                breakfasts: Number(breakfasts), lunches: Number(lunches),
                dinners: Number(dinners), nightsWithoutBill: Number(nights),
                includeLocalTransport: localTransport,
              });
              setSettlement(r.settlement as Settlement);
              setNotice(ph("Rozliczono delegację."));
            });
          }}
        >
          <label>
            {ph("Delegacja")}
            <select value={settleTripId} onChange={(e) => setSettleTripId(e.target.value)} required>
              <option value="">—</option>
              {trips.filter((t) => t.status !== "settled").map((t) => (
                <option key={t.id} value={t.id}>{t.destination} — {t.travelerLabel}</option>
              ))}
            </select>
          </label>
          <label>{ph("Bezpłatne śniadania (liczba)")}<input inputMode="numeric" value={breakfasts} onChange={(e) => setBreakfasts(e.target.value)} /></label>
          <label>{ph("Bezpłatne obiady (liczba)")}<input inputMode="numeric" value={lunches} onChange={(e) => setLunches(e.target.value)} /></label>
          <label>{ph("Bezpłatne kolacje (liczba)")}<input inputMode="numeric" value={dinners} onChange={(e) => setDinners(e.target.value)} /></label>
          <label>{ph("Noce bez rachunku (z odpoczynkiem nocnym)")}<input inputMode="numeric" value={nights} onChange={(e) => setNights(e.target.value)} /></label>
          <label>
            <input type="checkbox" checked={localTransport} onChange={(e) => setLocalTransport(e.target.checked)} />{" "}
            {ph("Ryczałt na dojazdy miejscowe")}
          </label>
          <button type="submit" disabled={busy}>{ph("Rozlicz delegację")}</button>
        </form>
        {settlement ? (
          <div>
            <h3>{ph("Wynik rozliczenia")}</h3>
            <ul>
              {settlement.lines.map((l) => (
                <li key={l.label}>{l.label}: {l.minor != null ? fmt(l.minor, settlement.currency) : "—"}</li>
              ))}
            </ul>
            <p>
              {ph("Razem do wypłaty:")} <strong>{settlement.totalDueMinor != null ? fmt(settlement.totalDueMinor, settlement.currency) : "—"}</strong>
              {" · "}{ph("Zaliczka:")} {fmt(settlement.advanceMinor, settlement.currency)}
              {" · "}{ph("Różnica (dodatnia = dopłata dla podróżującego, ujemna = zwrot):")}{" "}
              <strong>{settlement.differenceMinor != null ? fmt(settlement.differenceMinor, settlement.currency) : "—"}</strong>
            </p>
            {settlement.hotelCapNote ? <p role="note">{settlement.hotelCapNote}</p> : null}
            <p><small>{settlement.perDiem.note}</small></p>
          </div>
        ) : null}
      </section>
    </main>
  );
}
