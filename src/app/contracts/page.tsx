"use client";

import { ph } from "@/app/i18n-client";
import { useCallback, useEffect, useState } from "react";

interface Organization { id: string; legalName: string; kind: string }
interface TemplateField { key: string; labelPl: string; required: boolean }
interface Template {
  id: string; type: string; typeLabel: string; version: number;
  legalBasis: string; fields: TemplateField[];
}
interface Contract {
  id: string; type: string; typeLabel: string; title: string; status: string;
  partyAName: string; partyBName: string; valueMinor: number | null;
  currency: string; startDate: string | null; endDate: string | null;
  noticeDeadline: string | null; body: string; version: number;
  evidenceId: string | null; signedAt: string | null;
}
interface Risk {
  id: string; contractId: string; level: string; title: string;
  quote: string; paragraph: string | null; recommendation: string;
  legalBasis: string;
}
interface Obligation {
  id: string; contractId: string; kind: string; title: string;
  amountMinor: number | null; currency: string; dueDate: string | null;
  recurrence: string | null;
}
interface ContractsData {
  disclaimer: string;
  signProvider: { provider: string; status: string; note: string };
  templates: Template[];
  contracts: Contract[];
  risks: Risk[];
  obligations: Obligation[];
  versions: { contractId: string; version: number; changeNote: string | null }[];
  briefing: {
    total: number; active: number; expiringSoon: number;
    highRisks: number; openObligations: number;
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

function money(minor: number | null, currency: string): string {
  if (minor === null) return "—";
  return `${(minor / 100).toFixed(2)} ${currency}`;
}

export default function ContractsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [data, setData] = useState<ContractsData | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    type: "lease", title: "", partyA: "", partyB: "", subject: "",
    value: "", startDate: "", endDate: "", noticeDays: "",
    paymentTerms: "", penalty: "", extra: "",
    recurringZl: "", paymentDay: "10",
  });
  const [amendNote, setAmendNote] = useState("");
  const [amendBody, setAmendBody] = useState("");

  const load = useCallback(async (orgId: string) => {
    setData(await fetchJson<ContractsData>(
      `/api/contracts?organizationId=${encodeURIComponent(orgId)}`,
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
        const orgId = orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ph("Brak połączenia z serwerem SALDO."));
      }
    })();
  }, [load]);

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await fetchJson<{ contract?: Contract }>("/api/contracts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      });
      if (result.contract) setSelectedId(result.contract.id);
      setNotice(done);
      await load(organizationId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Żądanie nie powiodło się."));
    } finally { setBusy(false); }
  }

  const selected = data?.contracts.find((c) => c.id === selectedId) ?? data?.contracts[0];
  const selectedRisks = selected
    ? (data?.risks.filter((r) => r.contractId === selected.id) ?? [])
    : [];
  const template = data?.templates.find((t) => t.type === form.type);

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Umowy")}>
          <a href="/">{ph("Start")}</a>
          <a href="/legal">{ph("Prawo i zmiany prawne")}</a>
          <a href="/identity">{ph("Tożsamość i reprezentacja")}</a>
          <a href="/cases">{ph("Sprawy")}</a>
        </nav>
      </header>

      <section className="panel">
        <h1>{ph("CONTRACT INTELLIGENCE — umowy")}</h1>
        <p>
          {ph("Rejestr umów z cyklem życia, generator z szablonów szkicowych i analiza ryzyk z cytatem oraz paragrafem z dokumentu. Szablony wymagają weryfikacji prawnika; podpis tylko z dowodem, adapter AutoSignly powstaje w Etapie D.")}
        </p>
        <label>
          {ph("Organizacja")}
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              void load(event.target.value).catch((caught) =>
                setError(caught instanceof Error ? caught.message : String(caught)),
              );
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>{org.legalName}</option>
            ))}
          </select>
        </label>
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
        {data ? (
          <>
            <p>
              {ph("Umów: {0}, aktywnych: {1}, wygasa w 90 dni: {2}, ryzyk wysokich: {3}, otwartych zobowiązań: {4}.",
                String(data.briefing.total), String(data.briefing.active),
                String(data.briefing.expiringSoon), String(data.briefing.highRisks),
                String(data.briefing.openObligations))}
            </p>
            <p>{ph("Podpis elektroniczny: {0} ({1}). {2}",
              data.signProvider.provider, data.signProvider.status, data.signProvider.note)}</p>
            <p>{data.disclaimer}</p>
          </>
        ) : null}
      </section>

      <section className="panel">
        <h2>{ph("Nowa umowa z szablonu")}</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void act({
              action: "create",
              type: form.type,
              title: form.title,
              partyAName: form.partyA,
              partyBName: form.partyB,
              startDate: form.startDate || null,
              endDate: form.endDate || null,
              noticePeriodDays: form.noticeDays ? Number(form.noticeDays) : null,
              recurringAmountMinor: form.recurringZl
                ? Math.round(Number(form.recurringZl.replace(",", ".")) * 100)
                : null,
              recurringPeriod: form.recurringZl ? "monthly" : null,
              paymentDay: form.recurringZl ? Number(form.paymentDay) : null,
              templateData: {
                partyA: form.partyA, partyB: form.partyB,
                subject: form.subject, value: form.value,
                startDate: form.startDate, endDate: form.endDate,
                noticeDays: form.noticeDays, paymentTerms: form.paymentTerms,
                penalty: form.penalty, extra: form.extra,
              },
            }, ph("Utworzono szkic umowy i przeanalizowano ryzyka."));
          }}
        >
          <label>
            {ph("Typ umowy")}
            <select
              value={form.type}
              onChange={(e) => setForm({ ...form, type: e.target.value })}
            >
              {(data?.templates ?? []).map((tpl) => (
                <option key={tpl.id} value={tpl.type}>
                  {tpl.typeLabel} (v{tpl.version})
                </option>
              ))}
            </select>
          </label>
          {template ? <p>{ph("Podstawa prawna szablonu: {0}", template.legalBasis)}</p> : null}
          <label>{ph("Tytuł umowy")}
            <input required value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <label>{ph("Strona A (nazwa i dane)")}
            <input required value={form.partyA}
              onChange={(e) => setForm({ ...form, partyA: e.target.value })} />
          </label>
          <label>{ph("Strona B (nazwa i dane)")}
            <input required value={form.partyB}
              onChange={(e) => setForm({ ...form, partyB: e.target.value })} />
          </label>
          <label>{ph("Przedmiot umowy")}
            <textarea required value={form.subject}
              onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          </label>
          <label>{ph("Wartość / wynagrodzenie")}
            <input required value={form.value}
              onChange={(e) => setForm({ ...form, value: e.target.value })} />
          </label>
          <label>{ph("Data rozpoczęcia")}
            <input type="date" required value={form.startDate}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
          </label>
          <label>{ph("Data zakończenia")}
            <input type="date" value={form.endDate}
              onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
          </label>
          <label>{ph("Okres wypowiedzenia (dni)")}
            <input type="number" min="0" value={form.noticeDays}
              onChange={(e) => setForm({ ...form, noticeDays: e.target.value })} />
          </label>
          <label>{ph("Warunki płatności")}
            <input value={form.paymentTerms}
              onChange={(e) => setForm({ ...form, paymentTerms: e.target.value })} />
          </label>
          <label>{ph("Kara umowna (opcjonalnie)")}
            <input value={form.penalty}
              onChange={(e) => setForm({ ...form, penalty: e.target.value })} />
          </label>
          <label>{ph("Płatność cykliczna miesięczna (zł)")}
            <input inputMode="decimal" value={form.recurringZl}
              onChange={(e) => setForm({ ...form, recurringZl: e.target.value })} />
          </label>
          <label>{ph("Dzień płatności")}
            <input type="number" min="1" max="28" value={form.paymentDay}
              onChange={(e) => setForm({ ...form, paymentDay: e.target.value })} />
          </label>
          <label>{ph("Postanowienia dodatkowe")}
            <textarea value={form.extra}
              onChange={(e) => setForm({ ...form, extra: e.target.value })} />
          </label>
          <button type="submit" disabled={busy}>
            {ph("Generuj szkic i analizuj ryzyka")}
          </button>
        </form>
      </section>

      <section className="panel">
        <h2>{ph("Rejestr umów")}</h2>
        {data && data.contracts.length === 0 ? (
          <p>{ph("Brak umów. Utwórz pierwszą umowę z szablonu powyżej albo zaimportuj dokument przez API.")}</p>
        ) : null}
        <ul>
          {(data?.contracts ?? []).map((contract) => (
            <li key={contract.id}>
              <button type="button" onClick={() => setSelectedId(contract.id)}>
                {contract.title}
              </button>{" "}
              {contract.typeLabel} · {contract.status} · {ph("wersja {0}", String(contract.version))}
              {contract.endDate ? ` · ${ph("do {0}", contract.endDate)}` : ""}
              {contract.noticeDeadline
                ? ` · ${ph("wypowiedzenie do {0}", contract.noticeDeadline)}`
                : ""}
              {contract.evidenceId ? ` · ${contract.evidenceId}` : ""}
            </li>
          ))}
        </ul>
      </section>

      {selected ? (
        <section className="panel">
          <h2>{selected.title}</h2>
          <p>
            {selected.partyAName} ↔ {selected.partyBName} ·{" "}
            {money(selected.valueMinor, selected.currency)} · {selected.status}
            {selected.signedAt ? ` · ${ph("podpisana")}` : ""}
          </p>
          <div>
            <button type="button" disabled={busy}
              onClick={() => void act(
                { action: "transition", contractId: selected.id, to: "negotiation" },
                ph("Przeniesiono umowę do negocjacji."))}>
              {ph("Negocjacje")}
            </button>{" "}
            <button type="button" disabled={busy}
              onClick={() => void act(
                { action: "transition", contractId: selected.id, to: "accepted" },
                ph("Zaakceptowano umowę."))}>
              {ph("Akceptuj")}
            </button>{" "}
            <button type="button" disabled={busy}
              onClick={() => void act(
                { action: "transition", contractId: selected.id, to: "active" },
                ph("Aktywowano umowę."))}>
              {ph("Aktywuj")}
            </button>{" "}
            <button type="button" disabled={busy}
              onClick={() => void act(
                { action: "analyze", contractId: selected.id },
                ph("Przeanalizowano ryzyka umowy."))}>
              {ph("Analizuj ryzyka")}
            </button>{" "}
            <button type="button" onClick={() => window.print()}>
              {ph("Drukuj umowę")}
            </button>
          </div>
          <h3>{ph("Analiza ryzyk")}</h3>
          {selectedRisks.length === 0 ? (
            <p>{ph("Nie wykryto ryzyk w treści umowy.")}</p>
          ) : (
            <ul>
              {selectedRisks.map((risk) => (
                <li key={risk.id}>
                  <strong>{risk.title}</strong> ({risk.level}
                  {risk.paragraph ? `, ${risk.paragraph}` : ""}) — {risk.legalBasis}
                  {risk.quote ? <blockquote>{risk.quote}</blockquote> : null}
                  <p>{risk.recommendation}</p>
                </li>
              ))}
            </ul>
          )}
          <h3>{ph("Treść umowy")}</h3>
          <pre style={{ whiteSpace: "pre-wrap" }}>{selected.body}</pre>
          <h3>{ph("Aneks (nowa wersja)")}</h3>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void act({
                action: "amend", contractId: selected.id,
                changeNote: amendNote, body: amendBody || null,
              }, ph("Zapisano aneks jako nową wersję umowy."));
            }}
          >
            <label>{ph("Opis zmiany")}
              <input required value={amendNote}
                onChange={(e) => setAmendNote(e.target.value)} />
            </label>
            <label>{ph("Nowa treść umowy (opcjonalnie)")}
              <textarea value={amendBody}
                onChange={(e) => setAmendBody(e.target.value)} />
            </label>
            <button type="submit" disabled={busy}>{ph("Zapisz aneks")}</button>
          </form>
          <h3>{ph("Historia wersji")}</h3>
          <ul>
            {(data?.versions.filter((v) => v.contractId === selected.id) ?? []).map(
              (version) => (
                <li key={version.version}>
                  {ph("wersja {0}", String(version.version))} — {version.changeNote ?? ""}
                </li>
              ),
            )}
          </ul>
        </section>
      ) : null}

      <section className="panel">
        <h2>{ph("Terminy i zobowiązania umowne")}</h2>
        {data && data.obligations.length === 0 ? (
          <p>{ph("Brak otwartych zobowiązań umownych.")}</p>
        ) : null}
        <ul>
          {(data?.obligations ?? []).map((obligation) => (
            <li key={obligation.id}>
              {obligation.dueDate} · {obligation.title}
              {obligation.amountMinor !== null
                ? ` · ${money(obligation.amountMinor, obligation.currency)}`
                : ""}
              {obligation.recurrence ? ` · ${obligation.recurrence}` : ""}{" "}
              <button type="button" disabled={busy}
                onClick={() => void act(
                  { action: "obligation-done", obligationId: obligation.id },
                  ph("Oznaczono zobowiązanie jako wykonane."))}>
                {ph("Wykonane")}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
