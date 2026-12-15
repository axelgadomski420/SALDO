"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import { identityTheme } from "@/domain/identity";
import { useCallback, useEffect, useState, type CSSProperties } from "react";

const CORE_IDENTITY = identityTheme("CORE");

interface Organization { id: string; legalName: string; kind: string }
interface BrainStatus {
  configured: boolean;
  configState: string;
  urlProblem: string | null;
  coreHost: string | null;
  health: { reachable: boolean; status: string | null; version: string | null; error: string | null };
  diagnostics: {
    state: string;
    coreVersion: string | null;
    healthzStatus: string | null;
    readyzReady: boolean | null;
    readyzDb: boolean | null;
    readyzSchemaTables: number | null;
    probeHttpStatus: number | null;
  };
  callStats: {
    windowDays: number;
    total: number;
    errors: number;
    errorRate: number;
    byOperation: { operation: string; total: number; errors: number; errorRate: number; p50Ms: number | null; p95Ms: number | null; maxMs: number | null }[];
    topErrors: { code: string; count: number; lastAt: string | null }[];
    contractMismatches: number;
    lastContractMismatchAt: string | null;
  };
  link: {
    linked: boolean; coreOrganizationId: string | null;
    coreOrganizationConfirmed: boolean; enabled: boolean; linkedAt: string | null;
  };
  tasksByStatus: Record<string, number>;
  proposalsAwaiting: number;
  recentCalls: { operation: string; httpStatus: number | null; errorCode: string | null; latencyMs: number; at: string | null }[];
}
interface BrainTask {
  id: string; caseId: string | null; caseNumber: string | null;
  coreTaskId: string; templateKey: string; goal: string; status: string;
  missionStatus: string | null; verificationStatus: string | null;
  findings: { title?: string; detail?: string; kind?: string; status?: string }[];
  forecast: { calibration_status?: string; outcomes?: { key: string; probability: number }[] } | null;
  error: string | null; createdAt: string | null;
}
interface BrainProposal {
  id: string; title: string; detail: string; status: string;
  createdTaskId: string | null; feedbackStatus: string;
  feedbackOutcome: string | null; feedbackError: string | null;
  createdAt: string | null;
}
interface ForecastAccuracyData {
  available: boolean; reason?: string; message?: string;
  accuracy?: {
    by_task_type: { task_type: string; settled_count: number; mean_brier_score: number; calibration_status: string }[];
    total_settled: number; min_sample_for_calibration: number; note: string;
  };
}
interface Overview {
  status: BrainStatus;
  templates: { key: string; namePl: string; nameEn: string; descriptionPl: string; descriptionEn: string }[];
  tasks: BrainTask[];
  proposals: BrainProposal[];
  openCases: { id: string; number: string; title: string; category: string; status: string }[];
  forecastAccuracy: ForecastAccuracyData;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

const STATUS_PL: Record<string, string> = {
  get submitted() { return ph("wysłane"); },
  get running() { return ph("w toku"); },
  get blocked() { return ph("zablokowane w CORE"); },
  get completed() { return ph("zakończone"); },
  get failed() { return ph("błąd"); },
  get awaiting_approval() { return ph("czeka na decyzję"); },
  get confirmed() { return ph("zatwierdzona"); },
  get rejected() { return ph("odrzucona"); },
};

function statusLabel(status: string): string {
  return STATUS_PL[status] ?? status;
}

export default function CoreBrainPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [caseId, setCaseId] = useState("");
  const [templateKey, setTemplateKey] = useState("company-research");

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await fetchJson<Overview>(`/api/core-brain?organizationId=${orgId}`);
    setOverview(data);
  }, []);

  useEffect(() => {
    fetch("/api/organizations")
      .then((r) => r.json())
      .then(async (data: { organizations?: Organization[] }) => {
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) {
          setOrganizationId(orgs[0].id);
          await load(orgs[0].id);
        }
      })
      .catch(() => setError(ph("Nie udało się wczytać organizacji.")));
  }, [load]);

  const act = useCallback(
    async (body: Record<string, unknown>, success: string) => {
      setBusy(true);
      setError("");
      setNotice("");
      try {
        await fetchJson("/api/core-brain", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ organizationId, ...body }),
        });
        setNotice(success);
        await load(organizationId);
      } catch (e) {
        setError(e instanceof Error ? e.message : ph("Operacja nie powiodła się."));
      } finally {
        setBusy(false);
      }
    },
    [organizationId, load],
  );

  const status = overview?.status;

  return (
    <main id="main" tabIndex={-1}>
      <h1>{ph("Mózg CORE")}</h1>
      <p>
        <span
          className="identity-chip"
          data-identity={CORE_IDENTITY.id}
          style={
            {
              "--idn": CORE_IDENTITY.accentLight,
              "--idn-dark": CORE_IDENTITY.accentDark,
            } as CSSProperties
          }
        >
          <span aria-hidden="true">{CORE_IDENTITY.icon}</span>{" "}
          {ph("CORE · mózg ekosystemu")}
        </span>
      </p>
      <p>
        {ph(
          "CORE jest mózgiem aplikacji: sprawy SALDO mogą trafić do piramidy agentów CORE, a wynik wraca wyłącznie jako propozycja do Twojej akceptacji. Mózg niczego w SALDO nie wykonuje sam.",
        )}{" "}
        <HelpLink taskId="core-brain" />
      </p>

      <label>
        {ph("Organizacja")}
        <select
          value={organizationId}
          onChange={(e) => {
            setOrganizationId(e.target.value);
            void load(e.target.value);
          }}
        >
          {organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.legalName}
            </option>
          ))}
        </select>
      </label>

      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}

      {status ? (
        <section aria-label={ph("Status połączenia z CORE")}>
          <h2>{ph("Połączenie z mózgiem")}</h2>
          {status.diagnostics.state !== "core_not_configured" ? (
            <p>
              <strong>{ph("Diagnostyka wdrożenia CORE:")}</strong>{" "}
              {status.diagnostics.state === "core_ready"
                ? ph("CORE gotowe — klucz aplikacji SALDO przyjęty przez sondę Brain API.")
                : status.diagnostics.state === "core_alive_key_missing"
                  ? ph("CORE ŻYJE, ale SALDO nie ma własnego klucza aplikacji. Ustaw SALDO_CORE_API_KEY na klucz aplikacji SALDO utworzony w CORE — osobisty klucz właściciela nie jest kluczem aplikacji i nie może tu trafić.")
                  : status.diagnostics.state === "core_key_rejected"
                    ? ph("CORE żyje, ale odrzuca klucz aplikacji SALDO (sonda Brain API: HTTP {0}). Sprawdź SALDO_CORE_API_KEY.", status.diagnostics.probeHttpStatus ?? "")
                    : status.diagnostics.state === "core_not_ready"
                      ? ph("CORE odpowiada, ale readyz zgłasza niegotowość (baza: {0}, tabele schematu: {1}).", status.diagnostics.readyzDb === null ? "?" : String(status.diagnostics.readyzDb), status.diagnostics.readyzSchemaTables ?? "?")
                      : status.diagnostics.state === "core_url_invalid"
                        ? ph("Adres CORE jest nieprawidłowy dla tego środowiska — zadania nie wyjdą, dopóki SALDO_CORE_URL nie będzie poprawny.")
                        : ph("CORE nieosiągalne pod skonfigurowanym adresem — sprawdź SALDO_CORE_URL i dostępność wdrożenia.")}{" "}
              {status.diagnostics.coreVersion
                ? `${ph("Wersja CORE:")} ${status.diagnostics.coreVersion}.`
                : ""}
            </p>
          ) : null}
          {status.callStats.contractMismatches > 0 ? (
            <p role="alert">
              {ph(
                "Ostrzeżenie o kontrakcie: {0} wywołań odrzucono z powodu niezgodnej wersji koperty Brain API (contract_mismatch), ostatnie: {1}. SALDO nie mapuje takich odpowiedzi na dane — to dryf kontraktu radar-brain/1, nie pusty wynik mózgu.",
                status.callStats.contractMismatches,
                status.callStats.lastContractMismatchAt ?? "",
              )}
            </p>
          ) : null}
          {!status.configured ? (
            <p>
              <strong>{ph("Status: core_not_configured")}</strong> —{" "}
              {status.urlProblem ??
                ph(
                  "brak konfiguracji SALDO_CORE_URL / SALDO_CORE_API_KEY po stronie serwera. SALDO działa w pełni samodzielnie; integracja jest warstwą, nie zależnością.",
                )}
            </p>
          ) : (
            <>
              <p>
                {ph("Adres CORE:")} {status.coreHost} · {ph("Żywotność:")}{" "}
                {status.health.reachable
                  ? `${ph("osiągalne")} (${status.health.status}${status.health.version ? `, ${status.health.version}` : ""})`
                  : `${ph("nieosiągalne")} — ${status.health.error ?? ""}`}
              </p>
              <p>
                {ph("Mapowanie organizacji:")}{" "}
                {status.link.linked
                  ? status.link.coreOrganizationConfirmed
                    ? `${ph("połączona, organizacja CORE")} ${status.link.coreOrganizationId}`
                    : ph("połączona lokalnie — identyfikator organizacji CORE potwierdzi się przy pierwszym zadaniu (provenance koperty Brain API)")
                  : ph("brak — połącz organizację, aby wysyłać zadania")}
              </p>
              <p>
                {ph("Kill switch:")}{" "}
                {status.link.enabled
                  ? ph("integracja włączona")
                  : ph("integracja WYŁĄCZONA — wysyłka zadań jest odcięta, reszta SALDO działa bez zmian")}
              </p>
              <div>
                {!status.link.linked ? (
                  <button type="button" disabled={busy} onClick={() => void act({ action: "link" }, ph("Organizacja połączona z mózgiem CORE."))}>
                    {ph("Połącz organizację z CORE")}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        { action: "set-enabled", enabled: !status.link.enabled },
                        status.link.enabled ? ph("Integracja wyłączona (kill switch).") : ph("Integracja włączona."),
                      )
                    }
                  >
                    {status.link.enabled ? ph("Wyłącz integrację (kill switch)") : ph("Włącz integrację")}
                  </button>
                )}{" "}
                <button type="button" disabled={busy || !status.link.enabled} onClick={() => void act({ action: "refresh" }, ph("Statusy zadań odświeżone z CORE."))}>
                  {ph("Odśwież statusy zadań")}
                </button>
              </div>
              <p>
                {ph("Zadania według statusu:")}{" "}
                {Object.entries(status.tasksByStatus)
                  .map(([s, n]) => `${statusLabel(s)}: ${n}`)
                  .join(" · ") || ph("brak zadań")}{" "}
                · {ph("Propozycje oczekujące:")} {status.proposalsAwaiting}
              </p>
              {status.recentCalls.length > 0 ? (
                <details>
                  <summary>{ph("Ostatnie wywołania Brain API (rozliczenie)")}</summary>
                  <ul>
                    {status.recentCalls.map((c, i) => (
                      <li key={i}>
                        {`${c.operation} — HTTP ${c.httpStatus ?? "—"}${c.errorCode ? ` (${c.errorCode})` : ""}, ${c.latencyMs} ms, ${c.at ?? ""}`}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {status.callStats.total > 0 ? (
                <details>
                  <summary>{ph("Obserwowalność wywołań Brain API (ostatnie 30 dni)")}</summary>
                  <p>
                    {ph(
                      "Wywołań: {0}, błędów: {1} ({2}%). Percentyle czasu odpowiedzi liczone są z rozliczenia core_brain_calls — bez treści wywołań.",
                      status.callStats.total,
                      status.callStats.errors,
                      Math.round(status.callStats.errorRate * 1000) / 10,
                    )}
                  </p>
                  <ul>
                    {status.callStats.byOperation.map((op) => (
                      <li key={op.operation}>
                        {`${op.operation} — ${ph("wywołań")} ${op.total}, ${ph("błędów")} ${op.errors}, p50 ${op.p50Ms ?? "—"} ms, p95 ${op.p95Ms ?? "—"} ms`}
                      </li>
                    ))}
                  </ul>
                  {status.callStats.topErrors.length > 0 ? (
                    <ul>
                      {status.callStats.topErrors.map((e) => (
                        <li key={e.code}>
                          {ph("{0} × {1} (ostatni: {2})", e.code, e.count, e.lastAt ?? "—")}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </details>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      {status?.configured && status.link.linked ? (
        <section aria-label={ph("Wyślij sprawę do mózgu")}>
          <h2>{ph("Wyślij sprawę do mózgu")}</h2>
          <p>
            {ph(
              "Do CORE wychodzi tylko kontekst zadania: numer i tytuł sprawy po usunięciu identyfikatorów osób (PESEL, NIP, e-mail), kategoria i rodzaj instytucji. Wynik wróci jako propozycja do akceptacji.",
            )}
          </p>
          <label>
            {ph("Sprawa")}
            <select value={caseId} onChange={(e) => setCaseId(e.target.value)}>
              <option value="">{ph("— wybierz sprawę —")}</option>
              {(overview?.openCases ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.number}: {c.title}
                </option>
              ))}
            </select>
          </label>{" "}
          <label>
            {ph("Szablon zadania CORE")}
            <select value={templateKey} onChange={(e) => setTemplateKey(e.target.value)}>
              {(overview?.templates ?? []).map((t) => (
                <option key={t.key} value={t.key}>
                  {t.namePl}
                </option>
              ))}
            </select>
          </label>{" "}
          <button
            type="button"
            disabled={busy || !caseId || !status.link.enabled}
            onClick={() => void act({ action: "send-case", caseId, templateKey }, ph("Sprawa wysłana do mózgu CORE."))}
          >
            {ph("Wyślij do mózgu")}
          </button>
        </section>
      ) : null}

      {overview && overview.tasks.length > 0 ? (
        <section aria-label={ph("Zadania mózgu")}>
          <h2>{ph("Zadania mózgu")}</h2>
          <ul>
            {overview.tasks.map((t) => (
              <li key={t.id}>
                <strong>{t.goal}</strong> — {ph("sprawa")} {t.caseNumber ?? "—"},{" "}
                {ph("szablon")} {t.templateKey}, {ph("status")}: {statusLabel(t.status)}
                {t.verificationStatus ? `, ${ph("weryfikacja CORE")}: ${t.verificationStatus}` : ""}
                {t.forecast?.calibration_status ? `, ${ph("prognoza CORE")}: ${t.forecast.calibration_status}` : ""}
                {t.error ? `, ${ph("błąd")}: ${t.error}` : ""}
                {t.findings.length > 0 ? (
                  <ul>
                    {t.findings.slice(0, 5).map((f, i) => (
                      <li key={i}>
                        {f.title ?? f.kind ?? ph("Ustalenie")}
                        {f.detail ? `: ${f.detail}` : ""}
                        {f.status ? ` [${f.status}]` : ""}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {overview && overview.proposals.length > 0 ? (
        <section aria-label={ph("Propozycje mózgu do akceptacji")}>
          <h2>{ph("Propozycje mózgu — kolejka akceptacji")}</h2>
          <ul>
            {overview.proposals.map((p) => (
              <li key={p.id}>
                <strong>{p.title}</strong> — {statusLabel(p.status)}
                <pre>{p.detail}</pre>
                {p.status === "awaiting_approval" ? (
                  <div>
                    <button type="button" disabled={busy} onClick={() => void act({ action: "decide-proposal", id: p.id, decision: "approve" }, ph("Propozycja zatwierdzona — utworzono zadanie, feedback wysłany do CORE."))}>
                      {ph("Zatwierdź (utwórz zadanie)")}
                    </button>{" "}
                    <button type="button" disabled={busy} onClick={() => void act({ action: "decide-proposal", id: p.id, decision: "reject" }, ph("Propozycja odrzucona — feedback wysłany do CORE."))}>
                      {ph("Odrzuć")}
                    </button>
                  </div>
                ) : (
                  <p>
                    {ph("Feedback do CORE:")} {p.feedbackStatus}
                    {p.feedbackError ? ` — ${p.feedbackError}` : ""}
                    {p.feedbackStatus === "failed" ? (
                      <>
                        {" "}
                        <button type="button" disabled={busy} onClick={() => void act({ action: "resend-feedback", id: p.id }, ph("Ponowiono wysyłkę feedbacku."))}>
                          {ph("Ponów feedback")}
                        </button>
                      </>
                    ) : null}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {overview ? (
        <section aria-label={ph("Trafność prognoz mózgu")}>
          <h2>{ph("Trafność prognoz mózgu (CORE FORECAST)")}</h2>
          {overview.forecastAccuracy.available && overview.forecastAccuracy.accuracy ? (
            <>
              <ul>
                {overview.forecastAccuracy.accuracy.by_task_type.map((row) => (
                  <li key={row.task_type}>
                    {row.task_type}: {ph("rozliczonych prognoz")} {row.settled_count},{" "}
                    {ph("średni Brier")} {row.mean_brier_score} ({row.calibration_status})
                  </li>
                ))}
              </ul>
              <p>{overview.forecastAccuracy.accuracy.note}</p>
            </>
          ) : (
            <p>{overview.forecastAccuracy.message ?? ph("Trafność prognoz mózgu jest niedostępna.")}</p>
          )}
        </section>
      ) : null}
    </main>
  );
}
