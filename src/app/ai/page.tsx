"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface ProviderStatus {
  id: string;
  label: string;
  configured: boolean;
  dataPolicyApproved: boolean;
  configuredModels: number;
  envHint: string;
}

interface CatalogModel {
  provider: string;
  modelId: string;
  name: string;
  contextTokens: number;
  inputModalities: string[];
  promptMicroUsdPerMillion: number | null;
  completionMicroUsdPerMillion: number | null;
  isFree: boolean;
  dataPolicyApproved: boolean;
}

interface AiStatus {
  providers: ProviderStatus[];
  catalog: { models: number; fetchedAt: string | null; cheapest: CatalogModel[] };
  budget: {
    monthlyLimitMicroUsd: number | null;
    perTaskLimitMicroUsd: number | null;
    monthSpentMicroUsd: number;
    monthRequests: number;
  };
  warning: string;
}

interface CompleteResult {
  content: string;
  provider: string;
  modelId: string;
  promptTokens: number | null;
  completionTokens: number | null;
  costMicroUsd: number | null;
  cached: boolean;
  warning: string;
}

const TASK_LABELS: Record<string, string> = {
  classification: "Klasyfikacja",
  extraction: "Ekstrakcja danych",
  reasoning: "Rozumowanie",
  "document-vision": "Dokument (wizja)",
  "legal-research": "Research prawny",
  "high-risk-verification": "Weryfikacja wysokiego ryzyka",
};

const SENSITIVITY_LABELS: Record<string, string> = {
  public: "Publiczne",
  internal: "Wewnętrzne",
  "confidential-financial": "Poufne finansowe",
};

function usd(micro: number | null): string {
  if (micro === null) return "cena nieznana";
  return `$${(micro / 1_000_000).toFixed(micro < 10_000 ? 6 : 4)}`;
}

function pricePerMillion(micro: number | null): string {
  if (micro === null) return "—";
  return `$${(micro / 1_000_000).toFixed(2)}/1M`;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? "Żądanie nie powiodło się.");
  return data;
}

export default function AiPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [taskClass, setTaskClass] = useState("classification");
  const [sensitivity, setSensitivity] = useState("internal");
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState<CompleteResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const loadStatus = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await fetchJson<AiStatus>(
      `/api/ai/status?organizationId=${encodeURIComponent(orgId)}`,
    );
    setStatus(data);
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
        if (orgId) await loadStatus(orgId);
      } catch (loadError) {
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Nie udało się wczytać organizacji.",
        );
      }
    })();
  }, [loadStatus]);

  async function onOrganizationChange(orgId: string) {
    setOrganizationId(orgId);
    setError(null);
    try {
      await loadStatus(orgId);
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : "Błąd wczytywania statusu AI.",
      );
    }
  }

  async function onRefreshCatalog() {
    setBusy("catalog");
    setError(null);
    setNotice(null);
    try {
      const data = await fetchJson<{ models: number }>("/api/ai/catalog/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId }),
      });
      setNotice(`Katalog odświeżony: ${data.models} modeli.`);
      await loadStatus(organizationId);
    } catch (refreshError) {
      setError(
        refreshError instanceof Error
          ? refreshError.message
          : "Odświeżenie katalogu nie powiodło się.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function onComplete(event: FormEvent) {
    event.preventDefault();
    setBusy("complete");
    setError(null);
    setResult(null);
    try {
      const data = await fetchJson<CompleteResult>("/api/ai/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          taskClass,
          sensitivity,
          messages: [{ role: "user", content: prompt }],
        }),
      });
      setResult(data);
      await loadStatus(organizationId);
    } catch (completeError) {
      setError(
        completeError instanceof Error
          ? completeError.message
          : "Zadanie AI nie powiodło się.",
      );
    } finally {
      setBusy(null);
    }
  }

  const anyConfigured = status?.providers.some((provider) => provider.configured);

  return (
    <main className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label="Nawigacja">
          <Link href="/">Pulpit</Link>
          <Link href="/documents">Dokumenty</Link>
          <Link href="/banking">Bankowość</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">AI Router</p>
        <h1>Wiele modeli. Jedna polityka danych i kosztów.</h1>
        <p className="lede">
          Router wybiera najtańszy model spełniający wymagania zadania.
          Dane poufne finansowe nigdy nie trafiają do modeli darmowych ani
          dostawców bez zatwierdzonej polityki przetwarzania. Odpowiedzi
          modelu są niezweryfikowane — obliczenia finansowe wykonuje
          deterministyczny silnik SALDO, nie LLM.
        </p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      <section className="panel">
        <h2>Organizacja</h2>
        {organizations.length === 0 ? (
          <p className="status-empty">
            Brak organizacji albo baza danych nie jest skonfigurowana.
            Zaloguj się i utwórz organizację w onboardingu.
          </p>
        ) : (
          <label className="field">
            <span>Organizacja</span>
            <select
              value={organizationId}
              onChange={(event) => void onOrganizationChange(event.target.value)}
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.legalName} ({org.role})
                </option>
              ))}
            </select>
          </label>
        )}
      </section>

      {status ? (
        <>
          <section className="panel">
            <h2>Dostawcy</h2>
            {!anyConfigured ? (
              <p className="status-empty">
                Żaden dostawca AI nie jest skonfigurowany. Ustaw na serwerze
                klucz API, np. OPENROUTER_API_KEY, albo GEMINI_API_KEY wraz z
                AI_GEMINI_MODELS. SALDO nie udaje połączenia z modelem.
              </p>
            ) : null}
            <ul className="modules">
              {status.providers.map((provider) => (
                <li key={provider.id}>
                  <div>
                    <strong>{provider.label}</strong>
                    <span>
                      {provider.configured
                        ? "Skonfigurowany"
                        : `Nieskonfigurowany (${provider.envHint})`}
                      {provider.dataPolicyApproved
                        ? " · polityka danych zatwierdzona"
                        : " · polityka danych niezatwierdzona"}
                    </span>
                  </div>
                  <span
                    className={`badge ${provider.configured ? "badge-foundation" : ""}`}
                  >
                    {provider.configured ? "Aktywny" : "Brak klucza"}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel">
            <h2>Budżet i zużycie</h2>
            <p className="status-empty">
              Zużycie w tym miesiącu: {usd(status.budget.monthSpentMicroUsd)} (
              {status.budget.monthRequests} zadań) · limit miesięczny:{" "}
              {status.budget.monthlyLimitMicroUsd === null
                ? "bez limitu"
                : usd(status.budget.monthlyLimitMicroUsd)}{" "}
              · limit zadania:{" "}
              {status.budget.perTaskLimitMicroUsd === null
                ? "bez limitu"
                : usd(status.budget.perTaskLimitMicroUsd)}
            </p>
            <p className="status-empty">
              Katalog modeli: {status.catalog.models}
              {status.catalog.fetchedAt
                ? ` · odświeżony ${new Date(status.catalog.fetchedAt).toLocaleString("pl-PL")}`
                : " · jeszcze niepobrany"}
            </p>
            <button
              className="button"
              type="button"
              disabled={busy !== null || !organizationId}
              onClick={() => void onRefreshCatalog()}
            >
              {busy === "catalog" ? "Odświeżam…" : "Odśwież katalog OpenRouter"}
            </button>
          </section>

          <section>
            <h2 className="section-title">Najtańsze modele w katalogu</h2>
            {status.catalog.cheapest.length === 0 ? (
              <p className="status-empty">
                Katalog jest pusty. Odśwież go, aby router mógł wybierać modele.
              </p>
            ) : (
              <ul className="modules">
                {status.catalog.cheapest.slice(0, 25).map((model) => (
                  <li key={`${model.provider}:${model.modelId}`}>
                    <div>
                      <strong>{model.name}</strong>
                      <span>
                        {model.provider} · kontekst{" "}
                        {model.contextTokens.toLocaleString("pl-PL")} ·{" "}
                        {model.inputModalities.join("+")} · prompt{" "}
                        {pricePerMillion(model.promptMicroUsdPerMillion)} ·
                        odpowiedź {pricePerMillion(model.completionMicroUsdPerMillion)}
                      </span>
                    </div>
                    <span className={`badge ${model.isFree ? "" : "badge-foundation"}`}>
                      {model.isFree ? "Darmowy" : "Płatny"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <h2>Zadanie testowe</h2>
            <form onSubmit={onComplete} className="card">
              <label className="field">
                <span>Klasa zadania</span>
                <select
                  value={taskClass}
                  onChange={(event) => setTaskClass(event.target.value)}
                >
                  {Object.entries(TASK_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Wrażliwość danych</span>
                <select
                  value={sensitivity}
                  onChange={(event) => setSensitivity(event.target.value)}
                >
                  {Object.entries(SENSITIVITY_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Treść zadania</span>
                <textarea
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  rows={5}
                  required
                  placeholder="Np. Sklasyfikuj ten opis kosztu do jednej kategorii…"
                />
              </label>
              <button
                className="button"
                type="submit"
                disabled={busy !== null || !organizationId || !prompt.trim()}
              >
                {busy === "complete" ? "Router pracuje…" : "Wyślij przez AI Router"}
              </button>
            </form>
            {result ? (
              <div className="form-ok">
                <p>
                  <strong>
                    {result.provider} · {result.modelId}
                  </strong>{" "}
                  · koszt {usd(result.costMicroUsd)}
                  {result.cached ? " · z cache" : ""} · tokeny{" "}
                  {result.promptTokens ?? "—"}/{result.completionTokens ?? "—"}
                </p>
                <p>{result.content}</p>
                <p>{result.warning}</p>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </main>
  );
}
