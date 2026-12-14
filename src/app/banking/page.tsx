"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { formatMoney } from "@/domain/money";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Connection {
  id: string;
  provider: string;
  providerName: string | null;
  status: string;
  consentExpiresAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
}

interface Account {
  id: string;
  ibanMasked: string | null;
  name: string | null;
  currency: string;
  balanceMinor: number | null;
  availableBalanceMinor: number | null;
}

interface Transaction {
  id: string;
  bookingDate: string;
  amountMinor: number;
  currency: string;
  counterpartyName: string | null;
  counterpartyAccountMasked: string | null;
  title: string;
  category: string;
  matchStatus: string;
}

interface Match {
  id: string;
  score: number;
  reasons: string[];
  transaction: {
    bookingDate: string;
    amountMinor: number;
    currency: string;
    counterpartyName: string | null;
    title: string;
  };
  target: { kind: string; label: string };
}

const CATEGORY_LABELS: Record<string, string> = {
  zus: "ZUS",
  get tax_office() { return ph("Urząd skarbowy"); },
  get payroll() { return ph("Wynagrodzenia"); },
  get bank_fees() { return ph("Opłaty bankowe"); },
  get own_transfer() { return ph("Przelew własny"); },
  get other() { return ph("Inne"); },
};

const CONNECTION_LABELS: Record<string, string> = {
  get pending() { return ph("Oczekuje na zgodę w banku"); },
  get active() { return ph("Aktywne"); },
  get expired() { return ph("Zgoda wygasła"); },
  get error() { return ph("Błąd"); },
};

function money(minor: number | null, currency: string): string {
  if (minor === null) return "—";
  const code = ["PLN", "EUR", "USD"].includes(currency)
    ? (currency as "PLN" | "EUR" | "USD")
    : "PLN";
  return formatMoney({ minor, currency: code });
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) {
    throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  }
  return data;
}

export default function BankingPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [providerConfigured, setProviderConfigured] = useState(false);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [category, setCategory] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const loadAll = useCallback(async (orgId: string, categoryFilter = "") => {
    if (!orgId) return;
    const query = `organizationId=${encodeURIComponent(orgId)}`;
    const [connectionsData, accountsData, transactionsData, matchesData] =
      await Promise.all([
        fetchJson<{ providerConfigured: boolean; connections: Connection[] }>(
          `/api/banking/connections?${query}`,
        ),
        fetchJson<{ accounts: Account[] }>(`/api/banking/accounts?${query}`),
        fetchJson<{ transactions: Transaction[] }>(
          `/api/banking/transactions?${query}${
            categoryFilter ? `&category=${categoryFilter}` : ""
          }`,
        ),
        fetchJson<{ matches: Match[] }>(`/api/banking/matches?${query}`),
      ]);
    setProviderConfigured(connectionsData.providerConfigured);
    setConnections(connectionsData.connections);
    setAccounts(accountsData.accounts);
    setTransactions(transactionsData.transactions);
    setMatches(matchesData.matches);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        // Returning from the provider consent flow: finish the callback
        // before loading, so the fresh connection and its first sync show.
        const params = new URLSearchParams(window.location.search);
        const returnOrg = params.get("organizationId");
        const state = params.get("state");
        const orgId =
          returnOrg && orgs.some((org) => org.id === returnOrg)
            ? returnOrg
            : (orgs[0]?.id ?? "");
        setOrganizationId(orgId);
        if (orgId && state) {
          setBusy("callback");
          try {
            const result = await fetchJson<{
              connection: Connection;
              sync: { transactionsNew: number } | null;
            }>("/api/banking/callback", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ organizationId: orgId, state }),
            });
            setNotice(
              result.connection.status === "active"
                ? ph("Bank połączony. Pierwsza synchronizacja: {0} nowych transakcji.", result.sync?.transactionsNew ?? 0)
                : ph("Dostawca nie potwierdził jeszcze aktywnego połączenia. Jeśli ukończyłeś zgodę w banku, spróbuj ponownie za chwilę."),
            );
            window.history.replaceState(null, "", "/banking");
          } finally {
            setBusy(null);
          }
        }
        if (orgId) await loadAll(orgId);
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : ph("Brak połączenia z serwerem SALDO."),
        );
      }
    })();
  }, [loadAll]);

  async function run(action: string, work: () => Promise<string>) {
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      setNotice(await work());
      await loadAll(organizationId, category);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : ph("Operacja nie powiodła się."),
      );
    } finally {
      setBusy(null);
    }
  }

  async function onConnect() {
    await run("connect", async () => {
      const result = await fetchJson<{ connectUrl: string }>(
        "/api/banking/connections",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId }),
        },
      );
      window.location.href = result.connectUrl;
      return ph("Przekierowanie do zgody w banku…");
    });
  }

  async function onSync() {
    await run("sync", async () => {
      const result = await fetchJson<{
        sync: {
          accounts: number;
          transactionsNew: number;
          transactionsDuplicate: number;
          matchesProposed: number;
        };
      }>("/api/banking/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId }),
      });
      return ph("Synchronizacja: {0} rachunków, {1} nowych transakcji, {2} duplikatów, {3} propozycji dopasowań.", result.sync.accounts, result.sync.transactionsNew, result.sync.transactionsDuplicate, result.sync.matchesProposed);
    });
  }

  async function onImport(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    await run("import", async () => {
      const form = new FormData();
      form.set("organizationId", organizationId);
      form.set("file", file);
      const result = await fetchJson<{
        report: {
          documentEvidenceId: string;
          documentDuplicate: boolean;
          transactionsNew: number;
          transactionsDuplicate: number;
          matchesProposed: number;
          errors: { line: number; message: string }[];
        };
      }>("/api/banking/import", { method: "POST", body: form });
      const report = result.report;
      return (
        ph("Wyciąg przyjęty ({0}{1}): {2} nowych transakcji,", report.documentEvidenceId, report.documentDuplicate ? ph(", znany wcześniej") : "", report.transactionsNew) +
        ph("{0} duplikatów,", report.transactionsDuplicate) +
        ph("{0} propozycji dopasowań", report.matchesProposed) +
        (report.errors.length
          ? ph(". Błędy wierszy: {0}", report.errors
              .map((entry) => `wiersz ${entry.line}: ${entry.message}`)
              .join("; "))
          : ".")
      );
    });
  }

  async function onDecide(matchId: string, decision: "confirmed" | "rejected") {
    await run(`match-${matchId}`, async () => {
      await fetchJson("/api/banking/matches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, matchId, decision }),
      });
      return decision === "confirmed"
        ? ph("Dopasowanie potwierdzone. Nic nie zostało zaksięgowane automatycznie.")
        : ph("Propozycja odrzucona.");
    });
  }

  async function onPropose() {
    await run("propose", async () => {
      const result = await fetchJson<{ proposed: number }>(
        "/api/banking/matches",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId, action: "propose" }),
        },
      );
      return ph("Wygenerowano {0} nowych propozycji dopasowań.", result.proposed);
    });
  }

  const activeConnection = connections.find(
    (connection) => connection.status === "active",
  );

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <a href="/invoices">{ph("Faktury")}</a>
          <a href="/documents">{ph("Dokumenty")}</a>
          <a href="/integrations/ksef">KSeF</a>
          <Link href="/">{ph("Pulpit")}</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO BANKING · tylko odczyt")}</p>
        <h1>{ph("Rachunki i transakcje")}</h1>
        <p className="lede">
          {ph("SALDO czyta salda i transakcje po zgodzie udzielonej w Twoim banku albo z wgranego wyciągu MT940/CSV. Nie przechowujemy danych logowania do banku i nie wykonujemy płatności.")}</p>
      </section>

      {error && <p className="form-error">{error}</p>}
      {notice && <p className="form-ok">{notice}</p>}

      <section className="card">
        <label className="field">
          <span>{ph("Organizacja")}</span>
          <select
            value={organizationId}
            onChange={(event) => {
              setOrganizationId(event.target.value);
              void loadAll(event.target.value, category).catch((caught) =>
                setError(
                  caught instanceof Error ? caught.message : ph("Błąd ładowania."),
                ),
              );
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.legalName}
              </option>
            ))}
          </select>
        </label>
        {organizations.length === 0 && (
          <p className="status-empty">
            {ph("Brak organizacji.")}{" "}<Link href="/onboarding">{ph("Załóż organizację")}</Link>{ph(", aby podłączyć bank lub wgrać wyciąg.")}</p>
        )}

        <h2 className="section-title">{ph("Połączenie z bankiem")}</h2>
        {!providerConfigured && (
          <p className="status-empty">
            {ph("Dostawca bankowy nie jest skonfigurowany na serwerze. Import wyciągu poniżej działa bez dostawcy.")}</p>
        )}
        {connections.length === 0 ? (
          <p className="status-empty">{ph("Brak połączeń bankowych.")}</p>
        ) : (
          <ul className="modules">
            {connections.map((connection) => (
              <li key={connection.id}>
                <div>
                  <strong>
                    {connection.providerName ?? connection.provider}
                  </strong>
                  <span>
                    {CONNECTION_LABELS[connection.status] ?? connection.status}
                    {connection.lastSyncAt
                      ? ph("· ostatnia synchronizacja {0}", new Date(connection.lastSyncAt).toLocaleString(currentPhraseLocale()))
                      : ""}
                    {connection.consentExpiresAt
                      ? ph("· zgoda do {0}", new Date(connection.consentExpiresAt).toLocaleDateString(currentPhraseLocale()))
                      : ""}
                    {connection.lastError ? ` · ${connection.lastError}` : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <button
            className="button"
            type="button"
            disabled={!providerConfigured || !organizationId || busy !== null}
            onClick={() => void onConnect()}
          >
            {activeConnection ? ph("Połącz kolejny bank") : ph("Połącz bank")}
          </button>
          <button
            className="button"
            type="button"
            disabled={!activeConnection || busy !== null}
            onClick={() => void onSync()}
          >
            {ph("Synchronizuj teraz")}</button>
        </div>

        <h2 className="section-title">{ph("Import wyciągu MT940 / CSV")}</h2>
        <form onSubmit={onImport} style={{ display: "grid", gap: 12 }}>
          <label className="field">
            <span>{ph("Plik wyciągu (.sta, .mt940, .csv)")}</span>
            <input
              type="file"
              accept=".sta,.mt940,.csv,.txt"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </label>
          <button
            className="button"
            type="submit"
            disabled={!file || !organizationId || busy !== null}
          >
            {ph("Importuj wyciąg")}</button>
        </form>
      </section>

      <section aria-labelledby="accounts-heading">
        <h2 id="accounts-heading" className="section-title">
          {ph("Rachunki")}</h2>
        {accounts.length === 0 ? (
          <p className="status-empty">
            {ph("Brak rachunków. Połącz bank albo wgraj wyciąg — SALDO nie pokazuje przykładowych sald.")}</p>
        ) : (
          <div className="plans">
            {accounts.map((account) => (
              <article key={account.id} className="plan">
                <h3>{account.name ?? ph("Rachunek")}</h3>
                <p className="audience">{account.ibanMasked ?? "—"}</p>
                <p className="price">
                  {money(account.balanceMinor, account.currency)}
                </p>
                {account.availableBalanceMinor !== null && (
                  <p className="audience">
                    {ph("Dostępne:")}{" "}
                    {money(account.availableBalanceMinor, account.currency)}
                  </p>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="matches-heading">
        <h2 id="matches-heading" className="section-title">
          {ph("Propozycje dopasowań do faktur")}</h2>
        {matches.length === 0 ? (
          <p className="status-empty">
            {ph("Brak propozycji. Dopasowanie wymaga zgodnej co do grosza kwoty brutto; numer faktury w tytule przelewu podnosi pewność.")}</p>
        ) : (
          <ul className="modules">
            {matches.map((match) => (
              <li key={match.id}>
                <div>
                  <strong>
                    {money(match.transaction.amountMinor, match.transaction.currency)}{" "}
                    · {match.target.label} {" "}{ph("· pewność")}{" "}{match.score}%
                  </strong>
                  <span>
                    {match.transaction.bookingDate} ·{" "}
                    {match.transaction.counterpartyName ?? "—"} ·{" "}
                    {match.transaction.title} · {match.reasons.join("; ")}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    className="button"
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void onDecide(match.id, "confirmed")}
                  >
                    {ph("Potwierdź")}</button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void onDecide(match.id, "rejected")}
                  >
                    {ph("Odrzuć")}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <button
          className="button"
          type="button"
          disabled={!organizationId || busy !== null}
          onClick={() => void onPropose()}
          style={{ marginTop: 12 }}
        >
          {ph("Szukaj dopasowań")}</button>
      </section>

      <section aria-labelledby="transactions-heading">
        <h2 id="transactions-heading" className="section-title">
          {ph("Transakcje")}</h2>
        <label className="field" style={{ maxWidth: 320, marginBottom: 16 }}>
          <span>{ph("Kategoria")}</span>
          <select
            value={category}
            onChange={(event) => {
              setCategory(event.target.value);
              void loadAll(organizationId, event.target.value).catch(
                (caught) =>
                  setError(
                    caught instanceof Error ? caught.message : ph("Błąd ładowania."),
                  ),
              );
            }}
          >
            <option value="">{ph("Wszystkie")}</option>
            {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {transactions.length === 0 ? (
          <p className="status-empty">{ph("Brak transakcji.")}</p>
        ) : (
          <ul className="modules">
            {transactions.map((tx) => (
              <li key={tx.id}>
                <div>
                  <strong>
                    {money(tx.amountMinor, tx.currency)} ·{" "}
                    {tx.counterpartyName ?? ph("Kontrahent nieznany")}
                  </strong>
                  <span>
                    {tx.bookingDate} · {CATEGORY_LABELS[tx.category] ?? tx.category}
                    {tx.counterpartyAccountMasked
                      ? ` · ${tx.counterpartyAccountMasked}`
                      : ""}{" "}
                    · {tx.title}
                    {tx.matchStatus === "confirmed"
                      ? ph("· dopasowana do faktury")
                      : tx.matchStatus === "proposed"
                        ? ph("· propozycja dopasowania")
                        : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
