"use client";

import HelpLink from "@/app/HelpLink";
import VirtualList from "@/app/VirtualList";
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
  consentExpiresEstimated: boolean;
  consentAlertLevel: string;
  consentDaysLeft: number | null;
  syncIntervalHours: number;
  nextSyncAt: string | null;
  syncFailures: number;
  lastSyncAt: string | null;
  lastError: string | null;
}

interface ProviderStatus {
  id: string;
  label: string;
  configured: boolean;
  minSyncIntervalHours: number;
}

interface CategoryRule {
  id: string;
  matchKind: string;
  displayValue: string;
  category: string;
  status: string;
  origin: string;
  evidenceCount: number;
  hitCount: number;
  shadowHitCount: number;
  shadowAgreeCount: number;
}

interface SyncRun {
  id: string;
  trigger: string;
  status: string;
  error: string | null;
  startedAt: string;
}

interface Account {
  id: string;
  ibanMasked: string | null;
  name: string | null;
  currency: string;
  balanceMinor: number | null;
  availableBalanceMinor: number | null;
  balanceUpdatedAt: string | null;
  balanceSource: string | null;
  isForeignCurrency: boolean;
  lastTransactionAt: string | null;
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
  categorySource: string;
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
  get revoked() { return ph("Zgoda odwołana"); },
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
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [providerId, setProviderId] = useState("");
  const [rules, setRules] = useState<CategoryRule[]>([]);
  const [syncRuns, setSyncRuns] = useState<SyncRun[]>([]);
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
    const [connectionsData, rulesData, accountsData, transactionsData, matchesData] =
      await Promise.all([
        fetchJson<{
          providerConfigured: boolean;
          providers: ProviderStatus[];
          connections: Connection[];
        }>(`/api/banking/connections?${query}`),
        fetchJson<{ rules: CategoryRule[]; syncRuns: SyncRun[] }>(
          `/api/banking/category-rules?${query}`,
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
    setProviders(connectionsData.providers ?? []);
    setRules(rulesData.rules ?? []);
    setSyncRuns(rulesData.syncRuns ?? []);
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
        const redirectionId = params.get("redirectionId");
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
              body: JSON.stringify({
                organizationId: orgId,
                state,
                ...(redirectionId ? { redirectionId } : {}),
              }),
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
          body: JSON.stringify({
            organizationId,
            ...(providerId ? { providerId } : {}),
          }),
        },
      );
      window.location.href = result.connectUrl;
      return ph("Przekierowanie do zgody w banku…");
    });
  }

  async function onRevoke(connectionId: string) {
    await run(`revoke-${connectionId}`, async () => {
      const result = await fetchJson<{
        providerRevoked: boolean;
        providerError: string | null;
      }>(`/api/banking/connections/${connectionId}/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId }),
      });
      return result.providerRevoked
        ? ph("Zgoda odwołana u dostawcy i w SALDO. Synchronizacja zatrzymana.")
        : ph("Zgoda odwołana w SALDO; u dostawcy: {0}", result.providerError ?? ph("brak potwierdzenia"));
    });
  }

  async function onSyncInterval(connectionId: string, hours: number) {
    await run(`interval-${connectionId}`, async () => {
      await fetchJson(`/api/banking/connections/${connectionId}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, syncIntervalHours: hours }),
      });
      return ph("Harmonogram synchronizacji OPERATORA zaktualizowany (co {0} h).", hours);
    });
  }

  async function onCorrectCategory(txId: string, newCategory: string) {
    await run(`category-${txId}`, async () => {
      const result = await fetchJson<{
        rule: CategoryRule | null;
      }>(`/api/banking/transactions/${txId}/category`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, category: newCategory }),
      });
      return result.rule
        ? ph("Kategoria poprawiona. Jawna reguła dla tego kontrahenta jest aktywna — kolejne transakcje sklasyfikują się automatycznie. Regułę możesz wyłączyć lub usunąć poniżej.")
        : ph("Kategoria poprawiona. Korekta zapisana jako dowód uczenia (reguła tytułowa wymaga progu dowodów i akceptacji w module Uczenie).");
    });
  }

  async function onRuleStatus(ruleId: string, status: string) {
    await run(`rule-${ruleId}`, async () => {
      await fetchJson(`/api/banking/category-rules/${ruleId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, status }),
      });
      return ph("Status reguły kategoryzacji zaktualizowany.");
    });
  }

  async function onRuleDelete(ruleId: string) {
    await run(`rule-delete-${ruleId}`, async () => {
      await fetchJson(
        `/api/banking/category-rules/${ruleId}?organizationId=${encodeURIComponent(organizationId)}`,
        { method: "DELETE" },
      );
      return ph("Reguła kategoryzacji usunięta. Wcześniejsze kategoryzacje zachowują pochodzenie.");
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
        <HelpLink taskId="connect-bank" />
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
        {providers.length > 0 && (
          <label className="field" style={{ maxWidth: 420, marginBottom: 16 }}>
            <span>{ph("Dostawca Open Banking (wybór per połączenie)")}</span>
            <select
              value={providerId}
              onChange={(event) => setProviderId(event.target.value)}
            >
              <option value="">{ph("Domyślny skonfigurowany")}</option>
              {providers.map((provider) => (
                <option
                  key={provider.id}
                  value={provider.id}
                  disabled={!provider.configured}
                >
                  {provider.label}
                  {provider.configured
                    ? ""
                    : ph(" — nieskonfigurowany na serwerze")}
                </option>
              ))}
            </select>
          </label>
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
                      ? ph("· zgoda do {0}", new Date(connection.consentExpiresAt).toLocaleDateString(currentPhraseLocale())) +
                        (connection.consentExpiresEstimated
                          ? ph(" (maksimum PSD2 180 dni, bank może skrócić)")
                          : "")
                      : ""}
                    {connection.consentDaysLeft !== null &&
                    connection.status === "active"
                      ? ph("· pozostało {0} dni zgody", connection.consentDaysLeft)
                      : ""}
                    {connection.syncFailures > 0
                      ? ph("· nieudane synchronizacje z rzędu: {0}", connection.syncFailures)
                      : ""}
                    {connection.lastError ? ` · ${connection.lastError}` : ""}
                  </span>
                  {(connection.consentAlertLevel === "warning" ||
                    connection.consentAlertLevel === "critical" ||
                    connection.consentAlertLevel === "expired") && (
                    <span className="form-error">
                      {ph("Zgoda PSD2 wymaga odnowienia w banku (SCA właściciela rachunku) — SALDO nie może odnowić jej samodzielnie.")}
                    </span>
                  )}
                </div>
                {connection.status === "active" && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <label className="field">
                      <span>{ph("Synchronizacja OPERATORA co (h)")}</span>
                      <select
                        value={connection.syncIntervalHours}
                        disabled={busy !== null}
                        onChange={(event) =>
                          void onSyncInterval(
                            connection.id,
                            Number(event.target.value),
                          )
                        }
                      >
                        {[6, 12, 24, 48, 168].map((hours) => (
                          <option key={hours} value={hours}>
                            {hours}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      className="button"
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void onRevoke(connection.id)}
                    >
                      {ph("Odwołaj zgodę")}
                    </button>
                  </div>
                )}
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
                <p className="audience">
                  {account.isForeignCurrency
                    ? ph("Rachunek walutowy ({0}). ", account.currency)
                    : ""}
                  {account.balanceUpdatedAt
                    ? ph("Saldo z {0}, źródło: {1}.", new Date(account.balanceUpdatedAt).toLocaleString(currentPhraseLocale()), account.balanceSource ?? "—")
                    : ph("Brak daty salda.")}
                  {account.lastTransactionAt
                    ? ph(" Ostatnia transakcja: {0}.", account.lastTransactionAt)
                    : ""}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="rules-heading">
        <h2 id="rules-heading" className="section-title">
          {ph("Reguły kategoryzacji (samouczenie)")}
        </h2>
        <p className="status-empty">
          {ph("Reguły są jawne i usuwalne. Korekta kategorii transakcji z kontrahentem tworzy regułę aktywną; tryb shadow tylko liczy trafienia bez stosowania. Kategorie ustawowe (ZUS, urząd skarbowy) zawsze mają pierwszeństwo.")}
        </p>
        {rules.length === 0 ? (
          <p className="status-empty">{ph("Brak reguł kategoryzacji.")}</p>
        ) : (
          <ul className="modules">
            {rules.map((rule) => (
              <li key={rule.id}>
                <div>
                  <strong>
                    {rule.displayValue} →{" "}
                    {CATEGORY_LABELS[rule.category] ?? rule.category}
                  </strong>
                  <span>
                    {rule.matchKind === "title_contains"
                      ? ph("wg tytułu")
                      : rule.matchKind === "counterparty_account"
                        ? ph("wg rachunku kontrahenta")
                        : ph("wg kontrahenta")}
                    {" · "}
                    {rule.status === "active"
                      ? ph("aktywna")
                      : rule.status === "shadow"
                        ? ph("shadow (tylko liczenie)")
                        : ph("wyłączona")}
                    {ph("· dowody: {0}, trafienia: {1}", rule.evidenceCount, rule.hitCount)}
                    {rule.shadowHitCount > 0
                      ? ph(", shadow: {0} trafień, {1} zgodnych", rule.shadowHitCount, rule.shadowAgreeCount)
                      : ""}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    className="button"
                    type="button"
                    disabled={busy !== null || rule.status === "active"}
                    onClick={() => void onRuleStatus(rule.id, "active")}
                  >
                    {ph("Aktywuj")}
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy !== null || rule.status === "shadow"}
                    onClick={() => void onRuleStatus(rule.id, "shadow")}
                  >
                    {ph("Shadow")}
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy !== null || rule.status === "disabled"}
                    onClick={() => void onRuleStatus(rule.id, "disabled")}
                  >
                    {ph("Wyłącz")}
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void onRuleDelete(rule.id)}
                  >
                    {ph("Usuń regułę")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {syncRuns.length > 0 && (
          <>
            <h3 className="section-title">{ph("Ostatnie synchronizacje")}</h3>
            <ul className="modules">
              {syncRuns.slice(0, 5).map((run) => (
                <li key={run.id}>
                  <div>
                    <span>
                      {new Date(run.startedAt).toLocaleString(
                        currentPhraseLocale(),
                      )}{" "}
                      · {run.trigger} ·{" "}
                      {run.status === "ok" ? ph("udana") : ph("błąd")}
                      {run.error ? ` · ${run.error}` : ""}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </>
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
          <VirtualList
            items={transactions}
            getKey={(tx) => tx.id}
            estimatedRowHeight={120}
            ariaLabel={ph("Transakcje bankowe")}
            renderItem={(tx) => (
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
                    {tx.categorySource === "learned-rule"
                      ? ph("· kategoria z reguły")
                      : tx.categorySource === "user"
                        ? ph("· kategoria ręczna")
                        : ""}
                  </span>
                </div>
                <label className="field">
                  <span>{ph("Popraw kategorię (uczy SALDO)")}</span>
                  <select
                    value={tx.category}
                    disabled={busy !== null}
                    onChange={(event) =>
                      void onCorrectCategory(tx.id, event.target.value)
                    }
                  >
                    {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              </li>
            )}
          />
        )}
      </section>
    </main>
  );
}
