"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Period {
  id: string; kind: string; start_date: string; end_date: string | null;
  payer_name: string | null; source: string;
}
interface History {
  contributoryMonths: number; nonContributoryMonths: number;
  totalTenureYears: number;
  gaps: { from: string; to: string; months: number }[];
  missingDocuments: string[]; warnings: string[];
}
interface Estimate {
  retireAgeYears: number; grossMinor: number; netMinor: number;
  capitalAtRetireMinor: number; divisorMonths: number | null;
  minimumApplied: boolean; assumptions: string[]; warnings: string[];
}
interface ZusData {
  periods: Period[]; history: History;
  decisions: { id: string; kind: string; reference: string | null; appeal_deadline: string | null; delivery_confirmed: boolean }[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}
const zl = (minor: number) => `${(minor / 100).toFixed(2).replace(".", ",")} ${ph("zł")}`;
const toMinor = (value: string) => Math.round(Number(value.replace(",", ".")) * 100) || 0;

export default function PersonalZusPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<ZusData | null>(null);
  const [sex, setSex] = useState("female");
  const [age, setAge] = useState("45");
  const [capital, setCapital] = useState("");
  const [initialCapital, setInitialCapital] = useState("");
  const [subaccount, setSubaccount] = useState("");
  const [futureGross, setFutureGross] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [payer, setPayer] = useState("");
  const [personName, setPersonName] = useState("");
  const [justification, setJustification] = useState("");
  const [deliveryDate, setDeliveryDate] = useState("");
  const [decisionText, setDecisionText] = useState("");
  const [comparison, setComparison] = useState<Estimate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    setData(await fetchJson<ZusData>(`/api/personal-zus?organizationId=${orgId}`));
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then(async (result) => {
        setOrganizations(result.organizations);
        const personal = result.organizations.find((o) => o.kind === "personal")
          ?? result.organizations[0];
        if (personal) {
          setOrganizationId(personal.id);
          setPersonName(personal.legalName);
          await load(personal.id);
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  async function act(body: Record<string, unknown>, okMessage: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await fetchJson<{ comparison?: Estimate[] }>("/api/personal-zus", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      if (result.comparison) setComparison(result.comparison);
      setNotice(okMessage);
      await load(organizationId);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  }

  const history = data?.history;
  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links">
          <a href="/cases">{ph("Moje sprawy")}</a>
          <a href="/personal/tax">{ph("PIT osoby prywatnej")}</a>
          <a href="/mailbox">{ph("Skrzynka korespondencji")}</a>
        </nav>
      </header>
      <h1>{ph("ZUS obywatela")}</h1>
      <p>{ph("Historia ubezpieczenia, szacunek emerytury z założeniami, świadczenia i pisma do ZUS prostym językiem. eZUS nie ma publicznego API: SALDO pracuje na Twoich dokumentach i przygotowuje wnioski, a składasz je oficjalną ścieżką.")}</p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      <section aria-label={ph("Oś czasu ubezpieczenia")}>
        <h2>{ph("Oś czasu ubezpieczenia")}</h2>
        <label>{ph("Konto")}
          <select value={organizationId} onChange={(e) => { setOrganizationId(e.target.value); void load(e.target.value); }}>
            {organizations.map((o) => <option key={o.id} value={o.id}>{o.legalName}</option>)}
          </select>
        </label>
        {history && (
          <ul>
            <li>{ph("Okresy składkowe (miesiące)")}: {history.contributoryMonths}</li>
            <li>{ph("Okresy nieskładkowe (miesiące)")}: {history.nonContributoryMonths}</li>
            <li>{ph("Staż do świadczeń (lata, szacunkowo)")}: {history.totalTenureYears}</li>
            {history.gaps.map((g) => (
              <li key={`${g.from}-${g.to}`}>{ph("Przerwa w ubezpieczeniu")}: {g.from} – {g.to} ({g.months} {ph("miesięcy")})</li>
            ))}
            {history.missingDocuments.map((m) => <li key={m}>{m}</li>)}
            {history.warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        )}
        <ul>
          {(data?.periods ?? []).map((p) => (
            <li key={p.id}>{p.start_date} – {p.end_date ?? ph("obecnie")} · {p.kind}{p.payer_name ? ` · ${p.payer_name}` : ""} · {p.source}</li>
          ))}
        </ul>
        <label>{ph("Początek okresu")}
          <input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} /></label>
        <label>{ph("Koniec okresu")}
          <input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} /></label>
        <label>{ph("Pracodawca / płatnik")}
          <input value={payer} onChange={(e) => setPayer(e.target.value)} /></label>
        <button disabled={busy || !organizationId} onClick={() => void act({
          action: "period-add", kind: "employment",
          startDate: periodStart, endDate: periodEnd || undefined, payerName: payer,
        }, ph("Dodano okres ubezpieczenia."))}>
          {ph("Dodaj okres zatrudnienia")}
        </button>
        <button disabled={busy || !organizationId} onClick={() => void act({
          action: "import-pit11", consent: true,
        }, ph("Zaimportowano okresy z PIT-11 za Twoją zgodą; składki oznaczono jako szacunek."))}>
          {ph("Importuj z PIT-11 (wyrażam zgodę)")}
        </button>
      </section>

      <section aria-label={ph("Kalkulator emerytury")}>
        <h2>{ph("Kalkulator emerytury")}</h2>
        <p>{ph("Wynik to szacunek z jawnymi założeniami, nie obietnica świadczenia. Kapitał przepisz z informacji ZUS o stanie konta (eZUS).")}</p>
        <label>{ph("Płeć (wiek emerytalny)")}
          <select value={sex} onChange={(e) => setSex(e.target.value)}>
            <option value="female">{ph("Kobieta — 60 lat")}</option>
            <option value="male">{ph("Mężczyzna — 65 lat")}</option>
          </select>
        </label>
        <label>{ph("Obecny wiek")}
          <input value={age} onChange={(e) => setAge(e.target.value)} inputMode="numeric" /></label>
        <label>{ph("Składki na koncie ZUS (zł)")}
          <input value={capital} onChange={(e) => setCapital(e.target.value)} inputMode="decimal" /></label>
        <label>{ph("Kapitał początkowy (zł)")}
          <input value={initialCapital} onChange={(e) => setInitialCapital(e.target.value)} inputMode="decimal" /></label>
        <label>{ph("Subkonto ZUS / OFE (zł)")}
          <input value={subaccount} onChange={(e) => setSubaccount(e.target.value)} inputMode="decimal" /></label>
        <label>{ph("Przyszłe wynagrodzenie brutto miesięcznie (zł)")}
          <input value={futureGross} onChange={(e) => setFutureGross(e.target.value)} inputMode="decimal" /></label>
        <button disabled={busy || !organizationId} onClick={() => void act({
          action: "estimate", sex, currentAgeYears: Number(age),
          accountCapitalMinor: toMinor(capital),
          initialCapitalMinor: toMinor(initialCapital),
          subaccountMinor: toMinor(subaccount),
          futureMonthlyGrossMinor: toMinor(futureGross),
          valorizationBps: 10400,
          tenureYearsNow: history?.totalTenureYears ?? 0,
        }, ph("Policzono szacunek emerytury dla kilku wieków przejścia."))}>
          {ph("Policz szacunek emerytury")}
        </button>
        <ul>
          {comparison.map((e) => (
            <li key={e.retireAgeYears}>
              {ph("Przejście w wieku")} {e.retireAgeYears}: {zl(e.grossMinor)} {ph("brutto")} · {zl(e.netMinor)} {ph("netto szacunkowo")}
              {e.minimumApplied ? ` · ${ph("z gwarancją najniższej emerytury")}` : ""}
            </li>
          ))}
        </ul>
        {comparison[0] && (
          <ul>
            {comparison[0].assumptions.map((a) => <li key={a}>{a}</li>)}
            {comparison[0].warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        )}
      </section>

      <section aria-label={ph("Wnioski i pisma do ZUS")}>
        <h2>{ph("Wnioski i pisma do ZUS")}</h2>
        <label>{ph("Imię i nazwisko")}
          <input value={personName} onChange={(e) => setPersonName(e.target.value)} /></label>
        <label>{ph("Uzasadnienie")}
          <textarea value={justification} onChange={(e) => setJustification(e.target.value)} /></label>
        {([
          ["pension_emp", ph("Wniosek o emeryturę (EMP)")],
          ["disability_ern", ph("Wniosek o rentę (ERN)")],
          ["sickness", ph("Zasiłek chorobowy (ZAS-53)")],
          ["maternity", ph("Zasiłek macierzyński (ZAM)")],
          ["care", ph("Zasiłek opiekuńczy (Z-15)")],
          ["recalculation", ph("Ponowne przeliczenie świadczenia")],
          ["insurance_certificate", ph("Zaświadczenie o ubezpieczeniu")],
        ] as const).map(([kind, label]) => (
          <button key={kind} disabled={busy || !organizationId} onClick={() => void act({
            action: "letter", kind, personName, justification,
          }, ph("Przygotowano pismo jako sprawę i szkic w skrzynce."))}>
            {label}
          </button>
        ))}
      </section>

      <section aria-label={ph("Decyzja ZUS i odwołanie")}>
        <h2>{ph("Decyzja ZUS i odwołanie")}</h2>
        <p>{ph("Wklej treść decyzji albo wgraj dokument w dokumentach. Termin odwołania to miesiąc od doręczenia; potwierdź datę doręczenia, aby termin był ustawowy, a nie przewidywany.")}</p>
        <label>{ph("Treść decyzji")}
          <textarea value={decisionText} onChange={(e) => setDecisionText(e.target.value)} /></label>
        <label>{ph("Data doręczenia decyzji")}
          <input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} /></label>
        <button disabled={busy || !organizationId} onClick={() => void act({
          action: "decision", text: decisionText,
          deliveryDate: deliveryDate || undefined, deliveryConfirmed: true,
        }, ph("Zarejestrowano decyzję i ustawiono termin odwołania z alertem."))}>
          {ph("Zarejestruj decyzję (potwierdzam datę doręczenia)")}
        </button>
        <button disabled={busy || !organizationId} onClick={() => void act({
          action: "letter", kind: "appeal", personName, justification,
          deliveryDate: deliveryDate || undefined, deliveryConfirmed: true,
        }, ph("Przygotowano odwołanie jako sprawę z terminem ustawowym."))}>
          {ph("Przygotuj odwołanie do sądu")}
        </button>
        <ul>
          {(data?.decisions ?? []).map((d) => (
            <li key={d.id}>
              {d.kind}{d.reference ? ` · ${d.reference}` : ""}
              {d.appeal_deadline ? ` · ${ph("termin odwołania")}: ${d.appeal_deadline}` : ""}
              {d.delivery_confirmed ? "" : ` · ${ph("data doręczenia niepotwierdzona")}`}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
