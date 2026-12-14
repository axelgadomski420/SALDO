"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatMoney, money } from "@/domain/money";
import EmptyState from "../EmptyState";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Account {
  code: string;
  name: string;
  kind: string;
  isSystem: boolean;
}

interface ProposalLine {
  accountCode: string;
  debitMinor: number;
  creditMinor: number;
}

interface Proposal {
  id: string;
  sourceType: string;
  sourceId: string;
  entryDate: string;
  description: string;
  lines: ProposalLine[];
  justification: string;
  evidence: { kind: string; id: string; label: string; evidenceId: string | null }[];
  confidence: number;
  status: string;
  costAccountCode: string | null;
  counterpartyLabel: string | null;
  journalEntryId: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

interface JournalEntry {
  id: string;
  period: string;
  entryDate: string | null;
  description: string;
  status: string;
  sourceType: string | null;
  reversesEntryId: string | null;
  reversedByEntryId: string | null;
  lines: { accountCode: string; accountName: string; debitMinor: number; creditMinor: number }[];
}

interface Period {
  period: string;
  closedAt: string | null;
  entriesCount: number;
  proposedCount: number;
}

interface Rule {
  counterpartyKey: string;
  counterpartyLabel: string | null;
  costAccountCode: string;
  costAccountName: string;
  source: string;
  updatedAt: string;
}

interface VatRegister {
  rows: {
    date: string; number: string; counterpartyName: string | null;
    counterpartyNip: string | null; netMinor: number; vatMinor: number;
    grossMinor: number; source: string; evidenceId: string | null;
  }[];
  byRate: { rate: string; netMinor: number; vatMinor: number }[];
  totalNetMinor: number;
  totalVatMinor: number;
  totalGrossMinor: number;
}

interface Settlement {
  items: {
    counterpartyName: string; counterpartyNip: string | null;
    number: string; dueDate: string; openMinor: number;
  }[];
  aging: { label: string; totalMinor: number; count: number }[];
  totalOpenMinor: number;
}

interface Registers {
  period: string;
  vatSales: VatRegister;
  vatPurchases: VatRegister;
  vatDifferenceMinor: number;
  taxEngineVat: {
    payableMinor: number | null;
    excessMinor: number;
    differenceMinor: number;
    consistent: boolean;
  } | null;
  kpir: {
    rows: { date: string; description: string; revenueMinor: number; costMinor: number; source: string }[];
    totalRevenueMinor: number;
    totalCostMinor: number;
    incomeMinor: number;
    sources: string[];
  } | null;
  trialBalance: {
    rows: {
      accountCode: string; accountName: string; kind: string;
      debitTurnoverMinor: number; creditTurnoverMinor: number;
      balanceMinor: number;
    }[];
    totalDebitTurnoverMinor: number;
    totalCreditTurnoverMinor: number;
    balanced: boolean;
  };
  periodResult: { revenueMinor: number; costsMinor: number; resultMinor: number };
  receivables: Settlement;
  payables: Settlement;
}

const SOURCE_LABELS: Record<string, string> = {
  get "sales-invoice"() { return ph("Faktura sprzedażowa"); },
  get "purchase-invoice"() { return ph("Faktura zakupowa"); },
  get "bank-match"() { return ph("Transakcja bankowa (dopasowana)"); },
  get "public-law"() { return ph("ZUS / podatek"); },
  get "bank-fee"() { return ph("Opłata bankowa"); },
};

const KIND_LABELS: Record<string, string> = {
  get asset() { return ph("Aktywa"); },
  get liability() { return ph("Pasywa"); },
  get equity() { return ph("Kapitał"); },
  get revenue() { return ph("Przychody"); },
  get expense() { return ph("Koszty"); },
  get settlement() { return ph("Rozrachunki"); },
};

function zl(minor: number): string {
  return formatMoney(money(minor, "PLN"));
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

function post(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export default function AccountingPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [registers, setRegisters] = useState<Registers | null>(null);
  const [costEdits, setCostEdits] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [newAccount, setNewAccount] = useState({ code: "", name: "", kind: "expense" });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const accountName = useCallback(
    (code: string) => accounts.find((a) => a.code === code)?.name ?? "",
    [accounts],
  );

  const load = useCallback(async (orgId: string, forPeriod: string) => {
    if (!orgId) return;
    const q = `organizationId=${encodeURIComponent(orgId)}`;
    const [acc, prop, journal, per, rul, reg] = await Promise.all([
      fetchJson<{ accounts: Account[] }>(`/api/accounting/accounts?${q}`),
      fetchJson<{ proposals: Proposal[] }>(`/api/accounting/proposals?${q}&status=proposed`),
      fetchJson<{ entries: JournalEntry[] }>(`/api/accounting/journal?${q}`),
      fetchJson<{ periods: Period[] }>(`/api/accounting/periods?${q}`),
      fetchJson<{ rules: Rule[] }>(`/api/accounting/rules?${q}`),
      fetchJson<{ registers: Registers }>(
        `/api/accounting/registers?${q}&period=${forPeriod}`,
      ),
    ]);
    setAccounts(acc.accounts);
    setProposals(prop.proposals);
    setEntries(journal.entries);
    setPeriods(per.periods);
    setRules(rul.rules);
    setRegisters(reg.registers);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const orgId = orgs[0]?.id ?? "";
        setOrganizationId(orgId);
        if (orgId) await load(orgId, new Date().toISOString().slice(0, 7));
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ph("Nie udało się wczytać księgowości."));
      }
    })();
  }, [load]);

  async function act(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const message = await action();
      setNotice(message);
      await load(organizationId, period);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  const expenseAccounts = accounts.filter((a) => a.kind === "expense");

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/future">Future</Link>
          <Link href="/taxes">{ph("Podatki")}</Link>
          <Link href="/banking">{ph("Bankowość")}</Link>
          <Link href="/invoices">{ph("Faktury")}</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO ACCOUNTING")}</p>
        <h1>{ph("Księgowość, która proponuje — Ty zatwierdzasz.")}</h1>
        <HelpLink taskId="approve-posting" />
        <p className="lede">
          {ph("SALDO przygotowuje dekretację z faktur, dokumentów i transakcji regułami deterministycznymi, z uzasadnieniem i dowodami. Wpis do księgi powstaje dopiero po Twoim zatwierdzeniu i walidacji bilansu; korekta jest zawsze wpisem odwracającym, a zamknięty okres jest nieedytowalny.")}</p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 16 }}>
        {organizations.length > 1 ? (
          <label className="field" style={{ minWidth: 280 }}>
            <span>{ph("Organizacja")}</span>
            <select
              value={organizationId}
              onChange={(event) => {
                setOrganizationId(event.target.value);
                void load(event.target.value, period).catch((caught: unknown) =>
                  setError(caught instanceof Error ? caught.message : ph("Błąd wczytywania.")),
                );
              }}
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>{org.legalName}</option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="field" style={{ minWidth: 180 }}>
          <span>{ph("Okres rejestrów (RRRR-MM)")}</span>
          <input
            value={period}
            onChange={(event) => setPeriod(event.target.value)}
            pattern="\d{4}-\d{2}"
          />
        </label>
        <button
          className="button"
          disabled={busy || !organizationId}
          onClick={() => void act(async () => {
            await load(organizationId, period);
            return ph("Wczytano rejestry za okres {0}.", period);
          })}
        >
          {ph("Pokaż okres")}</button>
      </div>

      <section className="panel">
        <h2>{ph("Propozycje dekretacji do zatwierdzenia")}</h2>
        <button
          className="button"
          disabled={busy || !organizationId}
          onClick={() => void act(async () => {
            const result = await fetchJson<{ created: number; considered: number }>(
              "/api/accounting/proposals/generate",
              post({ organizationId }),
            );
            return ph("Wygenerowano {0} nowych propozycji (rozważono źródeł: {1}; istniejące pominięto).", result.created, result.considered);
          })}
        >
          {ph("Generuj propozycje z faktur i transakcji")}</button>
        {proposals.length === 0 ? (
          <EmptyState
            title={ph("Brak propozycji dekretacji")}
            description={ph("Propozycje powstaną z faktur sprzedażowych i zakupowych (także zaimportowanych historycznie) oraz dopasowanych transakcji bankowych. Jeśli księgi są puste, zacznij od danych startowych w onboardingu, a potem wygeneruj propozycje przyciskiem powyżej.")}
            actionHref="/onboarding?step=data"
            actionLabel={ph("Dodaj dane startowe")}
            secondaryHref="/documents"
            secondaryLabel={ph("Dodaj dokument")}
          />
        ) : (
          <ul className="modules">
            {proposals.map((proposal) => (
              <li key={proposal.id} className="module-card">
                <div>
                  <strong>{proposal.description}</strong>
                  <span className="badge badge-foundation">
                    {SOURCE_LABELS[proposal.sourceType] ?? proposal.sourceType}
                  </span>
                  <p>
                    {ph("Data:")}{" "}{proposal.entryDate} {" "}{ph("· Pewność reguły:")}{" "}
                    {Math.round(proposal.confidence * 100)}%
                  </p>
                  <table>
                    <thead>
                      <tr><th>{ph("Konto")}</th><th>{ph("Wn")}</th><th>{ph("Ma")}</th></tr>
                    </thead>
                    <tbody>
                      {proposal.lines.map((line, index) => (
                        <tr key={index}>
                          <td>{line.accountCode} {accountName(line.accountCode)}</td>
                          <td>{line.debitMinor ? zl(line.debitMinor) : "—"}</td>
                          <td>{line.creditMinor ? zl(line.creditMinor) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p>{proposal.justification}</p>
                  <p>
                    Dowody:{" "}
                    {proposal.evidence.map((item) => item.evidenceId ? `${item.label} (${item.evidenceId})` : item.label).join(" · ") || "brak"}
                  </p>
                  {proposal.costAccountCode ? (
                    <label className="field" style={{ maxWidth: 420 }}>
                      <span>{ph("Konto kosztu (możesz zmienić przed zatwierdzeniem)")}</span>
                      <select
                        value={costEdits[proposal.id] ?? proposal.costAccountCode}
                        onChange={(event) =>
                          setCostEdits((prev) => ({ ...prev, [proposal.id]: event.target.value }))
                        }
                      >
                        {expenseAccounts.map((account) => (
                          <option key={account.code} value={account.code}>
                            {account.code} {account.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label className="field" style={{ maxWidth: 420 }}>
                    <span>{ph("Powód odrzucenia (wymagany przy odrzuceniu)")}</span>
                    <input
                      value={reasons[proposal.id] ?? ""}
                      onChange={(event) =>
                        setReasons((prev) => ({ ...prev, [proposal.id]: event.target.value }))
                      }
                    />
                  </label>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() => void act(async () => {
                        await fetchJson(
                          `/api/accounting/proposals/${proposal.id}/approve`,
                          post({
                            organizationId,
                            costAccountCode: costEdits[proposal.id] ?? null,
                          }),
                        );
                        return ph("Zaksięgowano wpis do księgi.");
                      })}
                    >
                      {ph("Zatwierdź i zaksięguj")}</button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() => void act(async () => {
                        await fetchJson(
                          `/api/accounting/proposals/${proposal.id}/reject`,
                          post({ organizationId, reason: reasons[proposal.id] ?? "" }),
                        );
                        return ph("Propozycja odrzucona; wynik zapisano w pamięci doświadczeń.");
                      })}
                    >
                      {ph("Odrzuć")}</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>{ph("Księga wpisów")}</h2>
        {entries.length === 0 ? (
          <EmptyState
            title={ph("Księga jest jeszcze pusta")}
            description={ph("Pierwszy wpis pojawi się po zatwierdzeniu propozycji dekretacji powyżej. SALDO nigdy nie księguje bez zatwierdzenia człowieka — propozycja to nie księgowanie.")}
            actionHref="/onboarding?step=activation"
            actionLabel={ph("Aktywuj plan kont i agentów")}
          />
        ) : (
          <ul className="modules">
            {entries.map((entry) => (
              <li key={entry.id} className="module-card">
                <div>
                  <strong>{entry.description}</strong>
                  <span className="badge badge-foundation">
                    {entry.period} · {entry.status === "reversed" ? ph("odwrócony") : ph("zaksięgowany")}
                    {entry.reversesEntryId ? ph("· wpis odwracający") : ""}
                  </span>
                  <p>{ph("Data:")}{" "}{entry.entryDate ?? "—"}</p>
                  <table>
                    <thead>
                      <tr><th>{ph("Konto")}</th><th>{ph("Wn")}</th><th>{ph("Ma")}</th></tr>
                    </thead>
                    <tbody>
                      {entry.lines.map((line, index) => (
                        <tr key={index}>
                          <td>{line.accountCode} {line.accountName}</td>
                          <td>{line.debitMinor ? zl(line.debitMinor) : "—"}</td>
                          <td>{line.creditMinor ? zl(line.creditMinor) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {entry.status === "posted" && !entry.reversesEntryId ? (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <input
                        placeholder={ph("Powód korekty (wpis odwracający)")}
                        value={reasons[`entry-${entry.id}`] ?? ""}
                        onChange={(event) =>
                          setReasons((prev) => ({ ...prev, [`entry-${entry.id}`]: event.target.value }))
                        }
                      />
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() => void act(async () => {
                          await fetchJson(
                            `/api/accounting/journal/${entry.id}/reverse`,
                            post({ organizationId, reason: reasons[`entry-${entry.id}`] ?? "" }),
                          );
                          return ph("Utworzono wpis odwracający.");
                        })}
                      >
                        {ph("Odwróć wpis")}</button>
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {registers ? (
        <>
          <section className="panel">
            <h2>{ph("Rejestry VAT —")}{" "}{registers.period}</h2>
            <p>
              {ph("Różnica VAT należny − naliczony:")}{" "}{zl(registers.vatDifferenceMinor)}{ph(". Zgodność z Tax Engine:")}{" "}
              {registers.taxEngineVat
                ? registers.taxEngineVat.consistent
                  ? ph("zgodny (z tolerancją zaokrąglenia do pełnych złotych)")
                  : ph("NIEZGODNY (różnica {0})", zl(registers.taxEngineVat.differenceMinor))
                : ph("brak porównania (Tax Engine niedostępny dla okresu)")}
              .
            </p>
            <h3>{ph("Rejestr sprzedaży (VAT należny")}{" "}{zl(registers.vatSales.totalVatMinor)})</h3>
            {registers.vatSales.rows.length === 0 ? (
              <p className="status-empty">{ph("Brak faktur sprzedażowych w okresie.")}</p>
            ) : (
              <table>
                <thead>
                  <tr><th>{ph("Faktura")}</th><th>{ph("Nabywca")}</th><th>{ph("Data")}</th><th>{ph("Źródło")}</th><th>{ph("Netto")}</th><th>VAT</th><th>{ph("Brutto")}</th></tr>
                </thead>
                <tbody>
                  {registers.vatSales.rows.map((row, index) => (
                    <tr key={index}>
                      <td>{row.number}</td><td>{row.counterpartyName ?? "—"}</td><td>{row.date}</td>
                      <td>{row.source}</td>
                      <td>{zl(row.netMinor)}</td><td>{zl(row.vatMinor)}</td><td>{zl(row.grossMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p>
              {ph("Sumy per stawka:")}{" "}
              {registers.vatSales.byRate
                .map((t) => ph("{0}%: netto {1}, VAT {2}", t.rate, zl(t.netMinor), zl(t.vatMinor)))
                .join(" · ") || "brak"}
            </p>
            <h3>{ph("Rejestr zakupów (VAT naliczony")}{" "}{zl(registers.vatPurchases.totalVatMinor)})</h3>
            {registers.vatPurchases.rows.length === 0 ? (
              <p className="status-empty">{ph("Brak potwierdzonych faktur zakupowych w okresie.")}</p>
            ) : (
              <table>
                <thead>
                  <tr><th>{ph("Faktura")}</th><th>{ph("Sprzedawca")}</th><th>{ph("Data")}</th><th>{ph("Źródło")}</th><th>{ph("Netto")}</th><th>VAT</th><th>{ph("Brutto")}</th></tr>
                </thead>
                <tbody>
                  {registers.vatPurchases.rows.map((row, index) => (
                    <tr key={index}>
                      <td>{row.number}</td><td>{row.counterpartyName ?? "—"}</td><td>{row.date}</td>
                      <td>{row.source}</td>
                      <td>{zl(row.netMinor)}</td><td>{zl(row.vatMinor)}</td><td>{zl(row.grossMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p>
              {ph("Sumy per stawka:")}{" "}
              {registers.vatPurchases.byRate
                .map((t) => ph("{0}%: netto {1}, VAT {2}", t.rate, zl(t.netMinor), zl(t.vatMinor)))
                .join(" · ") || "brak"}
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <a className="button" href={`/api/accounting/registers?organizationId=${organizationId}&period=${registers.period}&format=csv&kind=vat-sales`}>
                {ph("Eksport CSV sprzedaży")}</a>
              <a className="button" href={`/api/accounting/registers?organizationId=${organizationId}&period=${registers.period}&format=csv&kind=vat-purchases`}>
                {ph("Eksport CSV zakupów")}</a>
            </div>
          </section>

          <section className="panel">
            <h2>{ph("KPiR —")}{" "}{registers.period}</h2>
            {registers.kpir ? (
              <p>{ph("Źródła:")}{" "}{registers.kpir.sources.join("; ")}.</p>
            ) : (
              <p className="status-empty">{ph("KPiR dotyczy wyłącznie JDG.")}</p>
            )}
            {registers.kpir ? (
              <>
                {registers.kpir.rows.length === 0 ? (
                  <p className="status-empty">{ph("Brak pozycji KPiR w okresie.")}</p>
                ) : (
                  <table>
                    <thead>
                      <tr><th>{ph("Data")}</th><th>{ph("Opis")}</th><th>{ph("Przychód")}</th><th>{ph("Koszt")}</th><th>{ph("Źródło")}</th></tr>
                    </thead>
                    <tbody>
                      {registers.kpir.rows.map((row, index) => (
                        <tr key={index}>
                          <td>{row.date}</td><td>{row.description}</td>
                          <td>{row.revenueMinor ? zl(row.revenueMinor) : "—"}</td>
                          <td>{row.costMinor ? zl(row.costMinor) : "—"}</td>
                          <td>{row.source}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <p>
                  {ph("Razem: przychody")}{" "}{zl(registers.kpir.totalRevenueMinor)}{ph(", koszty")}{" "}
                  {zl(registers.kpir.totalCostMinor)}{ph(", dochód")}{" "}
                  {zl(registers.kpir.incomeMinor)}.
                </p>
                <a className="button" href={`/api/accounting/registers?organizationId=${organizationId}&period=${registers.period}&format=csv&kind=kpir`}>
                  {ph("Eksport CSV KPiR")}</a>
              </>
            ) : null}
          </section>

          <section className="panel">
            <h2>{ph("Zestawienie obrotów i sald —")}{" "}{registers.period}</h2>
            <p>
              {ph("Wynik okresu: przychody")}{" "}{zl(registers.periodResult.revenueMinor)} {" "}{ph("− koszty")}{" "}{zl(registers.periodResult.costsMinor)} ={" "}
              <strong>{zl(registers.periodResult.resultMinor)}</strong>{ph(". Bilans obrotów:")}{" "}{registers.trialBalance.balanced ? "zbilansowany" : "NIEZBILANSOWANY"}.
            </p>
            {registers.trialBalance.rows.length === 0 ? (
              <p className="status-empty">{ph("Brak zaksięgowanych wpisów w okresie.")}</p>
            ) : (
              <table>
                <thead>
                  <tr><th>{ph("Konto")}</th><th>{ph("Obroty Wn")}</th><th>{ph("Obroty Ma")}</th><th>{ph("Saldo")}</th></tr>
                </thead>
                <tbody>
                  {registers.trialBalance.rows.map((row) => (
                    <tr key={row.accountCode}>
                      <td>{row.accountCode} {row.accountName}</td>
                      <td>{zl(row.debitTurnoverMinor)}</td>
                      <td>{zl(row.creditTurnoverMinor)}</td>
                      <td>{zl(row.balanceMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <a className="button" href={`/api/accounting/registers?organizationId=${organizationId}&period=${registers.period}&format=csv&kind=trial-balance`}>
              {ph("Eksport CSV zestawienia")}</a>
          </section>

          <section className="panel">
            <h2>{ph("Rozrachunki")}</h2>
            <h3>
              {ph("Należności od odbiorców (razem")}{" "}{zl(registers.receivables.totalOpenMinor)})
            </h3>
            <p>
              Wiekowanie:{" "}
              {registers.receivables.aging
                .filter((bucket) => bucket.count > 0)
                .map((bucket) => `${bucket.label}: ${zl(bucket.totalMinor)} (${bucket.count})`)
                .join(" · ") || ph("brak otwartych pozycji")}
            </p>
            {registers.receivables.items.length === 0 ? (
              <p className="status-empty">{ph("Brak otwartych należności.")}</p>
            ) : (
              <table>
                <thead>
                  <tr><th>{ph("Faktura")}</th><th>{ph("Odbiorca")}</th><th>{ph("Termin")}</th><th>{ph("Do zapłaty")}</th></tr>
                </thead>
                <tbody>
                  {registers.receivables.items.map((row, index) => (
                    <tr key={index}>
                      <td>{row.number}</td><td>{row.counterpartyName}</td><td>{row.dueDate}</td>
                      <td>{zl(row.openMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <h3>
              {ph("Zobowiązania wobec dostawców (razem")}{" "}{zl(registers.payables.totalOpenMinor)})
            </h3>
            <p>
              Wiekowanie:{" "}
              {registers.payables.aging
                .filter((bucket) => bucket.count > 0)
                .map((bucket) => `${bucket.label}: ${zl(bucket.totalMinor)} (${bucket.count})`)
                .join(" · ") || ph("brak otwartych pozycji")}
            </p>
            {registers.payables.items.length === 0 ? (
              <p className="status-empty">{ph("Brak otwartych zobowiązań.")}</p>
            ) : (
              <table>
                <thead>
                  <tr><th>{ph("Faktura")}</th><th>{ph("Dostawca")}</th><th>{ph("Termin")}</th><th>{ph("Do zapłaty")}</th></tr>
                </thead>
                <tbody>
                  {registers.payables.items.map((row, index) => (
                    <tr key={index}>
                      <td>{row.number}</td><td>{row.counterpartyName}</td><td>{row.dueDate}</td>
                      <td>{zl(row.openMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      ) : null}

      <section className="panel">
        <h2>{ph("Okresy księgowe")}</h2>
        {periods.length === 0 ? (
          <p className="status-empty">
            {ph("Okres otworzy się automatycznie przy pierwszym księgowaniu.")}</p>
        ) : (
          <ul className="modules">
            {periods.map((item) => (
              <li key={item.period} className="module-card">
                <div>
                  <strong>{item.period}</strong>
                  <span className="badge badge-foundation">
                    {item.closedAt ? ph("zamknięty") : "otwarty"}
                  </span>
                  <p>
                    {ph("Wpisy:")}{" "}{item.entriesCount} {" "}{ph("· Propozycje oczekujące:")}{" "}
                    {item.proposedCount}
                    {item.closedAt ? ph("· Zamknięto: {0}", item.closedAt.slice(0, 10)) : ""}
                  </p>
                  {!item.closedAt ? (
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() => void act(async () => {
                        try {
                          await fetchJson("/api/accounting/periods", post({
                            organizationId, period: item.period,
                          }));
                        } catch (caught) {
                          const message = caught instanceof Error ? caught.message : "";
                          if (!message.includes("propozycji") ||
                              !window.confirm(ph("{0} Zamknąć mimo to?", message))) {
                            throw caught;
                          }
                          await fetchJson("/api/accounting/periods", post({
                            organizationId, period: item.period, force: true,
                          }));
                        }
                        return ph("Okres {0} zamknięty; otwarto kolejny.", item.period);
                      })}
                    >
                      {ph("Zamknij okres")}</button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>{ph("Plan kont")}</h2>
        <table>
          <thead>
            <tr><th>{ph("Kod")}</th><th>{ph("Nazwa")}</th><th>{ph("Rodzaj")}</th><th>{ph("Systemowe")}</th></tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.code}>
                <td>{account.code}</td>
                <td>{account.name}</td>
                <td>{KIND_LABELS[account.kind] ?? account.kind}</td>
                <td>{account.isSystem ? "tak" : ph("własne")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          <input
            placeholder={ph("Kod (np. 407)")}
            value={newAccount.code}
            onChange={(event) => setNewAccount((prev) => ({ ...prev, code: event.target.value }))}
          />
          <input
            placeholder={ph("Nazwa konta")}
            value={newAccount.name}
            onChange={(event) => setNewAccount((prev) => ({ ...prev, name: event.target.value }))}
          />
          <select
            value={newAccount.kind}
            onChange={(event) => setNewAccount((prev) => ({ ...prev, kind: event.target.value }))}
          >
            {Object.entries(KIND_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
          <button
            className="button"
            disabled={busy || !organizationId}
            onClick={() => void act(async () => {
              await fetchJson("/api/accounting/accounts", post({ organizationId, ...newAccount }));
              setNewAccount({ code: "", name: "", kind: "expense" });
              return ph("Dodano konto do planu kont.");
            })}
          >
            {ph("Dodaj konto")}</button>
        </div>
      </section>

      <section className="panel">
        <h2>{ph("Reguły kontrahent → konto kosztu")}</h2>
        <p>
          {ph("Reguły powstają z Twoich zatwierdzonych dekretacji i są jawne: możesz je usunąć w każdej chwili. To doświadczenie księgowe, nie czarna skrzynka.")}</p>
        {rules.length === 0 ? (
          <p className="status-empty">{ph("Brak nauczonych reguł.")}</p>
        ) : (
          <ul className="modules">
            {rules.map((rule) => (
              <li key={rule.counterpartyKey} className="module-card">
                <div>
                  <strong>{rule.counterpartyLabel ?? rule.counterpartyKey}</strong>
                  <p>
                    → {rule.costAccountCode} {accountName(rule.costAccountCode)} {" "}{ph("· źródło: zatwierdzona dekretacja · aktualizacja:")}{" "}
                    {rule.updatedAt.slice(0, 10)}
                  </p>
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() => void act(async () => {
                      await fetchJson("/api/accounting/rules", {
                        method: "DELETE",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({
                          organizationId, counterpartyKey: rule.counterpartyKey,
                        }),
                      });
                      return ph("Usunięto regułę dekretacji.");
                    })}
                  >
                    {ph("Usuń regułę")}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

