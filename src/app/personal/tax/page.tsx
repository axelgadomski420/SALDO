"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface Calc {
  ok: boolean; taxMinor: number; advancesMinor: number;
  overpaymentMinor: number; underpaymentMinor: number;
  taxBaseMinor: number; childReliefMinor: number; warnings: string[];
  comparison?: { separateTaxMinor: number; jointTaxMinor: number; savingMinor: number; recommended: string };
}
interface ReturnRow {
  id: string; tax_year: number; form: string; filing_mode: string;
  status: string; version: number; calculation: Calc | null;
}
interface DocRow { id: string; evidence_id: string; original_filename: string | null }

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}
const zl = (minor: number) => `${(minor / 100).toFixed(2).replace(".", ",")} ${ph("zł")}`;
const toMinor = (value: string) => Math.round(Number(value.replace(",", ".")) * 100) || 0;

export default function PersonalTaxPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [returns, setReturns] = useState<ReturnRow[]>([]);
  const [documents, setDocuments] = useState<DocRow[]>([]);
  const [selected, setSelected] = useState<ReturnRow | null>(null);
  const [year, setYear] = useState(String(new Date().getFullYear() - 1));
  const [form, setForm] = useState("PIT-37");
  const [filingMode, setFilingMode] = useState("single");
  const [payer, setPayer] = useState("");
  const [revenue, setRevenue] = useState("");
  const [costs, setCosts] = useState("");
  const [social, setSocial] = useState("");
  const [health, setHealth] = useState("");
  const [advances, setAdvances] = useState("");
  const [childrenMonths, setChildrenMonths] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [taxOffice, setTaxOffice] = useState("");
  const [justification, setJustification] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    const data = await fetchJson<{ returns: ReturnRow[]; documents: DocRow[] }>(
      `/api/personal-tax?organizationId=${orgId}`,
    );
    setReturns(data.returns);
    setDocuments(data.documents);
    setSelected((prev) => data.returns.find((r) => r.id === prev?.id) ?? data.returns[0] ?? null);
  }, []);

  useEffect(() => {
    fetchJson<{ organizations: Organization[] }>("/api/organizations")
      .then(async (data) => {
        setOrganizations(data.organizations);
        const personal = data.organizations.find((o) => o.kind === "personal")
          ?? data.organizations[0];
        if (personal) {
          setOrganizationId(personal.id);
          await load(personal.id);
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  async function act(body: Record<string, unknown>, okMessage: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await fetchJson("/api/personal-tax", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(okMessage);
      await load(organizationId);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  }

  const calc = selected?.calculation;
  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links">
          <a href="/cases">{ph("Moje sprawy")}</a>
          <a href="/mailbox">{ph("Skrzynka korespondencji")}</a>
        </nav>
      </header>
      <h1>{ph("PIT osoby prywatnej")}</h1>
      <p>{ph("Rozliczenie krok po kroku prostym językiem: źródła dochodu, ulgi, porównanie wariantów i dokumenty. SALDO przygotowuje deklarację; złożenie odbywa się w Twój e-PIT albo e-Deklaracjach, a UPO wgrywasz po złożeniu.")}</p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      <section aria-label={ph("Krok 1: rozliczenie")}>
        <h2>{ph("Krok 1: rozliczenie")}</h2>
        <label>{ph("Konto")}
          <select value={organizationId} onChange={(e) => { setOrganizationId(e.target.value); void load(e.target.value); }}>
            {organizations.map((o) => <option key={o.id} value={o.id}>{o.legalName}</option>)}
          </select>
        </label>
        <label>{ph("Rok podatkowy")}
          <input value={year} onChange={(e) => setYear(e.target.value)} inputMode="numeric" />
        </label>
        <label>{ph("Formularz")}
          <select value={form} onChange={(e) => setForm(e.target.value)}>
            <option>PIT-37</option><option>PIT-36</option>
            <option>PIT-38</option><option>PIT-39</option>
          </select>
        </label>
        <label>{ph("Sposób rozliczenia")}
          <select value={filingMode} onChange={(e) => setFilingMode(e.target.value)}>
            <option value="single">{ph("Samodzielnie")}</option>
            <option value="joint">{ph("Wspólnie z małżonkiem")}</option>
            <option value="single_parent">{ph("Samotny rodzic")}</option>
          </select>
        </label>
        <button disabled={busy || !organizationId} onClick={() => void act(
          { action: "create", year: Number(year), form, filingMode },
          ph("Utworzono rozliczenie."),
        )}>{ph("Utwórz rozliczenie")}</button>
        <ul>
          {returns.map((r) => (
            <li key={r.id}>
              <button onClick={() => setSelected(r)}>
                {r.form} {r.tax_year} · {r.status} · {ph("wersja")} {r.version}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {selected && (
        <>
          <section aria-label={ph("Krok 2: źródła dochodu (PIT-11)")}>
            <h2>{ph("Krok 2: źródła dochodu (PIT-11)")}</h2>
            <label>{ph("Płatnik / pracodawca")}
              <input value={payer} onChange={(e) => setPayer(e.target.value)} /></label>
            <label>{ph("Przychód (zł)")}
              <input value={revenue} onChange={(e) => setRevenue(e.target.value)} inputMode="decimal" /></label>
            <label>{ph("Koszty uzyskania (zł)")}
              <input value={costs} onChange={(e) => setCosts(e.target.value)} inputMode="decimal" /></label>
            <label>{ph("Składki społeczne (zł)")}
              <input value={social} onChange={(e) => setSocial(e.target.value)} inputMode="decimal" /></label>
            <label>{ph("Składka zdrowotna (zł)")}
              <input value={health} onChange={(e) => setHealth(e.target.value)} inputMode="decimal" /></label>
            <label>{ph("Zaliczki pobrane (zł)")}
              <input value={advances} onChange={(e) => setAdvances(e.target.value)} inputMode="decimal" /></label>
            <button disabled={busy} onClick={() => void act({
              action: "source-add", returnId: selected.id, kind: "employment",
              payerName: payer, revenueMinor: toMinor(revenue),
              costsMinor: toMinor(costs), socialMinor: toMinor(social),
              healthMinor: toMinor(health), advancesMinor: toMinor(advances),
            }, ph("Dodano źródło dochodu i przeliczono rozliczenie."))}>
              {ph("Dodaj PIT-11 ręcznie")}
            </button>
            <label>{ph("Albo wczytaj PIT-11 z dokumentu")}
              <select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
                <option value="">{ph("Wybierz dokument")}</option>
                {documents.map((d) => (
                  <option key={d.id} value={d.id}>{d.evidence_id} {d.original_filename ?? ""}</option>
                ))}
              </select>
            </label>
            <button disabled={busy || !documentId} onClick={() => void act({
              action: "pit11-from-document", returnId: selected.id, documentId,
            }, ph("Wczytano PIT-11 do kolejki potwierdzenia."))}>
              {ph("Wczytaj z dokumentu")}
            </button>
          </section>

          <section aria-label={ph("Krok 3: ulgi")}>
            <h2>{ph("Krok 3: ulgi")}</h2>
            <p>{ph("Ulga na dzieci: podaj miesiące opieki dla każdego dziecka, np. 12,12. Warunki i limity sprawdza silnik reguł ze źródłem prawnym.")}</p>
            <label>{ph("Miesiące na dzieci")}
              <input value={childrenMonths} onChange={(e) => setChildrenMonths(e.target.value)} placeholder="12,12" /></label>
            <button disabled={busy} onClick={() => void act({
              action: "relief-add", returnId: selected.id, kind: "children",
              childrenMonths: childrenMonths.split(",").map((v) => Number(v.trim()) || 0).filter((v) => v > 0),
            }, ph("Dodano ulgę i przeliczono rozliczenie."))}>
              {ph("Dodaj ulgę na dzieci")}
            </button>
          </section>

          <section aria-label={ph("Krok 4: wynik i dokumenty")}>
            <h2>{ph("Krok 4: wynik i dokumenty")}</h2>
            {calc?.ok ? (
              <ul>
                <li>{ph("Podstawa opodatkowania")}: {zl(calc.taxBaseMinor)}</li>
                <li>{ph("Podatek")}: {zl(calc.taxMinor)}</li>
                <li>{ph("Zaliczki pobrane")}: {zl(calc.advancesMinor)}</li>
                <li>{ph("Nadpłata")}: {zl(calc.overpaymentMinor)}</li>
                <li>{ph("Dopłata")}: {zl(calc.underpaymentMinor)}</li>
                {calc.comparison && (
                  <li>{ph("Porównanie: osobno")} {zl(calc.comparison.separateTaxMinor)}
                    {" · "}{ph("wspólnie")} {zl(calc.comparison.jointTaxMinor)}
                    {" · "}{ph("oszczędność")} {zl(calc.comparison.savingMinor)}</li>
                )}
                {calc.warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            ) : <p>{ph("Brak obliczenia — dodaj źródło dochodu.")}</p>}
            <p>
              <a href={`/api/personal-tax?organizationId=${organizationId}&id=${selected.id}&format=xml`}>
                {ph("Pobierz XML e-Deklaracji")}
              </a>{" · "}
              <a href={`/api/personal-tax?organizationId=${organizationId}&id=${selected.id}&format=html`}>
                {ph("Podgląd HTML i instrukcja złożenia")}
              </a>
            </p>
            <button disabled={busy} onClick={() => void act(
              { action: "approve", returnId: selected.id },
              ph("Zatwierdzono rozliczenie."),
            )}>{ph("Zatwierdź rozliczenie")}</button>
          </section>

          <section aria-label={ph("Krok 5: pisma do urzędu skarbowego")}>
            <h2>{ph("Krok 5: pisma do urzędu skarbowego")}</h2>
            <label>{ph("Urząd skarbowy")}
              <input value={taxOffice} onChange={(e) => setTaxOffice(e.target.value)} /></label>
            <label>{ph("Uzasadnienie")}
              <textarea value={justification} onChange={(e) => setJustification(e.target.value)} /></label>
            {(["overpayment_refund", "instalments", "deferral", "active_regret"] as const).map((kind) => (
              <button key={kind} disabled={busy} onClick={() => void act({
                action: "letter", returnId: selected.id, kind,
                taxpayerName: organizations.find((o) => o.id === organizationId)?.legalName ?? "",
                taxOffice, justification,
              }, ph("Przygotowano pismo jako sprawę i szkic w skrzynce."))}>
                {kind === "overpayment_refund" ? ph("Wniosek o zwrot nadpłaty")
                  : kind === "instalments" ? ph("Wniosek o raty")
                  : kind === "deferral" ? ph("Wniosek o odroczenie")
                  : ph("Czynny żal")}
              </button>
            ))}
          </section>
        </>
      )}
    </main>
  );
}
