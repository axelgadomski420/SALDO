"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Mandate {
  id: string;
  name: string;
  actions: string[];
  singleLimitMinor: number;
  monthlyLimitMinor: number;
  monthlyUsedMinor: number;
  monthlyRemainingMinor: number;
  counterpartyAllow: string[];
  counterpartyDeny: string[];
  window: { fromHour: number; toHour: number; days: number[] };
  minConfidence: number;
  validFrom: string;
  validTo: string | null;
  status: string;
  suspendReason: string | null;
}

interface Operation {
  id: string;
  mandateName: string | null;
  action: string;
  actionLabel: string;
  status: string;
  amountMinor: number;
  counterpartyLabel: string | null;
  confidence: number;
  plan: Record<string, unknown>;
  evidence: { kind: string; label?: string; evidenceId?: string | null }[];
  simulation: { notes?: string[]; freeCashAfterMinor?: number | null } | null;
  guardian: {
    verdict: string;
    controls: { id: string; ok: boolean; severity: string; note: string }[];
  } | null;
  approval: { mode?: string; reasons?: string[] } | null;
  evaluation: { verified?: boolean; note?: string } | null;
  error: string | null;
  createdAt: string;
}

interface PaymentPackage {
  id: string;
  recipientName: string;
  ibanMasked: string;
  amountMinor: number;
  title: string;
  dueDate: string | null;
  status: string;
}

interface Scaling {
  settings: { enabled: boolean; autonomyLevel: number };
  mandates: {
    id: string; name: string; status: string; autoExecute: boolean;
    dailyLimitMinor: number | null; dailyUsedMinor: number;
    dailyExecutionLimit: number | null; executionsToday: number;
    monthlyLimitMinor: number; monthlyUsedMinor: number;
  }[];
  executions: { id: string; action: string; status: string; amountMinor: number; createdAt: string }[];
  nextCursor: string | null;
  effectiveness: { scorePercent: number | null; total: number; note: string };
  detections: { id: string; kind: string; priority: string; title: string; body: string; status: string; detectedAt: string }[];
  queue: { queued: number; running: number; failed: number; oldestQueuedAgeMinutes: number | null };
  cache: { hits: number; misses: number; size: number };
}

interface Summary {
  settings: { enabled: boolean; pausedUntil: string | null; pauseReason: string | null };
  mandates: Mandate[];
  operations: Operation[];
  paymentPackages: PaymentPackage[];
  role: string;
  actions: { action: string; label: string }[];
  boundary: string;
}

const STATUS_LABELS: Record<string, string> = {
  active: "aktywny",
  paused: "wstrzymany",
  get revoked() { return ph("odwołany"); },
  planned: "zaplanowana",
  checked: "sprawdzona",
  get awaiting_approval() { return ph("czeka na decyzję człowieka"); },
  approved: "zatwierdzona",
  get executing() { return ph("wykonuje się"); },
  get evaluated() { return ph("wykonana i zweryfikowana"); },
  failed: "niepowodzenie",
  get blocked() { return ph("zablokowana przez GUARDIAN"); },
  rejected: "odrzucona",
  needs_reconciliation: "do uzgodnienia",
  cancelled: "anulowana",
  get prepared() { return ph("przygotowany — czeka na akceptację"); },
  get accepted_by_human() { return ph("zaakceptowany przez człowieka (przelew poza SALDO)"); },
  get expired() { return ph("wygasły"); },
};

function zl(minor: number): string {
  return new Intl.NumberFormat(currentPhraseLocale(), {
    style: "currency",
    currency: "PLN",
  }).format(minor / 100);
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    errors?: Record<string, string>;
  };
  if (!response.ok) {
    const details = data.errors
      ? ` ${Object.values(data.errors).join(" ")}`
      : "";
    throw new Error(`${data.error ?? ph("Żądanie nie powiodło się.")}${details}`);
  }
  return data;
}

function post(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export default function AutonomyPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [scaling, setScaling] = useState<Scaling | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Mandate form
  const [name, setName] = useState(ph("Księgowanie rutynowe"));
  const [actions, setActions] = useState<string[]>(["post-proposal"]);
  const [singleLimit, setSingleLimit] = useState("5000");
  const [monthlyLimit, setMonthlyLimit] = useState("50000");
  const [minConfidence, setMinConfidence] = useState("0.8");
  const [fromHour, setFromHour] = useState(6);
  const [toHour, setToHour] = useState(22);
  const [allowNips, setAllowNips] = useState("");
  const [denyNips, setDenyNips] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  // Operation form
  const [opAction, setOpAction] = useState("post-proposal");
  const [subjectId, setSubjectId] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [payName, setPayName] = useState("");
  const [payNip, setPayNip] = useState("");
  const [payIban, setPayIban] = useState("");
  const [payAmount, setPayAmount] = useState("");
  const [payTitle, setPayTitle] = useState("");
  const [revealedIban, setRevealedIban] = useState<string | null>(null);

  const load = useCallback(async (orgId: string) => {
    const data = await fetchJson<Summary>(
      `/api/autonomy?organizationId=${encodeURIComponent(orgId)}`,
    );
    setSummary(data);
    const scalingData = await fetchJson<Scaling>(
      `/api/autonomy/scaling?organizationId=${encodeURIComponent(orgId)}&limit=10`,
    ).catch(() => null);
    setScaling(scalingData);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchJson<{ organizations: Organization[] }>(
          "/api/organizations",
        );
        setOrganizations(data.organizations);
        if (data.organizations[0]) {
          setOrganizationId(data.organizations[0].id);
          await load(data.organizations[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : ph("Błąd ładowania."));
      }
    })();
  }, [load]);

  async function act(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await fn());
      await load(organizationId);
    } catch (err) {
      setError(err instanceof Error ? err.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  const isOwner = summary?.role === "owner";
  const settings = summary?.settings;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <span className="stage">{ph("Etap IV · Autonomous")}</span>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/operator">OPERATOR</Link>
          <Link href="/accounting">{ph("Księgowość")}</Link>
          <Link href="/briefing">Briefing</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("Mandaty i protokół PCAFE")}</p>
        <h1>{ph("Autonomia w granicach mandatu")}</h1>
        <p className="lede">
          {ph("Plan → kontrola GUARDIAN z dowodami i symulacją → akceptacja → wykonanie z jednorazowym tokenem → weryfikacja rezultatu w źródle.")}{summary ? ` ${summary.boundary}` : ""}
        </p>
      </section>

      {organizations.length > 1 && (
        <label className="field">
          <span>{ph("Organizacja")}</span>
          <select
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              void load(e.target.value).catch((err) =>
                setError(err instanceof Error ? err.message : ph("Błąd.")),
              );
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.legalName} ({org.role})
              </option>
            ))}
          </select>
        </label>
      )}

      {error && <p className="form-error">{error}</p>}
      {notice && <p className="form-ok">{notice}</p>}

      <section className="panel" aria-labelledby="kill-heading">
        <h2 id="kill-heading">{ph("Kill switch autonomii")}</h2>
        <p className="status-empty">
          Stan:{" "}
          <strong>
            {settings?.enabled
              ? settings.pausedUntil &&
                new Date(settings.pausedUntil) > new Date()
                ? ph("wstrzymana do {0}", new Date(settings.pausedUntil).toLocaleString(currentPhraseLocale()))
                : ph("WŁĄCZONA")
              : ph("WYŁĄCZONA")}
          </strong>
          {settings?.pauseReason ? ` — ${settings.pauseReason}` : ""}{ph(". Wyłączenie działa natychmiast: zatwierdzone automatycznie operacje nie wykonają się, a nowe nie dostaną automatycznej akceptacji.")}</p>
        {isOwner && (
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <button
              className="button"
              disabled={busy || !settings?.enabled}
              onClick={() =>
                void act(async () => {
                  await fetchJson(
                    "/api/autonomy/settings",
                    post({
                      organizationId,
                      enabled: false,
                      pauseReason: ph("Kill switch użyty przez właściciela."),
                    }),
                  );
                  return ph("Autonomia wyłączona natychmiast (kill switch).");
                })
              }
            >
              {ph("WYŁĄCZ AUTONOMIĘ TERAZ")}</button>
            <button
              className="button"
              disabled={busy || settings?.enabled}
              onClick={() =>
                void act(async () => {
                  await fetchJson(
                    "/api/autonomy/settings",
                    post({ organizationId, enabled: true, pausedUntil: null }),
                  );
                  return ph("Autonomia włączona. Automatyczna akceptacja wyłącznie w aktywnych mandatach.");
                })
              }
            >
              {ph("Włącz autonomię")}</button>
            <button
              className="button"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await fetchJson(
                    "/api/autonomy/settings",
                    post({
                      organizationId,
                      pausedUntil: new Date(
                        Date.now() + 24 * 60 * 60 * 1000,
                      ).toISOString(),
                      pauseReason: ph("Pauza 24 h ustawiona przez właściciela."),
                    }),
                  );
                  return ph("Autonomia wstrzymana na 24 godziny.");
                })
              }
            >
              {ph("Wstrzymaj na 24 h")}</button>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="mandates-heading">
        <h2 id="mandates-heading">{ph("Mandaty właściciela")}</h2>
        {(summary?.mandates ?? []).length === 0 && (
          <p className="status-empty">
            {ph("Brak mandatów. Bez mandatu każda operacja PCAFE wymaga akceptacji człowieka. Mandat tworzy właściciel z hasłem i kodem MFA.")}</p>
        )}
        <ul className="modules">
          {(summary?.mandates ?? []).map((mandate) => (
            <li key={mandate.id}>
              <div>
                <strong>
                  {mandate.name} — {STATUS_LABELS[mandate.status] ?? mandate.status}
                </strong>
                <span>
                  Akcje: {mandate.actions.join(", ")}{ph(". Limit pojedynczy")}{" "}
                  {zl(mandate.singleLimitMinor)}{ph(", miesięczny")}{" "}
                  {zl(mandate.monthlyLimitMinor)} {" "}{ph("(zużyto")}{" "}
                  {zl(mandate.monthlyUsedMinor)}{ph(", zostało")}{" "}
                  {zl(mandate.monthlyRemainingMinor)}{ph("). Pewność min.")}{" "}
                  {mandate.minConfidence.toFixed(2)}{ph(", okno")}{" "}
                  {mandate.window.fromHour}:00–{mandate.window.toHour}:00.
                  {mandate.suspendReason
                    ? ph("Powód wstrzymania: {0}", mandate.suspendReason)
                    : ""}
                </span>
                {isOwner && mandate.status !== "revoked" && (
                  <span style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    {mandate.status === "active" ? (
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await fetchJson(
                              `/api/autonomy/mandates/${mandate.id}`,
                              post({
                                organizationId,
                                status: "paused",
                                reason: ph("Wstrzymany przez właściciela."),
                              }),
                            );
                            return ph("Mandat „{0}” wstrzymany; oczekujące operacje anulowane.", mandate.name);
                          })
                        }
                      >
                        {ph("Wstrzymaj")}</button>
                    ) : (
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await fetchJson(
                              `/api/autonomy/mandates/${mandate.id}`,
                              post({ organizationId, status: "active" }),
                            );
                            return ph("Mandat „{0}” ponownie aktywny.", mandate.name);
                          })
                        }
                      >
                        {ph("Wznów po przeglądzie")}</button>
                    )}
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await fetchJson(
                            `/api/autonomy/mandates/${mandate.id}`,
                            post({
                              organizationId,
                              status: "revoked",
                              reason: ph("Odwołany przez właściciela."),
                            }),
                          );
                          return ph("Mandat „{0}” odwołany natychmiast i nieodwracalnie.", mandate.name);
                        })
                      }
                    >
                      {ph("Odwołaj mandat")}</button>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>

        {isOwner && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await fetchJson(
                  "/api/autonomy/mandates",
                  post({
                    organizationId,
                    name,
                    actions,
                    singleLimitMinor: Math.round(Number(singleLimit) * 100),
                    monthlyLimitMinor: Math.round(Number(monthlyLimit) * 100),
                    minConfidence: Number(minConfidence),
                    window: { fromHour, toHour, days: [] },
                    counterpartyAllow: allowNips
                      .split(/[\s,;]+/)
                      .filter(Boolean),
                    counterpartyDeny: denyNips
                      .split(/[\s,;]+/)
                      .filter(Boolean),
                    password,
                    code,
                  }),
                );
                setPassword("");
                setCode("");
                return ph("Mandat „{0}” utworzony z MFA. Pamiętaj włączyć autonomię kill switchem powyżej.", name);
              });
            }}
          >
            <h3>{ph("Nowy mandat (właściciel + MFA)")}</h3>
            <label className="field">
              <span>{ph("Nazwa")}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <fieldset className="field">
              <span>{ph("Zakres akcji")}</span>
              {(summary?.actions ?? []).map(({ action, label }) => (
                <label key={action} style={{ display: "block" }}>
                  <input
                    type="checkbox"
                    checked={actions.includes(action)}
                    onChange={(e) =>
                      setActions((prev) =>
                        e.target.checked
                          ? [...prev, action]
                          : prev.filter((a) => a !== action),
                      )
                    }
                  />{" "}
                  {label}
                </label>
              ))}
            </fieldset>
            <label className="field">
              <span>{ph("Limit pojedynczej operacji (zł)")}</span>
              <input
                inputMode="decimal"
                value={singleLimit}
                onChange={(e) => setSingleLimit(e.target.value)}
              />
            </label>
            <label className="field">
              <span>{ph("Limit miesięczny (zł)")}</span>
              <input
                inputMode="decimal"
                value={monthlyLimit}
                onChange={(e) => setMonthlyLimit(e.target.value)}
              />
            </label>
            <label className="field">
              <span>{ph("Wymagana pewność (0–1)")}</span>
              <input
                inputMode="decimal"
                value={minConfidence}
                onChange={(e) => setMinConfidence(e.target.value)}
              />
            </label>
            <label className="field">
              <span>{ph("Okno godzin Europe/Warsaw (od–do)")}</span>
              <span style={{ display: "flex", gap: 8 }}>
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={fromHour}
                  onChange={(e) => setFromHour(Number(e.target.value))}
                />
                <input
                  type="number"
                  min={1}
                  max={24}
                  value={toHour}
                  onChange={(e) => setToHour(Number(e.target.value))}
                />
              </span>
            </label>
            <label className="field">
              <span>{ph("NIP-y dozwolone (opcjonalnie, rozdzielone przecinkami)")}</span>
              <input
                value={allowNips}
                onChange={(e) => setAllowNips(e.target.value)}
              />
            </label>
            <label className="field">
              <span>{ph("NIP-y zablokowane")}</span>
              <input
                value={denyNips}
                onChange={(e) => setDenyNips(e.target.value)}
              />
            </label>
            <label className="field">
              <span>{ph("Hasło właściciela")}</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
              />
            </label>
            <label className="field">
              <span>{ph("Kod MFA")}</span>
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="one-time-code"
              />
            </label>
            <button className="button" disabled={busy} type="submit">
              {ph("Utwórz mandat z MFA")}</button>
          </form>
        )}
      </section>

      <section className="panel" aria-labelledby="operations-heading">
        <h2 id="operations-heading">{ph("Kolejka operacji PCAFE")}</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const params: Record<string, unknown> =
                opAction === "send-receivable-reminder"
                  ? { recipientEmail }
                  : opAction === "prepare-payment-package"
                    ? {
                        payment: {
                          recipientName: payName,
                          recipientNip: payNip || null,
                          iban: payIban,
                          amountMinor: Math.round(Number(payAmount) * 100),
                          title: payTitle,
                        },
                      }
                    : {};
              const result = await fetchJson<{
                operation: Operation;
                mandateDecision: string;
                mandateReasons: string[];
              }>(
                "/api/autonomy/operations",
                post({
                  organizationId,
                  action: opAction,
                  subjectId:
                    opAction === "prepare-payment-package" && !subjectId
                      ? "new"
                      : subjectId,
                  params,
                }),
              );
              return ph("Operacja {0}: {1}. Decyzja mandatu: {2}. {3}", result.operation.id, STATUS_LABELS[result.operation.status] ?? result.operation.status, result.mandateDecision, result.mandateReasons.join(" "));
            });
          }}
        >
          <h3>{ph("Zaplanuj operację (Plan + Check GUARDIAN)")}</h3>
          <label className="field">
            <span>{ph("Akcja")}</span>
            <select value={opAction} onChange={(e) => setOpAction(e.target.value)}>
              {(summary?.actions ?? []).map(({ action, label }) => (
                <option key={action} value={action}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>
              {ph("ID podmiotu (propozycji dekretacji / faktury / dokumentu; dla pakietu płatności opcjonalnie)")}</span>
            <input
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
            />
          </label>
          {opAction === "send-receivable-reminder" && (
            <label className="field">
              <span>{ph("E-mail kontrahenta")}</span>
              <input
                type="email"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
              />
            </label>
          )}
          {opAction === "prepare-payment-package" && (
            <>
              <label className="field">
                <span>{ph("Odbiorca")}</span>
                <input value={payName} onChange={(e) => setPayName(e.target.value)} />
              </label>
              <label className="field">
                <span>{ph("NIP odbiorcy (opcjonalnie)")}</span>
                <input value={payNip} onChange={(e) => setPayNip(e.target.value)} />
              </label>
              <label className="field">
                <span>{ph("IBAN odbiorcy (szyfrowany, pokazywany tylko po akceptacji)")}</span>
                <input value={payIban} onChange={(e) => setPayIban(e.target.value)} />
              </label>
              <label className="field">
                <span>{ph("Kwota (zł)")}</span>
                <input
                  inputMode="decimal"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                />
              </label>
              <label className="field">
                <span>{ph("Tytuł przelewu")}</span>
                <input value={payTitle} onChange={(e) => setPayTitle(e.target.value)} />
              </label>
            </>
          )}
          <button className="button" disabled={busy} type="submit">
            {ph("Zaplanuj i sprawdź (PCAFE)")}</button>
        </form>

        <ul className="modules">
          {(summary?.operations ?? []).map((operation) => (
            <li key={operation.id}>
              <div>
                <strong>
                  {operation.actionLabel} —{" "}
                  {STATUS_LABELS[operation.status] ?? operation.status}
                </strong>
                <span>
                  {zl(operation.amountMinor)}
                  {operation.counterpartyLabel
                    ? ` · ${operation.counterpartyLabel}`
                    : ""}
                  {operation.mandateName
                    ? ph("· mandat „{0}”", operation.mandateName)
                    : ph("· bez mandatu")}
                  {operation.approval?.mode
                    ? ph("· akceptacja: {0}", operation.approval.mode === "auto" ? "automatyczna w mandacie" : ph("człowiek"))
                    : ""}
                </span>
                <span>
                  Dowody:{" "}
                  {operation.evidence
                    .map(
                      (e) =>
                        `${e.label ?? e.kind}${e.evidenceId ? ` (${e.evidenceId})` : ""}`,
                    )
                    .join("; ") || "brak"}
                </span>
                {operation.simulation?.notes?.map((note) => (
                  <span key={note}>Symulacja: {note}</span>
                ))}
                {operation.guardian && (
                  <span>
                    GUARDIAN: {operation.guardian.verdict}.{" "}
                    {operation.guardian.controls
                      .filter((c) => !c.ok)
                      .map((c) => c.note)
                      .join(" ")}
                  </span>
                )}
                {operation.evaluation?.note && (
                  <span>Ewaluacja: {operation.evaluation.note}</span>
                )}
                {operation.error && <span>{ph("Błąd:")}{" "}{operation.error}</span>}
                {operation.status === "awaiting_approval" && (
                  <span style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await fetchJson(
                            `/api/autonomy/operations/${operation.id}/decide`,
                            post({ organizationId, decision: "approve" }),
                          );
                          return ph("Operacja zatwierdzona przez człowieka i zakolejkowana do wykonania z jednorazowym tokenem.");
                        })
                      }
                    >
                      {ph("Zatwierdź i wykonaj")}</button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await fetchJson(
                            `/api/autonomy/operations/${operation.id}/decide`,
                            post({
                              organizationId,
                              decision: "reject",
                              reason: ph("Odrzucone na ekranie Autonomia."),
                            }),
                          );
                          return ph("Operacja odrzucona; decyzja zapisana jako doświadczenie kolektywu.");
                        })
                      }
                    >
                      {ph("Odrzuć")}</button>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel" aria-labelledby="scaling-heading">
        <h2 id="scaling-heading">{ph("Etap E: detekcja proaktywna i autonomia delegowana")}</h2>
        <p className="status-empty">
          {ph("Scheduler wykrywa terminy, wygasające umowy i kadencje, anomalie oraz lukę płynności bez odświeżania ekranu. Autonomia delegowana (poziom 4–5) wykonuje wyłącznie bezpieczne akcje w mandacie z limitami dziennymi i miesięcznymi; kill switch jest nadrzędny.")}
        </p>
        {scaling ? (
          <>
            <p className="status-empty">
              {ph("Poziom autonomii: {0}. Skuteczność wykonań: {1} ({2} operacji). Kolejka OPERATORA: {3} oczekujących, {4} w trakcie, {5} nieudanych. Cache: {6} trafień, {7} chybień.",
                scaling.settings.autonomyLevel,
                scaling.effectiveness.scorePercent === null ? ph("brak danych") : `${scaling.effectiveness.scorePercent}%`,
                scaling.effectiveness.total,
                scaling.queue.queued, scaling.queue.running, scaling.queue.failed,
                scaling.cache.hits, scaling.cache.misses)}
            </p>
            <ul className="modules">
              {scaling.mandates.map((mandate) => (
                <li key={mandate.id}>
                  <div>
                    <strong>{mandate.name} — {STATUS_LABELS[mandate.status] ?? mandate.status}</strong>
                    <span>
                      {ph("Wykonanie delegowane: {0}. Dziś: {1} wykonań, zużyto {2} z limitu dziennego {3}; miesiąc: {4} z {5}.",
                        mandate.autoExecute ? ph("włączone") : ph("wyłączone"),
                        mandate.executionsToday,
                        zl(mandate.dailyUsedMinor),
                        mandate.dailyLimitMinor === null ? ph("brak limitu dziennego") : zl(mandate.dailyLimitMinor),
                        zl(mandate.monthlyUsedMinor), zl(mandate.monthlyLimitMinor))}
                    </span>
                    {isOwner && mandate.status === "active" && (
                      <span style={{ display: "flex", gap: 8, marginTop: 8 }}>
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() =>
                            void act(async () => {
                              await fetchJson("/api/autonomy/scaling", post({
                                organizationId,
                                action: "update-mandate-delegation",
                                mandateId: mandate.id,
                                dailyLimitMinor: mandate.dailyLimitMinor,
                                dailyExecutionLimit: mandate.dailyExecutionLimit,
                                autoExecute: !mandate.autoExecute,
                              }));
                              return mandate.autoExecute
                                ? ph("Wykonanie delegowane mandatu wyłączone.")
                                : ph("Wykonanie delegowane mandatu włączone dla bezpiecznych akcji.");
                            })
                          }
                        >
                          {mandate.autoExecute ? ph("Wyłącz delegowanie") : ph("Włącz delegowanie")}
                        </button>
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <h3>{ph("Ostatnie wykrycia proaktywne")}</h3>
            {scaling.detections.length === 0 && (
              <p className="status-empty">{ph("Brak wykryć. Detekcja działa w schedulerze co 15 minut.")}</p>
            )}
            <ul className="modules">
              {scaling.detections.map((detection) => (
                <li key={detection.id}>
                  <div>
                    <strong>{detection.title} — {detection.priority}</strong>
                    <span>{detection.body} · {detection.status}</span>
                  </div>
                </li>
              ))}
            </ul>
            <h3>{ph("Raport wykonań autonomii")}</h3>
            {scaling.executions.length === 0 && (
              <p className="status-empty">{ph("Brak wykonań operacji PCAFE.")}</p>
            )}
            <ul className="modules">
              {scaling.executions.map((execution) => (
                <li key={execution.id}>
                  <div>
                    <strong>{execution.action} — {STATUS_LABELS[execution.status] ?? execution.status}</strong>
                    <span>{zl(execution.amountMinor)} · {new Date(execution.createdAt).toLocaleString(currentPhraseLocale())}</span>
                  </div>
                </li>
              ))}
            </ul>
            {isOwner && (
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const result = await fetchJson<{ result: { inserted: number; notifications: number } }>(
                        "/api/autonomy/scaling",
                        post({ organizationId, action: "run-detection" }),
                      );
                      return ph("Detekcja zakończona: {0} nowych wykryć, {1} powiadomień.", result.result.inserted, result.result.notifications);
                    })
                  }
                >
                  {ph("Uruchom detekcję teraz")}
                </button>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const result = await fetchJson<{ result: { queued: number; blocked: unknown[] } }>(
                        "/api/autonomy/scaling",
                        post({ organizationId, action: "run-delegated" }),
                      );
                      return ph("Autonomia delegowana: {0} operacji zakolejkowanych, {1} zablokowanych limitami lub bramką.", result.result.queued, result.result.blocked.length);
                    })
                  }
                >
                  {ph("Uruchom autonomię delegowaną")}
                </button>
              </div>
            )}
          </>
        ) : (
          <p className="status-empty">{ph("Ładowanie danych Etapu E…")}</p>
        )}
      </section>

      <section className="panel" aria-labelledby="packages-heading">
        <h2 id="packages-heading">{ph("Pakiety płatności do akceptacji")}</h2>
        <p className="status-empty">
          {ph("SALDO przygotowuje dane przelewu, ale nigdy go nie wykonuje. Akceptacja pokazuje pełny IBAN osobie decydującej, która płaci we własnym banku.")}</p>
        {revealedIban && (
          <p className="form-ok">
            {ph("IBAN zaakceptowanego pakietu:")}{" "}<strong>{revealedIban}</strong> {" "}{ph("— wykonaj przelew we własnym banku.")}</p>
        )}
        <ul className="modules">
          {(summary?.paymentPackages ?? []).map((pkg) => (
            <li key={pkg.id}>
              <div>
                <strong>
                  {pkg.recipientName} — {zl(pkg.amountMinor)}
                </strong>
                <span>
                  {pkg.ibanMasked} · „{pkg.title}”
                  {pkg.dueDate ? ph("· termin {0}", pkg.dueDate) : ""} ·{" "}
                  {STATUS_LABELS[pkg.status] ?? pkg.status}
                </span>
                {pkg.status === "prepared" && (
                  <span style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          const result = await fetchJson<{
                            paymentPackage: PaymentPackage & {
                              iban: string | null;
                            };
                          }>(
                            `/api/autonomy/payment-packages/${pkg.id}/decide`,
                            post({ organizationId, decision: "accept" }),
                          );
                          setRevealedIban(result.paymentPackage.iban);
                          return ph("Pakiet zaakceptowany. SALDO nie wykonało przelewu — zapłać we własnym banku.");
                        })
                      }
                    >
                      {ph("Akceptuję — pokaż IBAN")}</button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await fetchJson(
                            `/api/autonomy/payment-packages/${pkg.id}/decide`,
                            post({ organizationId, decision: "reject" }),
                          );
                          return ph("Pakiet płatności odrzucony.");
                        })
                      }
                    >
                      {ph("Odrzuć")}</button>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
