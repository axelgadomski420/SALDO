"use client";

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
  "sales-invoice": "Faktura sprzedażowa",
  "purchase-invoice": "Faktura zakupowa",
  "bank-match": "Transakcja bankowa (dopasowana)",
  "public-law": "ZUS / podatek",
  "bank-fee": "Opłata bankowa",
};

const KIND_LABELS: Record<string, string> = {
  asset: "Aktywa",
  liability: "Pasywa",
  equity: "Kapitał",
  revenue: "Przychody",
  expense: "Koszty",
  settlement: "Rozrachunki",
};

function zl(minor: number): string {
  return formatMoney(money(minor, "PLN"));
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Żądanie nie powiodło się.");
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
        setError(caught instanceof Error ? caught.message : "Nie udało się wczytać księgowości.");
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
      setError(caught instanceof Error ? caught.message : "Operacja nie powiodła się.");
    } finally {
      setBusy(false);
    }
  }

  const expenseAccounts = accounts.filter((a) => a.kind === "expense");

  return (
    <main className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label="Nawigacja">
          <Link href="/">Pulpit</Link>
          <Link href="/future">Future</Link>
          <Link href="/taxes">Podatki</Link>
          <Link href="/banking">Bankowość</Link>
          <Link href="/invoices">Faktury</Link>
          <Link href="/agents">Agenci</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">SALDO ACCOUNTING</p>
        <h1>Księgowość, która proponuje — Ty zatwierdzasz.</h1>
        <p className="lede">
          SALDO przygotowuje dekretację z faktur, dokumentów i transakcji
          regułami deterministycznymi, z uzasadnieniem i dowodami. Wpis do
          księgi powstaje dopiero po Twoim zatwierdzeniu i walidacji bilansu;
          korekta jest zawsze wpisem odwracającym, a zamknięty okres jest
          nieedytowalny.
        </p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 16 }}>
        {organizations.length > 1 ? (
          <label className="field" style={{ minWidth: 280 }}>
            <span>Organizacja</span>
            <select
              value={organizationId}
              onChange={(event) => {
                setOrganizationId(event.target.value);
                void load(event.target.value, period).catch((caught: unknown) =>
                  setError(caught instanceof Error ? caught.message : "Błąd wczytywania."),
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
          <span>Okres rejestrów (RRRR-MM)</span>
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
            return `Wczytano rejestry za okres ${period}.`;
          })}
        >
          Pokaż okres
        </button>
      </div>

      <section className="panel">
        <h2>Propozycje dekretacji do zatwierdzenia</h2>
        <button
          className="button"
          disabled={busy || !organizationId}
          onClick={() => void act(async () => {
            const result = await fetchJson<{ created: number; considered: number }>(
              "/api/accounting/proposals/generate",
              post({ organizationId }),
            );
            return `Wygenerowano ${result.created} nowych propozycji (rozważono źródeł: ${result.considered}; istniejące pominięto).`;
          })}
        >
          Generuj propozycje z faktur i transakcji
        </button>
        {proposals.length === 0 ? (
          <EmptyState
            title="Brak propozycji dekretacji"
            description="Propozycje powstaną z faktur sprzedażowych i zakupowych (także zaimportowanych historycznie) oraz dopasowanych transakcji bankowych. Jeśli księgi są puste, zacznij od danych startowych w onboardingu, a potem wygeneruj propozycje przyciskiem powyżej."
            actionHref="/onboarding?step=data"
            actionLabel="Dodaj dane startowe"
            secondaryHref="/documents"
            secondaryLabel="Dodaj dokument"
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
                    Data: {proposal.entryDate} · Pewność reguły:{" "}
                    {Math.round(proposal.confidence * 100)}%
                  </p>
                  <table>
                    <thead>
                      <tr><th>Konto</th><th>Wn</th><th>Ma</th></tr>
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
                      <span>Konto kosztu (możesz zmienić przed zatwierdzeniem)</span>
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
                    <span>Powód odrzucenia (wymagany przy odrzuceniu)</span>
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
                        return "Zaksięgowano wpis do księgi.";
                      })}
                    >
                      Zatwierdź i zaksięguj
                    </button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() => void act(async () => {
                        await fetchJson(
                          `/api/accounting/proposals/${proposal.id}/reject`,
                          post({ organizationId, reason: reasons[proposal.id] ?? "" }),
                        );
                        return "Propozycja odrzucona; wynik zapisano w pamięci doświadczeń.";
                      })}
                    >
                      Odrzuć
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>Księga wpisów</h2>
        {entries.length === 0 ? (
          <EmptyState
            title="Księga jest jeszcze pusta"
            description="Pierwszy wpis pojawi się po zatwierdzeniu propozycji dekretacji powyżej. SALDO nigdy nie księguje bez zatwierdzenia człowieka — propozycja to nie księgowanie."
            actionHref="/onboarding?step=activation"
            actionLabel="Aktywuj plan kont i agentów"
          />
        ) : (
          <ul className="modules">
            {entries.map((entry) => (
              <li key={entry.id} className="module-card">
                <div>
                  <strong>{entry.description}</strong>
                  <span className="badge badge-foundation">
                    {entry.period} · {entry.status === "reversed" ? "odwrócony" : "zaksięgowany"}
                    {entry.reversesEntryId ? " · wpis odwracający" : ""}
                  </span>
                  <p>Data: {entry.entryDate ?? "—"}</p>
                  <table>
                    <thead>
                      <tr><th>Konto</th><th>Wn</th><th>Ma</th></tr>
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
                        placeholder="Powód korekty (wpis odwracający)"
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
                          return "Utworzono wpis odwracający.";
                        })}
                      >
                        Odwróć wpis
                      </button>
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
            <h2>Rejestry VAT — {registers.period}</h2>
            <p>
              Różnica VAT należny − naliczony: {zl(registers.vatDifferenceMinor)}.
              Zgodność z Tax Engine:{" "}
              {registers.taxEngineVat
                ? registers.taxEngineVat.consistent
                  ? "zgodny (z tolerancją zaokrąglenia do pełnych złotych)"
                  : `NIEZGODNY (różnica ${zl(registers.taxEngineVat.differenceMinor)})`
                : "brak porównania (Tax Engine niedostępny dla okresu)"}
              .
            </p>
            <h3>Rejestr sprzedaży (VAT należny {zl(registers.vatSales.totalVatMinor)})</h3>
            {registers.vatSales.rows.length === 0 ? (
              <p className="status-empty">Brak faktur sprzedażowych w okresie.</p>
            ) : (
              <table>
                <thead>
                  <tr><th>Faktura</th><th>Nabywca</th><th>Data</th><th>Źródło</th><th>Netto</th><th>VAT</th><th>Brutto</th></tr>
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
              Sumy per stawka:{" "}
              {registers.vatSales.byRate
                .map((t) => `${t.rate}%: netto ${zl(t.netMinor)}, VAT ${zl(t.vatMinor)}`)
                .join(" · ") || "brak"}
            </p>
            <h3>Rejestr zakupów (VAT naliczony {zl(registers.vatPurchases.totalVatMinor)})</h3>
            {registers.vatPurchases.rows.length === 0 ? (
              <p className="status-empty">Brak potwierdzonych faktur zakupowych w okresie.</p>
            ) : (
              <table>
                <thead>
                  <tr><th>Faktura</th><th>Sprzedawca</th><th>Data</th><th>Źródło</th><th>Netto</th><th>VAT</th><th>Brutto</th></tr>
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
              Sumy per stawka:{" "}
              {registers.vatPurchases.byRate
                .map((t) => `${t.rate}%: netto ${zl(t.netMinor)}, VAT ${zl(t.vatMinor)}`)
                .join(" · ") || "brak"}
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <a className="button" href={`/api/accounting/registers?organizationId=${organizationId}&period=${registers.period}&format=csv&kind=vat-sales`}>
                Eksport CSV sprzedaży
              </a>
              <a className="button" href={`/api/accounting/registers?organizationId=${organizationId}&period=${registers.period}&format=csv&kind=vat-purchases`}>
                Eksport CSV zakupów
              </a>
            </div>
          </section>

          <section className="panel">
            <h2>KPiR — {registers.period}</h2>
            {registers.kpir ? (
              <p>Źródła: {registers.kpir.sources.join("; ")}.</p>
            ) : (
              <p className="status-empty">KPiR dotyczy wyłącznie JDG.</p>
            )}
            {registers.kpir ? (
              <>
                {registers.kpir.rows.length === 0 ? (
                  <p className="status-empty">Brak pozycji KPiR w okresie.</p>
                ) : (
                  <table>
                    <thead>
                      <tr><th>Data</th><th>Opis</th><th>Przychód</th><th>Koszt</th><th>Źródło</th></tr>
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
                  Razem: przychody {zl(registers.kpir.totalRevenueMinor)}, koszty{" "}
                  {zl(registers.kpir.totalCostMinor)}, dochód{" "}
                  {zl(registers.kpir.incomeMinor)}.
                </p>
                <a className="button" href={`/api/accounting/registers?organizationId=${organizationId}&period=${registers.period}&format=csv&kind=kpir`}>
                  Eksport CSV KPiR
                </a>
              </>
            ) : null}
          </section>

          <section className="panel">
            <h2>Zestawienie obrotów i sald — {registers.period}</h2>
            <p>
              Wynik okresu: przychody {zl(registers.periodResult.revenueMinor)} −
              koszty {zl(registers.periodResult.costsMinor)} ={" "}
              <strong>{zl(registers.periodResult.resultMinor)}</strong>. Bilans
              obrotów: {registers.trialBalance.balanced ? "zbilansowany" : "NIEZBILANSOWANY"}.
            </p>
            {registers.trialBalance.rows.length === 0 ? (
              <p className="status-empty">Brak zaksięgowanych wpisów w okresie.</p>
            ) : (
              <table>
                <thead>
                  <tr><th>Konto</th><th>Obroty Wn</th><th>Obroty Ma</th><th>Saldo</th></tr>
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
              Eksport CSV zestawienia
            </a>
          </section>

          <section className="panel">
            <h2>Rozrachunki</h2>
            <h3>
              Należności od odbiorców (razem {zl(registers.receivables.totalOpenMinor)})
            </h3>
            <p>
              Wiekowanie:{" "}
              {registers.receivables.aging
                .filter((bucket) => bucket.count > 0)
                .map((bucket) => `${bucket.label}: ${zl(bucket.totalMinor)} (${bucket.count})`)
                .join(" · ") || "brak otwartych pozycji"}
            </p>
            {registers.receivables.items.length === 0 ? (
              <p className="status-empty">Brak otwartych należności.</p>
            ) : (
              <table>
                <thead>
                  <tr><th>Faktura</th><th>Odbiorca</th><th>Termin</th><th>Do zapłaty</th></tr>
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
              Zobowiązania wobec dostawców (razem {zl(registers.payables.totalOpenMinor)})
            </h3>
            <p>
              Wiekowanie:{" "}
              {registers.payables.aging
                .filter((bucket) => bucket.count > 0)
                .map((bucket) => `${bucket.label}: ${zl(bucket.totalMinor)} (${bucket.count})`)
                .join(" · ") || "brak otwartych pozycji"}
            </p>
            {registers.payables.items.length === 0 ? (
              <p className="status-empty">Brak otwartych zobowiązań.</p>
            ) : (
              <table>
                <thead>
                  <tr><th>Faktura</th><th>Dostawca</th><th>Termin</th><th>Do zapłaty</th></tr>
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
        <h2>Okresy księgowe</h2>
        {periods.length === 0 ? (
          <p className="status-empty">
            Okres otworzy się automatycznie przy pierwszym księgowaniu.
          </p>
        ) : (
          <ul className="modules">
            {periods.map((item) => (
              <li key={item.period} className="module-card">
                <div>
                  <strong>{item.period}</strong>
                  <span className="badge badge-foundation">
                    {item.closedAt ? "zamknięty" : "otwarty"}
                  </span>
                  <p>
                    Wpisy: {item.entriesCount} · Propozycje oczekujące:{" "}
                    {item.proposedCount}
                    {item.closedAt ? ` · Zamknięto: ${item.closedAt.slice(0, 10)}` : ""}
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
                              !window.confirm(`${message}\n\nZamknąć mimo to?`)) {
                            throw caught;
                          }
                          await fetchJson("/api/accounting/periods", post({
                            organizationId, period: item.period, force: true,
                          }));
                        }
                        return `Okres ${item.period} zamknięty; otwarto kolejny.`;
                      })}
                    >
                      Zamknij okres
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>Plan kont</h2>
        <table>
          <thead>
            <tr><th>Kod</th><th>Nazwa</th><th>Rodzaj</th><th>Systemowe</th></tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.code}>
                <td>{account.code}</td>
                <td>{account.name}</td>
                <td>{KIND_LABELS[account.kind] ?? account.kind}</td>
                <td>{account.isSystem ? "tak" : "własne"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          <input
            placeholder="Kod (np. 407)"
            value={newAccount.code}
            onChange={(event) => setNewAccount((prev) => ({ ...prev, code: event.target.value }))}
          />
          <input
            placeholder="Nazwa konta"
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
              return "Dodano konto do planu kont.";
            })}
          >
            Dodaj konto
          </button>
        </div>
      </section>

      <section className="panel">
        <h2>Reguły kontrahent → konto kosztu</h2>
        <p>
          Reguły powstają z Twoich zatwierdzonych dekretacji i są jawne:
          możesz je usunąć w każdej chwili. To doświadczenie księgowe, nie
          czarna skrzynka.
        </p>
        {rules.length === 0 ? (
          <p className="status-empty">Brak nauczonych reguł.</p>
        ) : (
          <ul className="modules">
            {rules.map((rule) => (
              <li key={rule.counterpartyKey} className="module-card">
                <div>
                  <strong>{rule.counterpartyLabel ?? rule.counterpartyKey}</strong>
                  <p>
                    → {rule.costAccountCode} {accountName(rule.costAccountCode)} ·
                    źródło: zatwierdzona dekretacja · aktualizacja:{" "}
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
                      return "Usunięto regułę dekretacji.";
                    })}
                  >
                    Usuń regułę
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

