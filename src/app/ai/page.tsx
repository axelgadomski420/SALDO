"use client";

import AiBadge from "@/app/AiBadge";
import { ph, currentPhraseLocale } from "@/app/i18n-client";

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
  policy?: {
    approvedModels: {
      provider: string;
      modelId: string;
      sensitivities: string[];
    }[];
    legacyProviderApprovalIgnored: boolean;
  };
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
  get classification() { return ph("Klasyfikacja"); },
  get extraction() { return ph("Ekstrakcja danych"); },
  get reasoning() { return ph("Rozumowanie"); },
  get "document-vision"() { return ph("Dokument (wizja)"); },
  get "legal-research"() { return ph("Research prawny"); },
  get "high-risk-verification"() { return ph("Weryfikacja wysokiego ryzyka"); },
};

const SENSITIVITY_LABELS: Record<string, string> = {
  get public() { return ph("Publiczne"); },
  get internal() { return ph("Wewnętrzne"); },
  get "confidential-financial"() { return ph("Poufne finansowe"); },
};

function usd(micro: number | null): string {
  if (micro === null) return ph("cena nieznana");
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
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function AiPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [taskClass, setTaskClass] = useState("classification");
  const [sensitivity, setSensitivity] = useState("confidential-financial");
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
            : ph("Nie udało się wczytać organizacji."),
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
        loadError instanceof Error ? loadError.message : ph("Błąd wczytywania statusu AI."),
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
      setNotice(ph("Katalog odświeżony: {0} modeli.", data.models));
      await loadStatus(organizationId);
    } catch (refreshError) {
      setError(
        refreshError instanceof Error
          ? refreshError.message
          : ph("Odświeżenie katalogu nie powiodło się."),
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
          : ph("Zadanie AI nie powiodło się."),
      );
    } finally {
      setBusy(null);
    }
  }

  const anyConfigured = status?.providers.some((provider) => provider.configured);

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/documents">{ph("Dokumenty")}</Link>
          <Link href="/banking">{ph("Bankowość")}</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">AI Router</p>
        <h1>{ph("Wiele modeli. Jedna polityka danych i kosztów.")}</h1>
        <p className="lede">
          {ph("Router wybiera najtańszy model spełniający wymagania zadania. Dane poufne finansowe nigdy nie trafiają do modeli darmowych ani dostawców bez zatwierdzonej polityki przetwarzania. Odpowiedzi modelu są niezweryfikowane — obliczenia finansowe wykonuje deterministyczny silnik SALDO, nie LLM.")}</p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      <section className="panel">
        <h2>{ph("Organizacja")}</h2>
        {organizations.length === 0 ? (
          <p className="status-empty">
            {ph("Brak organizacji albo baza danych nie jest skonfigurowana. Zaloguj się i utwórz organizację w onboardingu.")}</p>
        ) : (
          <label className="field">
            <span>{ph("Organizacja")}</span>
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
            <h2>{ph("Dostawcy")}</h2>
            {!anyConfigured ? (
              <p className="status-empty">
                {ph("Żaden dostawca AI nie jest skonfigurowany. Ustaw na serwerze klucz API, np. OPENROUTER_API_KEY, albo GEMINI_API_KEY wraz z AI_GEMINI_MODELS. SALDO nie udaje połączenia z modelem.")}</p>
            ) : null}
            <ul className="modules">
              {status.providers.map((provider) => (
                <li key={provider.id}>
                  <div>
                    <strong>{provider.label}</strong>
                    <span>
                      {provider.configured
                        ? ph("Skonfigurowany")
                        : `Nieskonfigurowany (${provider.envHint})`}
                      {provider.dataPolicyApproved
                        ? ph("· polityka danych zatwierdzona")
                        : ph("· polityka danych niezatwierdzona")}
                    </span>
                  </div>
                  <span
                    className={`badge ${provider.configured ? "badge-foundation" : ""}`}
                  >
                    {provider.configured ? ph("Aktywny") : ph("Brak klucza")}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel">
            <h2>{ph("Polityka danych per model")}</h2>
            {status.policy?.legacyProviderApprovalIgnored ? (
              <p className="status-empty">
                {ph("Stara zmienna AI_DATA_POLICY_APPROVED_PROVIDERS jest ustawiona, ale nie zatwierdza już nic — przenieś decyzje na dokładne modele.")}
              </p>
            ) : null}
            {status.policy && status.policy.approvedModels.length > 0 ? (
              <ul className="modules">
                {status.policy.approvedModels.map((entry) => (
                  <li key={`${entry.provider}:${entry.modelId}`}>
                    <div>
                      <strong>
                        {entry.provider}:{entry.modelId}
                      </strong>
                      <span>
                        {entry.sensitivities
                          .map((value) => SENSITIVITY_LABELS[value] ?? value)
                          .join(", ")}
                      </span>
                    </div>
                    <span className="badge badge-foundation">
                      {ph("Zatwierdzone modele")}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="status-empty">
                {ph("Brak zatwierdzonych modeli: dane poufne finansowe nie trafią do żadnego modelu. Operator zatwierdza dokładny model po weryfikacji DPA/ZDR (AI_DATA_POLICY_APPROVED_MODELS albo rejestr decyzji).")}
              </p>
            )}
          </section>

          <section className="panel">
            <h2>{ph("Budżet i zużycie")}</h2>
            <p className="status-empty">
              {ph("Zużycie w tym miesiącu:")}{" "}{usd(status.budget.monthSpentMicroUsd)} (
              {status.budget.monthRequests} {" "}{ph("zadań) · limit miesięczny:")}{" "}
              {status.budget.monthlyLimitMicroUsd === null
                ? ph("bez limitu")
                : usd(status.budget.monthlyLimitMicroUsd)}{" "}
              {ph("· limit zadania:")}{" "}
              {status.budget.perTaskLimitMicroUsd === null
                ? ph("bez limitu")
                : usd(status.budget.perTaskLimitMicroUsd)}
            </p>
            <p className="status-empty">
              {ph("Katalog modeli:")}{" "}{status.catalog.models}
              {status.catalog.fetchedAt
                ? ph("· odświeżony {0}", new Date(status.catalog.fetchedAt).toLocaleString(currentPhraseLocale()))
                : ph("· jeszcze niepobrany")}
            </p>
            <button
              className="button"
              type="button"
              disabled={busy !== null || !organizationId}
              onClick={() => void onRefreshCatalog()}
            >
              {busy === "catalog" ? ph("Odświeżam…") : ph("Odśwież katalog OpenRouter")}
            </button>
          </section>

          <section>
            <h2 className="section-title">{ph("Najtańsze modele w katalogu")}</h2>
            {status.catalog.cheapest.length === 0 ? (
              <p className="status-empty">
                {ph("Katalog jest pusty. Odśwież go, aby router mógł wybierać modele.")}</p>
            ) : (
              <ul className="modules">
                {status.catalog.cheapest.slice(0, 25).map((model) => (
                  <li key={`${model.provider}:${model.modelId}`}>
                    <div>
                      <strong>{model.name}</strong>
                      <span>
                        {model.provider} {" "}{ph("· kontekst")}{" "}
                        {model.contextTokens.toLocaleString(currentPhraseLocale())} ·{" "}
                        {model.inputModalities.join("+")} {" "}{ph("· prompt")}{" "}
                        {pricePerMillion(model.promptMicroUsdPerMillion)} {" "}{ph("· odpowiedź")}{" "}{pricePerMillion(model.completionMicroUsdPerMillion)}
                      </span>
                    </div>
                    <span className={`badge ${model.isFree ? "" : "badge-foundation"}`}>
                      {model.isFree ? ph("Darmowy") : ph("Płatny")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <h2>{ph("Zadanie testowe")}</h2>
            <form onSubmit={onComplete} className="card">
              <label className="field">
                <span>{ph("Klasa zadania")}</span>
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
                <span>{ph("Wrażliwość danych")}</span>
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
                <span>{ph("Treść zadania")}</span>
                <textarea
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  rows={5}
                  required
                  placeholder={ph("Np. Sklasyfikuj ten opis kosztu do jednej kategorii…")}
                />
              </label>
              <button
                className="button"
                type="submit"
                disabled={busy !== null || !organizationId || !prompt.trim()}
              >
                {busy === "complete" ? ph("Router pracuje…") : ph("Wyślij przez AI Router")}
              </button>
            </form>
            {result ? (
              <div className="form-ok">
                <p>
                  <strong>
                    {result.provider} · {result.modelId}
                  </strong>{" "}
                  {ph("· koszt")}{" "}{usd(result.costMicroUsd)}
                  {result.cached ? ph("· z cache") : ""} {" "}{ph("· tokeny")}{" "}
                  {result.promptTokens ?? "—"}/{result.completionTokens ?? "—"}
                </p>
                <p>{result.content}</p>
                <p>{result.warning}</p>
                <AiBadge />
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </main>
  );
}
