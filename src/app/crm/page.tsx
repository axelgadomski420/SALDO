"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface Score {
  score: number | null; grade: string | null; invoiceCount: number;
  paidCount: number; openMinor: number; overdueMinor: number;
  dsoDays: number | null; avgDelayDays: number | null;
  lateSharePct: number | null; concentrationPct: number | null;
}
interface Counterparty {
  id: string; kind: string; name: string; nip: string | null;
  vatEu: string | null; city: string | null; email: string | null;
  segment: string | null; tags: string[]; vatStatus: string | null;
  vatStatusCheckedAt: string | null; paymentTermsDays: number | null;
  creditLimitMinor: number | null; creditLimitMode: string; score: Score;
}
interface Activity {
  id: string; counterpartyId: string | null;
  counterpartyName: string | null; kind: string; title: string;
  dueAt: string | null; status: string;
}
interface Opportunity {
  id: string; counterpartyId: string | null;
  counterpartyName: string | null; title: string; stage: string;
  valueMinor: number; currency: string; probabilityPct: number;
  expectedCloseDate: string | null;
}
interface Card {
  counterparty: Counterparty;
  contacts: { id: string; name: string; role: string | null;
    email: string | null; phone: string | null; isPrimary: boolean }[];
  bankAccounts: { id: string; ibanMasked: string;
    whitelistAssigned: boolean | null; whitelistRequestId: string | null }[];
  verifications: { id: string; source: string; status: string;
    queryDate: string; requestId: string | null }[];
  activities: Activity[];
  opportunities: Opportunity[];
  salesInvoices: { id: string; number: string; issueDate: string;
    status: string; grossMinor: number }[];
  purchaseInvoices: { documentId: string; invoiceNumber: string | null;
    issueDate: string | null; grossMinor: number | null }[];
  shopOrders: { id: string; platform: string;
    externalNumber: string | null; status: string; totalGrossMinor: number }[];
  score: Score;
  gusConfigured: boolean;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}
const money = (minor: number) =>
  formatMoney({ minor, currency: "PLN" });

function vatLabel(status: string): string {
  switch (status) {
    case "active": return ph("czynny VAT");
    case "exempt": return ph("zwolniony VAT");
    case "removed": return ph("wykreślony z VAT");
    case "not_registered": return ph("niezarejestrowany VAT");
    case "valid": return ph("VAT UE ważny");
    case "invalid": return ph("VAT UE nieważny");
    default: return status;
  }
}
const STAGES = ["lead", "qualified", "offer", "negotiation", "won", "lost"];

export default function CrmPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [counterparties, setCounterparties] = useState<Counterparty[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [pipeline, setPipeline] = useState(
    { openMinor: 0, weightedMinor: 0, wonMinor: 0, openCount: 0 },
  );
  const [gusConfigured, setGusConfigured] = useState(false);
  const [card, setCard] = useState<Card | null>(null);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState({
    name: "", nip: "", vatEu: "", kind: "customer", email: "", city: "",
    segment: "", tags: "", paymentTermsDays: "", creditLimit: "",
    creditLimitMode: "warn",
  });
  const [csv, setCsv] = useState("");
  const [taskForm, setTaskForm] = useState({ title: "", dueAt: "", kind: "task" });
  const [oppForm, setOppForm] = useState({ title: "", value: "", stage: "lead" });
  const [mergeTarget, setMergeTarget] = useState("");

  const load = useCallback(async (orgId: string, q = "", kind = "") => {
    if (!orgId) return;
    const params = new URLSearchParams({ organizationId: orgId });
    if (q) params.set("q", q);
    if (kind) params.set("kind", kind);
    const data = await fetchJson<{
      counterparties: Counterparty[]; activities: Activity[];
      opportunities: Opportunity[];
      pipeline: typeof pipeline; gusConfigured: boolean;
    }>(`/api/crm?${params.toString()}`);
    setCounterparties(data.counterparties ?? []);
    setActivities(data.activities ?? []);
    setOpportunities(data.opportunities ?? []);
    setPipeline(data.pipeline);
    setGusConfigured(data.gusConfigured);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        setOrganizations(data.organizations ?? []);
        const first = data.organizations?.[0];
        if (first) {
          setOrganizationId(first.id);
          await load(first.id);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [load]);

  const act = async (body: Record<string, unknown>, success: string) => {
    setError("");
    try {
      const data = await fetchJson<Record<string, unknown>>("/api/crm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      setNotice(success);
      await load(organizationId, query, kindFilter);
      if (card) await openCard(card.counterparty.id);
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  };

  const openCard = async (id: string) => {
    try {
      const data = await fetchJson<Card>(
        `/api/crm?organizationId=${organizationId}&id=${id}`,
      );
      setCard(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <main id="main" tabIndex={-1}>
      <h1>{ph("CRM i kontrahenci")}</h1>
      <p>
        {ph("Kartoteka kontrahentów z weryfikacją na białej liście VAT, w VIES, GUS i KRS (dowód zapytania zapisany), scoringiem płatniczym, limitami kredytowymi, zadaniami i pipeline ofert. Bez klucza GUS weryfikacja REGON jest jawnie nieskonfigurowana.")}
      </p>
      <label>
        {ph("Organizacja")}
        <select
          value={organizationId}
          onChange={(e) => { setOrganizationId(e.target.value); setCard(null); void load(e.target.value); }}
        >
          {organizations.map((org) => (
            <option key={org.id} value={org.id}>{org.legalName}</option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {notice && <p>{notice}</p>}
      {!gusConfigured && (
        <p>{ph("GUS BIR: brak klucza (GUS_BIR_KEY) — weryfikacja REGON niedostępna, biała lista VAT i VIES działają bez klucza.")}</p>
      )}

      <h2>{ph("Kontrahenci")}</h2>
      <label>
        {ph("Szukaj (nazwa, NIP, VAT UE)")}
        <input value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <label>
        {ph("Rodzaj")}
        <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
          <option value="">{ph("wszyscy")}</option>
          <option value="customer">{ph("klienci")}</option>
          <option value="supplier">{ph("dostawcy")}</option>
        </select>
      </label>
      <button onClick={() => void load(organizationId, query, kindFilter)}>
        {ph("Filtruj")}
      </button>
      <button onClick={() => void act(
        { action: "sync-documents" },
        ph("Kontrahenci uzupełnieni z faktur i zamówień."),
      )}>
        {ph("Uzupełnij z dokumentów")}
      </button>
      {counterparties.length === 0 && (
        <p>{ph("Brak kontrahentów. Dodaj pierwszego ręcznie, importuj CSV albo uzupełnij z dokumentów — faktury z NIP utworzą karty automatycznie.")}</p>
      )}
      <table>
        <thead>
          <tr>
            <th>{ph("Nazwa")}</th><th>{ph("NIP / VAT UE")}</th><th>{ph("Status VAT")}</th>
            <th>{ph("Scoring")}</th><th>{ph("Otwarte")}</th>
            <th>{ph("Po terminie")}</th><th>{ph("Limit")}</th><th />
          </tr>
        </thead>
        <tbody>
          {counterparties.map((c) => (
            <tr key={c.id}>
              <td>{c.name}{c.segment ? ` (${c.segment})` : ""}</td>
              <td>{c.nip ?? c.vatEu ?? "—"}</td>
              <td>{c.vatStatus ? (vatLabel(c.vatStatus)) : ph("niezweryfikowany")}</td>
              <td>{c.score.score === null ? "—" : `${c.score.score}/100 ${c.score.grade ?? ""}`}</td>
              <td>{money(c.score.openMinor)}</td>
              <td>{money(c.score.overdueMinor)}</td>
              <td>{c.creditLimitMinor === null ? "—" : money(c.creditLimitMinor)}</td>
              <td>
                <button onClick={() => void openCard(c.id)}>{ph("Karta 360")}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>{ph("Nowy kontrahent")}</h3>
      <label>{ph("Nazwa")}<input value={form.name}
        onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      <label>NIP<input value={form.nip}
        onChange={(e) => setForm({ ...form, nip: e.target.value })} /></label>
      <label>{ph("VAT UE")}<input value={form.vatEu}
        onChange={(e) => setForm({ ...form, vatEu: e.target.value })} /></label>
      <label>{ph("Rodzaj")}
        <select value={form.kind}
          onChange={(e) => setForm({ ...form, kind: e.target.value })}>
          <option value="customer">{ph("klient")}</option>
          <option value="supplier">{ph("dostawca")}</option>
          <option value="both">{ph("klient i dostawca")}</option>
          <option value="other">{ph("inny")}</option>
        </select>
      </label>
      <label>E-mail<input value={form.email}
        onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
      <label>{ph("Miasto")}<input value={form.city}
        onChange={(e) => setForm({ ...form, city: e.target.value })} /></label>
      <label>{ph("Segment")}<input value={form.segment}
        onChange={(e) => setForm({ ...form, segment: e.target.value })} /></label>
      <label>{ph("Tagi (po przecinku)")}<input value={form.tags}
        onChange={(e) => setForm({ ...form, tags: e.target.value })} /></label>
      <label>{ph("Termin płatności (dni)")}<input value={form.paymentTermsDays}
        inputMode="numeric"
        onChange={(e) => setForm({ ...form, paymentTermsDays: e.target.value })} /></label>
      <label>{ph("Limit kredytowy (zł)")}<input value={form.creditLimit}
        inputMode="decimal"
        onChange={(e) => setForm({ ...form, creditLimit: e.target.value })} /></label>
      <label>{ph("Tryb limitu")}
        <select value={form.creditLimitMode}
          onChange={(e) => setForm({ ...form, creditLimitMode: e.target.value })}>
          <option value="warn">{ph("ostrzegaj")}</option>
          <option value="block">{ph("blokuj fakturę")}</option>
        </select>
      </label>
      <button onClick={() => void act({
        action: "create", name: form.name, nip: form.nip || null,
        vatEu: form.vatEu || null, kind: form.kind, email: form.email || null,
        city: form.city || null, segment: form.segment || null,
        tags: form.tags,
        paymentTermsDays: form.paymentTermsDays
          ? Number.parseInt(form.paymentTermsDays, 10) : null,
        creditLimitMinor: form.creditLimit
          ? Math.round(Number.parseFloat(form.creditLimit.replace(",", ".")) * 100)
          : null,
        creditLimitMode: form.creditLimitMode,
      }, ph("Kontrahent dodany."))}>
        {ph("Dodaj kontrahenta")}
      </button>

      <h3>{ph("Import CSV kontrahentów")}</h3>
      <p>{ph("Kolumny: nazwa, nip, vat ue, rodzaj, email, telefon, miasto, adres, kod pocztowy, segment, tagi, termin platnosci, limit kredytowy. Duplikaty po NIP/VAT UE są pomijane.")}</p>
      <textarea value={csv} rows={5} cols={80}
        onChange={(e) => setCsv(e.target.value)} />
      <button onClick={() => void act(
        { action: "import-csv", csv }, ph("Import CSV zakończony."),
      )}>
        {ph("Importuj CSV")}
      </button>

      {card && (
        <section>
          <h2>{ph("Karta kontrahenta")}: {card.counterparty.name}</h2>
          <p>
            NIP {card.counterparty.nip ?? "—"} · {ph("VAT UE")} {card.counterparty.vatEu ?? "—"}
            {" · "}{ph("status VAT")}: {card.counterparty.vatStatus ?? ph("niezweryfikowany")}
            {" · "}{ph("scoring")}: {card.score.score ?? "—"}/100 {card.score.grade ?? ""}
            {" · "}DSO {card.score.dsoDays ?? "—"} {ph("dni")}
            {" · "}{ph("opóźnienie śr.")} {card.score.avgDelayDays ?? "—"} {ph("dni")}
            {" · "}{ph("po terminie")}: {card.score.lateSharePct ?? "—"}%
            {" · "}{ph("koncentracja przychodów")}: {card.score.concentrationPct ?? "—"}%
          </p>
          <div>
            {(["mf-white-list", "vies", "gus-bir", "krs", "nip-checksum"] as const).map((source) => (
              <button key={source} onClick={() => void act(
                { action: "verify", counterpartyId: card.counterparty.id, source, force: true },
                ph("Weryfikacja zapisana jako dowód."),
              )}>
                {ph("Weryfikuj")}: {source}
              </button>
            ))}
          </div>
          <h3>{ph("Weryfikacje (dowody)")}</h3>
          {card.verifications.length === 0 && <p>{ph("Brak weryfikacji.")}</p>}
          <ul>
            {card.verifications.map((v) => (
              <li key={v.id}>
                {v.queryDate} · {v.source} · {v.status}
                {v.requestId ? ` · ID: ${v.requestId}` : ""}
              </li>
            ))}
          </ul>
          <h3>{ph("Kontakty")}</h3>
          <ul>
            {card.contacts.map((c) => (
              <li key={c.id}>{c.name} {c.role ?? ""} {c.email ?? ""} {c.phone ?? ""}</li>
            ))}
          </ul>
          <h3>{ph("Rachunki bankowe")}</h3>
          <ul>
            {card.bankAccounts.map((a) => (
              <li key={a.id}>
                {a.ibanMasked}
                {a.whitelistAssigned === true && ` · ${ph("biała lista: TAK")}`}
                {a.whitelistAssigned === false && ` · ${ph("biała lista: NIE")}`}
                <button onClick={() => void act(
                  { action: "account-check", counterpartyId: card.counterparty.id, accountId: a.id },
                  ph("Rachunek sprawdzony na białej liście."),
                )}>
                  {ph("Sprawdź rachunek")}
                </button>
              </li>
            ))}
          </ul>
          <h3>{ph("Faktury sprzedażowe")}</h3>
          <ul>
            {card.salesInvoices.map((i) => (
              <li key={i.id}>{i.number} · {i.issueDate} · {i.status} · {money(i.grossMinor)}</li>
            ))}
          </ul>
          <h3>{ph("Faktury zakupowe")}</h3>
          <ul>
            {card.purchaseInvoices.map((i) => (
              <li key={i.documentId}>
                {i.invoiceNumber ?? "—"} · {i.issueDate ?? "—"} · {i.grossMinor === null ? "—" : money(i.grossMinor)}
              </li>
            ))}
          </ul>
          <h3>{ph("Zamówienia sklepowe")}</h3>
          <ul>
            {card.shopOrders.map((o) => (
              <li key={o.id}>{o.platform} {o.externalNumber ?? ""} · {o.status} · {money(o.totalGrossMinor)}</li>
            ))}
          </ul>
          <h3>{ph("Oś czasu: notatki, zadania, przypomnienia")}</h3>
          <ul>
            {card.activities.map((a) => (
              <li key={a.id}>
                {a.kind} · {a.title} · {a.status}
                {a.dueAt ? ` · ${a.dueAt.slice(0, 10)}` : ""}
                {a.status === "open" && (
                  <button onClick={() => void act(
                    { action: "activity-status", id: a.id, status: "done" },
                    ph("Zadanie oznaczone jako wykonane."),
                  )}>
                    {ph("Wykonane")}
                  </button>
                )}
              </li>
            ))}
          </ul>
          <label>{ph("Nowe zadanie/notatka")}<input value={taskForm.title}
            onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} /></label>
          <label>{ph("Rodzaj")}
            <select value={taskForm.kind}
              onChange={(e) => setTaskForm({ ...taskForm, kind: e.target.value })}>
              <option value="task">{ph("zadanie")}</option>
              <option value="note">{ph("notatka")}</option>
              <option value="reminder">{ph("przypomnienie")}</option>
              <option value="call">{ph("telefon")}</option>
              <option value="meeting">{ph("spotkanie")}</option>
            </select>
          </label>
          <label>{ph("Termin")}<input type="date" value={taskForm.dueAt}
            onChange={(e) => setTaskForm({ ...taskForm, dueAt: e.target.value })} /></label>
          <button onClick={() => void act({
            action: "activity-create", counterpartyId: card.counterparty.id,
            kind: taskForm.kind, title: taskForm.title,
            dueAt: taskForm.dueAt || null,
          }, ph("Aktywność dodana."))}>
            {ph("Dodaj aktywność")}
          </button>
          <h3>{ph("Scal duplikat w tego kontrahenta")}</h3>
          <label>{ph("Duplikat do scalenia")}
            <select value={mergeTarget} onChange={(e) => setMergeTarget(e.target.value)}>
              <option value="">—</option>
              {counterparties
                .filter((c) => c.id !== card.counterparty.id)
                .map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({c.nip ?? c.vatEu ?? "—"})</option>
                ))}
            </select>
          </label>
          <button disabled={!mergeTarget} onClick={() => void act(
            { action: "merge", sourceId: mergeTarget, targetId: card.counterparty.id },
            ph("Duplikat scalony."),
          )}>
            {ph("Scal")}
          </button>
        </section>
      )}

      <h2>{ph("Pipeline ofert")}</h2>
      <p>
        {ph("Otwarte szanse")}: {pipeline.openCount} · {money(pipeline.openMinor)}
        {" · "}{ph("wartość ważona")}: {money(pipeline.weightedMinor)}
        {" · "}{ph("wygrane")}: {money(pipeline.wonMinor)}
      </p>
      <table>
        <thead>
          <tr>
            <th>{ph("Szansa")}</th><th>{ph("Kontrahent")}</th><th>{ph("Etap")}</th>
            <th>{ph("Wartość")}</th><th>%</th><th>{ph("Zamknięcie")}</th><th />
          </tr>
        </thead>
        <tbody>
          {opportunities.map((o) => (
            <tr key={o.id}>
              <td>{o.title}</td>
              <td>{o.counterpartyName ?? "—"}</td>
              <td>{o.stage}</td>
              <td>{money(o.valueMinor)}</td>
              <td>{o.probabilityPct}</td>
              <td>{o.expectedCloseDate ?? "—"}</td>
              <td>
                <select
                  value={o.stage}
                  onChange={(e) => void act(
                    { action: "opportunity-update", id: o.id, stage: e.target.value },
                    ph("Etap szansy zaktualizowany."),
                  )}
                >
                  {STAGES.map((stage) => (
                    <option key={stage} value={stage}>{stage}</option>
                  ))}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <label>{ph("Nowa szansa")}<input value={oppForm.title}
        onChange={(e) => setOppForm({ ...oppForm, title: e.target.value })} /></label>
      <label>{ph("Wartość (zł)")}<input value={oppForm.value} inputMode="decimal"
        onChange={(e) => setOppForm({ ...oppForm, value: e.target.value })} /></label>
      <label>{ph("Etap")}
        <select value={oppForm.stage}
          onChange={(e) => setOppForm({ ...oppForm, stage: e.target.value })}>
          {STAGES.map((stage) => (
            <option key={stage} value={stage}>{stage}</option>
          ))}
        </select>
      </label>
      <button onClick={() => void act({
        action: "opportunity-create",
        counterpartyId: card?.counterparty.id ?? null,
        title: oppForm.title, stage: oppForm.stage,
        valueMinor: oppForm.value
          ? Math.round(Number.parseFloat(oppForm.value.replace(",", ".")) * 100) : 0,
      }, ph("Szansa dodana do pipeline."))}>
        {ph("Dodaj szansę")}
      </button>

      <h2>{ph("Zadania i przypomnienia")}</h2>
      <ul>
        {activities.filter((a) => a.status === "open").map((a) => (
          <li key={a.id}>
            {a.kind} · {a.title}
            {a.counterpartyName ? ` · ${a.counterpartyName}` : ""}
            {a.dueAt ? ` · ${a.dueAt.slice(0, 10)}` : ""}
            <button onClick={() => void act(
              { action: "activity-status", id: a.id, status: "done" },
              ph("Zadanie oznaczone jako wykonane."),
            )}>
              {ph("Wykonane")}
            </button>
          </li>
        ))}
      </ul>
    </main>
  );
}
