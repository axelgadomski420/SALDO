"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Connection {
  connected: boolean;
  status?: string;
  nip?: string;
  environment?: string;
  lastVerifiedAt?: string | null;
  lastSyncAt?: string | null;
  lastError?: string | null;
}

interface SyncReport {
  days: number;
  found: number;
  downloaded: number;
  stored: number;
  duplicates: number;
  errors: { ksefNumber: string; error: string }[];
  truncated: boolean;
}

const ENVIRONMENT_LABELS: Record<string, string> = {
  test: "Testowe",
  demo: "Demo (przedprodukcyjne)",
  prod: "Produkcyjne",
};

export default function KsefIntegrationPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [connection, setConnection] = useState<Connection | null>(null);
  const [token, setToken] = useState("");
  const [environment, setEnvironment] = useState("test");
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<SyncReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async (orgId: string) => {
    if (!orgId) return;
    try {
      const response = await fetch(
        `/api/integrations/ksef?organizationId=${encodeURIComponent(orgId)}`,
      );
      const data = (await response.json().catch(() => ({}))) as {
        connection?: Connection;
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? "Nie udało się pobrać statusu KSeF.");
        return;
      }
      setConnection(data.connection ?? { connected: false });
    } catch {
      setError("Brak połączenia z serwerem SALDO.");
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch("/api/organizations");
        const data = (await response.json().catch(() => ({}))) as {
          organizations?: Organization[];
          error?: string;
        };
        if (!response.ok) {
          setError(data.error ?? "Nie udało się pobrać organizacji.");
          return;
        }
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) {
          setOrganizationId(orgs[0].id);
          await loadStatus(orgs[0].id);
        }
      } catch {
        setError("Brak połączenia z serwerem SALDO.");
      }
    })();
  }, [loadStatus]);

  async function call<T>(
    url: string,
    init: RequestInit,
    fallback: string,
  ): Promise<T | null> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(url, init);
      const data = (await response.json().catch(() => ({}))) as T & {
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? fallback);
        return null;
      }
      return data;
    } catch {
      setError("Brak połączenia z serwerem SALDO. Spróbuj ponownie.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function onConnect(event: FormEvent) {
    event.preventDefault();
    const data = await call<{ connection: Connection }>(
      "/api/integrations/ksef/connect",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, token, environment }),
      },
      "Nie udało się połączyć z KSeF.",
    );
    if (data) {
      setConnection(data.connection);
      setToken("");
      setNotice(
        "Połączono z KSeF. Token został zweryfikowany w KSeF i zapisany w postaci zaszyfrowanej.",
      );
    }
  }

  async function onSync() {
    const data = await call<{ report: SyncReport }>(
      "/api/integrations/ksef/sync",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, days }),
      },
      "Synchronizacja z KSeF nie powiodła się.",
    );
    if (data) {
      setReport(data.report);
      await loadStatus(organizationId);
    }
  }

  async function onDisconnect() {
    const data = await call<{ connection: Connection }>(
      `/api/integrations/ksef?organizationId=${encodeURIComponent(organizationId)}`,
      { method: "DELETE" },
      "Nie udało się rozłączyć KSeF.",
    );
    if (data) {
      setConnection(data.connection);
      setReport(null);
      setNotice("Rozłączono KSeF. Zapisany token został usunięty.");
    }
  }

  return (
    <main className="auth-shell" style={{ maxWidth: 720 }}>
      <header className="topbar">
        <Link
          href="/"
          className="wordmark"
          style={{ textDecoration: "none", color: "inherit" }}
        >
          SALDO
        </Link>
        <span className="stage">Integracja KSeF</span>
      </header>
      <h1>KSeF 2.0</h1>
      <p className="lede">
        Połącz token KSeF swojej organizacji, a SALDO pobierze faktury
        zakupowe jako dokumenty z Evidence ID. Token weryfikujemy prawdziwym
        uwierzytelnieniem w KSeF i przechowujemy wyłącznie zaszyfrowany —
        nigdy nie pokazujemy go ponownie.
      </p>

      {error && (
        <div className="form-error" role="alert" style={{ marginTop: 24 }}>
          {error}{" "}
          <Link href="/login" style={{ color: "var(--accent)" }}>
            Przejdź do logowania
          </Link>
        </div>
      )}
      {notice && (
        <div className="form-ok" role="status" style={{ marginTop: 24 }}>
          {notice}
        </div>
      )}

      {organizations.length === 0 && !error && (
        <div className="form-ok" role="status" style={{ marginTop: 24 }}>
          Nie masz jeszcze organizacji.{" "}
          <Link href="/onboarding" style={{ color: "var(--accent)" }}>
            Dodaj firmę lub organizację
          </Link>
          , aby połączyć KSeF.
        </div>
      )}

      {organizations.length > 0 && (
        <>
          <form className="card" onSubmit={onConnect}>
            <label className="field">
              <span>Organizacja</span>
              <select
                value={organizationId}
                onChange={(e) => {
                  setOrganizationId(e.target.value);
                  setReport(null);
                  void loadStatus(e.target.value);
                }}
              >
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.legalName}
                  </option>
                ))}
              </select>
            </label>

            {connection?.connected ? (
              <div className="form-ok" role="status">
                Połączono z KSeF ({ENVIRONMENT_LABELS[connection.environment ?? ""] ?? connection.environment}),
                NIP {connection.nip}.
                {connection.lastSyncAt
                  ? ` Ostatnia synchronizacja: ${new Date(connection.lastSyncAt).toLocaleString("pl-PL")}.`
                  : " Synchronizacji jeszcze nie było."}
                {connection.lastError
                  ? ` Ostatni błąd: ${connection.lastError}`
                  : ""}
              </div>
            ) : (
              <div className="form-error" role="status">
                KSeF nie jest połączony dla tej organizacji.
                {connection?.lastError
                  ? ` Ostatni błąd: ${connection.lastError}`
                  : ""}
              </div>
            )}

            <label className="field">
              <span>Środowisko KSeF</span>
              <select
                value={environment}
                onChange={(e) => setEnvironment(e.target.value)}
              >
                <option value="test">Testowe</option>
                <option value="demo">Demo (przedprodukcyjne)</option>
                <option value="prod">Produkcyjne</option>
              </select>
            </label>
            <label className="field">
              <span>
                Token KSeF (z uprawnieniem odczytu faktur; wygenerujesz go w
                Aplikacji Podatnika KSeF)
              </span>
              <input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Wklej token KSeF"
              />
            </label>
            <button className="button" type="submit" disabled={busy || !token}>
              {busy ? "Weryfikacja w KSeF…" : "Połącz i zweryfikuj token"}
            </button>
            {connection?.connected && (
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => void onDisconnect()}
              >
                Rozłącz KSeF
              </button>
            )}
          </form>

          {connection?.connected && (
            <section className="card" aria-label="Synchronizacja faktur">
              <label className="field">
                <span>Faktury zakupowe z ostatnich dni (1–90)</span>
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                />
              </label>
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => void onSync()}
              >
                {busy ? "Synchronizacja…" : "Pobierz faktury zakupowe z KSeF"}
              </button>
              {report && (
                <div className="form-ok" role="status">
                  Znaleziono {report.found} faktur z ostatnich {report.days}{" "}
                  dni: zapisano {report.stored} nowych, duplikatów{" "}
                  {report.duplicates}, błędów {report.errors.length}.
                  {report.truncated
                    ? " Wynik został przycięty limitem — zawęź zakres dni lub powtórz synchronizację."
                    : ""}{" "}
                  <Link href="/documents" style={{ color: "var(--accent)" }}>
                    Zobacz dokumenty
                  </Link>
                  {report.errors.length > 0 && (
                    <ul>
                      {report.errors.map((item) => (
                        <li key={item.ksefNumber}>
                          {item.ksefNumber}: {item.error}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
