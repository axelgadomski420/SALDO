"use client";

import { ph } from "@/app/i18n-client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface Position {
  code: string; label: string; level: number;
  currentMinor: number; priorMinor: number; accounts: string[];
}
interface Control {
  code: string; label: string; ok: boolean;
  severity: string; detail: string; differenceMinor: number | null;
}
interface MappingRow {
  accountCode: string; accountName: string; kind: string;
  positionCode: string | null; overridden: boolean; balanceMinor: number;
}
interface StatementPayload {
  balance: Position[]; pnl: Position[];
  equityChanges: Position[]; cashflow: Position[];
  controls: Control[]; mapping: MappingRow[];
  netResultMinor: number; totalAssetsMinor: number;
  totalLiabilitiesMinor: number;
  notesData?: Record<string, unknown> | null;
}
interface Saved {
  id: string; fiscalYear: number; variant: string; pnlVariant: string;
  status: string; version: number; correctionReason: string | null;
  payload: StatementPayload;
  notes: Record<string, unknown>;
  approvedAt: string | null; filedAt: string | null;
}
interface Preview {
  applicable: boolean; managementReportOnly: boolean; message: string;
  year: number; periodFrom: string; periodTo: string;
  suggestedVariant: string; classificationWarning: string;
  deadlines: { kind: string; title: string; dueDate: string | null; legalBasis: string }[];
  statement: StatementPayload | null;
  notesData: Record<string, unknown> | null;
  saved: Saved[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
const money = (minor: number) => formatMoney({ minor, currency: "PLN" });

function PositionsTable({ title, positions }: { title: string; positions: Position[] }) {
  return (
    <>
      <h3>{title}</h3>
      <table>
        <thead><tr>
          <th>{ph("Kod")}</th><th>{ph("Pozycja")}</th>
          <th>{ph("Rok bieżący")}</th><th>{ph("Rok poprzedni")}</th>
        </tr></thead>
        <tbody>
          {positions.map((p) => (
            <tr key={p.code}>
              <td>{p.code}</td>
              <td>{p.level > 0 ? "— " : ""}{p.label}</td>
              <td>{money(p.currentMinor)}</td>
              <td>{money(p.priorMinor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export default function StatementsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [year, setYear] = useState(() => new Date().getUTCFullYear() - 1);
  const [variant, setVariant] = useState("");
  const [pnlVariant, setPnlVariant] = useState("comparative");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [krs, setKrs] = useState("");
  const [notes, setNotes] = useState({
    accountingPolicy: "", postBalanceSheetEvents: "",
    contingentLiabilities: "", loansToBodies: "", ownShares: "",
    other: "", incomeTax: "", averageEmploymentFte: "",
  });

  const load = useCallback(async () => {
    if (!organizationId) return;
    const params = new URLSearchParams({
      organizationId, year: String(year), pnlVariant,
    });
    if (variant) params.set("variant", variant);
    const data = await fetchJson<{ preview: Preview }>(
      `/api/statements?${params.toString()}`,
    );
    setPreview(data.preview);
  }, [organizationId, year, variant, pnlVariant]);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then((data) => {
        setOrganizations(data.organizations);
        if (data.organizations[0]) setOrganizationId(data.organizations[0].id);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  const post = async (body: Record<string, unknown>, success: string) => {
    setError(""); setMessage("");
    try {
      await fetchJson("/api/statements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setMessage(success);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const notesPayload = () => ({
    accountingPolicy: notes.accountingPolicy,
    postBalanceSheetEvents: notes.postBalanceSheetEvents,
    contingentLiabilities: notes.contingentLiabilities,
    loansToBodies: notes.loansToBodies,
    ownShares: notes.ownShares,
    other: notes.other,
    incomeTaxMinor: notes.incomeTax
      ? Math.round(Number(notes.incomeTax.replace(",", ".")) * 100)
      : null,
    averageEmploymentFte: notes.averageEmploymentFte
      ? Number(notes.averageEmploymentFte.replace(",", "."))
      : null,
  });

  const statement = preview?.statement ?? null;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links">
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/accounting">{ph("Księgowość")}</Link>
          <Link href="/reports">{ph("Raporty")}</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
        </nav>
      </header>
      <section className="hero">
        <p className="eyebrow">{ph("SALDO FINANCIAL STATEMENTS")}</p>
        <h1>{ph("Sprawozdania finansowe")}</h1>
        <p className="lede">
          {ph("Bilans, rachunek zysków i strat, informacja dodatkowa, zmiany w kapitale i przepływy liczone deterministycznie z zaksięgowanych wpisów. Wariant mikro/mała/inna/NGO wg załączników 4/5/1/6 ustawy o rachunkowości. Podpis kwalifikowany i złożenie do KRS odbywają się poza SALDO; XML wymaga walidacji względem aktualnej struktury MF.")}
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
        <label>
          {ph("Rok obrotowy")}
          <input type="number" value={year}
            onChange={(e) => setYear(Number(e.target.value))} />
        </label>
        <label>
          {ph("Wariant sprawozdania")}
          <select value={variant} onChange={(e) => setVariant(e.target.value)}>
            <option value="">{ph("automatycznie wg progów")}</option>
            <option value="micro">{ph("jednostka mikro (załącznik nr 4)")}</option>
            <option value="small">{ph("jednostka mała (załącznik nr 5)")}</option>
            <option value="other">{ph("jednostka inna (załącznik nr 1)")}</option>
            <option value="ngo">{ph("NGO/OPP (załącznik nr 6)")}</option>
          </select>
        </label>
        <label>
          {ph("Wariant RZiS")}
          <select value={pnlVariant} onChange={(e) => setPnlVariant(e.target.value)}>
            <option value="comparative">{ph("porównawczy")}</option>
            <option value="calculation">{ph("kalkulacyjny")}</option>
          </select>
        </label>
        {preview ? (
          <p>
            {preview.periodFrom} – {preview.periodTo} · {preview.message}
            {preview.classificationWarning ? <> {preview.classificationWarning}</> : null}
          </p>
        ) : null}
        {preview && preview.deadlines.length > 0 ? (
          <ul>
            {preview.deadlines.map((d) => (
              <li key={d.kind}>{d.title}: {d.dueDate ?? "—"} ({d.legalBasis})</li>
            ))}
          </ul>
        ) : null}
      </section>

      {preview && !preview.applicable ? (
        <section className="panel">
          <h2>{ph("Brak obowiązku pełnego sprawozdania")}</h2>
          <p>{preview.message}</p>
          <Link href="/reports">{ph("Otwórz raport zarządczy")}</Link>
        </section>
      ) : null}

      {statement ? (
        <section className="panel">
          <h2>{ph("Podgląd z ksiąg")}</h2>
          <p>
            {ph("Aktywa")}: {money(statement.totalAssetsMinor)} · {ph("Pasywa")}:{" "}
            {money(statement.totalLiabilitiesMinor)} · {ph("Wynik netto")}:{" "}
            {money(statement.netResultMinor)}
          </p>
          <h3>{ph("Kontrole")}</h3>
          <ul>
            {statement.controls.map((c) => (
              <li key={c.code}>
                {c.ok ? "✓" : "✗"} {c.label} — {c.detail}
              </li>
            ))}
          </ul>
          <PositionsTable title={ph("Bilans")} positions={statement.balance} />
          <PositionsTable title={ph("Rachunek zysków i strat")} positions={statement.pnl} />
          <PositionsTable title={ph("Zestawienie zmian w kapitale własnym")} positions={statement.equityChanges} />
          <PositionsTable title={ph("Rachunek przepływów pieniężnych")} positions={statement.cashflow} />
          {preview?.notesData ? (
            <>
              <h3>{ph("Dane do informacji dodatkowej z SALDO")}</h3>
              <pre>{JSON.stringify(preview.notesData, null, 2)}</pre>
            </>
          ) : null}
        </section>
      ) : null}

      {statement ? (
        <section className="panel">
          <h2>{ph("Informacja dodatkowa i utworzenie szkicu")}</h2>
          <label>{ph("Zasady rachunkowości")}
            <textarea value={notes.accountingPolicy}
              onChange={(e) => setNotes({ ...notes, accountingPolicy: e.target.value })} /></label>
          <label>{ph("Zdarzenia po dniu bilansowym")}
            <textarea value={notes.postBalanceSheetEvents}
              onChange={(e) => setNotes({ ...notes, postBalanceSheetEvents: e.target.value })} /></label>
          <label>{ph("Zobowiązania warunkowe")}
            <textarea value={notes.contingentLiabilities}
              onChange={(e) => setNotes({ ...notes, contingentLiabilities: e.target.value })} /></label>
          <label>{ph("Pożyczki udzielone organom")}
            <textarea value={notes.loansToBodies}
              onChange={(e) => setNotes({ ...notes, loansToBodies: e.target.value })} /></label>
          <label>{ph("Udziały własne")}
            <textarea value={notes.ownShares}
              onChange={(e) => setNotes({ ...notes, ownShares: e.target.value })} /></label>
          <label>{ph("Podatek dochodowy za rok (zł)")}
            <input inputMode="decimal" value={notes.incomeTax}
              onChange={(e) => setNotes({ ...notes, incomeTax: e.target.value })} /></label>
          <label>{ph("Średnioroczne zatrudnienie (etaty)")}
            <input inputMode="decimal" value={notes.averageEmploymentFte}
              onChange={(e) => setNotes({ ...notes, averageEmploymentFte: e.target.value })} /></label>
          <button type="button" onClick={() => void post({
            action: "create", year,
            variant: variant || undefined, pnlVariant,
            notes: notesPayload(),
          }, ph("Szkic sprawozdania utworzony jako nowa wersja."))}>
            {ph("Utwórz szkic sprawozdania")}
          </button>
          <button type="button" onClick={() => void post({
            action: "close-year-plan", year,
          }, ph("Plan zamknięcia roku zapisany (przeksięgowanie wyniku 860/820 i bilans otwarcia)."))}>
            {ph("Plan zamknięcia roku")}
          </button>
          <button type="button" onClick={() => void post({
            action: "close-year-post", year,
          }, ph("Rok zamknięty w księgach: wynik przeksięgowany na 860/820."))}>
            {ph("Zamknij rok w księgach")}
          </button>
        </section>
      ) : null}

      {statement ? (
        <section className="panel">
          <h2>{ph("Mapowanie kont na pozycje")}</h2>
          <table>
            <thead><tr>
              <th>{ph("Konto")}</th><th>{ph("Nazwa")}</th>
              <th>{ph("Saldo")}</th><th>{ph("Pozycja")}</th>
            </tr></thead>
            <tbody>
              {statement.mapping.map((row) => (
                <tr key={row.accountCode}>
                  <td>{row.accountCode}</td>
                  <td>{row.accountName}</td>
                  <td>{money(row.balanceMinor)}</td>
                  <td>
                    <input defaultValue={row.positionCode ?? ""}
                      aria-label={row.accountCode}
                      onBlur={(e) => {
                        const value = e.target.value.trim();
                        if (value !== (row.positionCode ?? "")) {
                          void post({
                            action: "mapping",
                            accountCode: row.accountCode,
                            positionCode: value || null,
                          }, ph("Mapowanie konta zapisane."));
                        }
                      }} />
                    {row.overridden ? ` (${ph("nadpisane")})` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>{ph("Wpisz kod pozycji (np. B.II, P.B.I, R.B.III) albo ignore, aby jawnie pominąć konto; puste pole przywraca mapowanie domyślne.")}</p>
        </section>
      ) : null}

      <section className="panel">
        <h2>{ph("Wersje sprawozdania")}</h2>
        <label>{ph("Numer KRS organizacji")}
          <input value={krs} onChange={(e) => setKrs(e.target.value)} /></label>
        <button type="button" onClick={() => void post({
          action: "profile", krs,
        }, ph("Numer KRS zapisany."))}>
          {ph("Zapisz KRS")}
        </button>
        <label>{ph("Kod MFA do zatwierdzenia (właściciel)")}
          <input inputMode="numeric" value={mfaCode}
            onChange={(e) => setMfaCode(e.target.value)} /></label>
        {(preview?.saved ?? []).length === 0 ? (
          <p>{ph("Brak zapisanych wersji.")}</p>
        ) : (
          <table>
            <thead><tr>
              <th>{ph("Rok")}</th><th>{ph("Wariant")}</th><th>{ph("Wersja")}</th>
              <th>{ph("Status")}</th><th>{ph("Eksport i akcje")}</th>
            </tr></thead>
            <tbody>
              {(preview?.saved ?? []).map((saved) => (
                <tr key={saved.id}>
                  <td>{saved.fiscalYear}</td>
                  <td>{saved.variant} / {saved.pnlVariant}</td>
                  <td>{saved.version}</td>
                  <td>{saved.status}</td>
                  <td>
                    <a href={`/api/statements?organizationId=${organizationId}&id=${saved.id}&format=xml`}>XML</a>{" "}
                    <a href={`/api/statements?organizationId=${organizationId}&id=${saved.id}&format=html`}>HTML</a>{" "}
                    <a href={`/api/statements?organizationId=${organizationId}&id=${saved.id}&format=csv`}>CSV</a>{" "}
                    {saved.status === "draft" ? (
                      <button type="button" onClick={() => void post({
                        action: "approve", id: saved.id, mfaCode,
                      }, ph("Sprawozdanie zatwierdzone w SALDO (MFA). Podpis i KRS poza systemem."))}>
                        {ph("Zatwierdź z MFA")}
                      </button>
                    ) : null}
                    {saved.status === "approved" ? (
                      <button type="button" onClick={() => void post({
                        action: "mark-filed", id: saved.id,
                      }, ph("Oznaczono jako złożone. Potwierdzenie KRS wgraj w Dokumentach i powiąż przez API."))}>
                        {ph("Oznacz jako złożone do KRS")}
                      </button>
                    ) : null}
                    <button type="button" onClick={() => void post({
                      action: "create", year: saved.fiscalYear,
                      variant: saved.variant, pnlVariant: saved.pnlVariant,
                      parentId: saved.id,
                      correctionReason: ph("Korekta sprawozdania"),
                      notes: notesPayload(),
                    }, ph("Korekta utworzona jako nowa wersja szkicu."))}>
                      {ph("Utwórz korektę")}
                    </button>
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
