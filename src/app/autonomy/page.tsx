"use client";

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
  revoked: "odwołany",
  planned: "zaplanowana",
  checked: "sprawdzona",
  awaiting_approval: "czeka na decyzję człowieka",
  approved: "zatwierdzona",
  executing: "wykonuje się",
  evaluated: "wykonana i zweryfikowana",
  failed: "niepowodzenie",
  blocked: "zablokowana przez GUARDIAN",
  rejected: "odrzucona",
  needs_reconciliation: "do uzgodnienia",
  cancelled: "anulowana",
  prepared: "przygotowany — czeka na akceptację",
  accepted_by_human: "zaakceptowany przez człowieka (przelew poza SALDO)",
  expired: "wygasły",
};

function zl(minor: number): string {
  return new Intl.NumberFormat("pl-PL", {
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
    throw new Error(`${data.error ?? "Żądanie nie powiodło się."}${details}`);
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
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Mandate form
  const [name, setName] = useState("Księgowanie rutynowe");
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
        setError(err instanceof Error ? err.message : "Błąd ładowania.");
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
      setError(err instanceof Error ? err.message : "Operacja nie powiodła się.");
    } finally {
      setBusy(false);
    }
  }

  const isOwner = summary?.role === "owner";
  const settings = summary?.settings;

  return (
    <main className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label="Nawigacja">
          <span className="stage">Etap IV · Autonomous</span>
          <Link href="/">Pulpit</Link>
          <Link href="/operator">OPERATOR</Link>
          <Link href="/accounting">Księgowość</Link>
          <Link href="/briefing">Briefing</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">Mandaty i protokół PCAFE</p>
        <h1>Autonomia w granicach mandatu</h1>
        <p className="lede">
          Plan → kontrola GUARDIAN z dowodami i symulacją → akceptacja →
          wykonanie z jednorazowym tokenem → weryfikacja rezultatu w źródle.
          {summary ? ` ${summary.boundary}` : ""}
        </p>
      </section>

      {organizations.length > 1 && (
        <label className="field">
          <span>Organizacja</span>
          <select
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              void load(e.target.value).catch((err) =>
                setError(err instanceof Error ? err.message : "Błąd."),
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
        <h2 id="kill-heading">Kill switch autonomii</h2>
        <p className="status-empty">
          Stan:{" "}
          <strong>
            {settings?.enabled
              ? settings.pausedUntil &&
                new Date(settings.pausedUntil) > new Date()
                ? `wstrzymana do ${new Date(settings.pausedUntil).toLocaleString("pl-PL")}`
                : "WŁĄCZONA"
              : "WYŁĄCZONA"}
          </strong>
          {settings?.pauseReason ? ` — ${settings.pauseReason}` : ""}.
          Wyłączenie działa natychmiast: zatwierdzone automatycznie operacje
          nie wykonają się, a nowe nie dostaną automatycznej akceptacji.
        </p>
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
                      pauseReason: "Kill switch użyty przez właściciela.",
                    }),
                  );
                  return "Autonomia wyłączona natychmiast (kill switch).";
                })
              }
            >
              WYŁĄCZ AUTONOMIĘ TERAZ
            </button>
            <button
              className="button"
              disabled={busy || settings?.enabled}
              onClick={() =>
                void act(async () => {
                  await fetchJson(
                    "/api/autonomy/settings",
                    post({ organizationId, enabled: true, pausedUntil: null }),
                  );
                  return "Autonomia włączona. Automatyczna akceptacja wyłącznie w aktywnych mandatach.";
                })
              }
            >
              Włącz autonomię
            </button>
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
                      pauseReason: "Pauza 24 h ustawiona przez właściciela.",
                    }),
                  );
                  return "Autonomia wstrzymana na 24 godziny.";
                })
              }
            >
              Wstrzymaj na 24 h
            </button>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="mandates-heading">
        <h2 id="mandates-heading">Mandaty właściciela</h2>
        {(summary?.mandates ?? []).length === 0 && (
          <p className="status-empty">
            Brak mandatów. Bez mandatu każda operacja PCAFE wymaga akceptacji
            człowieka. Mandat tworzy właściciel z hasłem i kodem MFA.
          </p>
        )}
        <ul className="modules">
          {(summary?.mandates ?? []).map((mandate) => (
            <li key={mandate.id}>
              <div>
                <strong>
                  {mandate.name} — {STATUS_LABELS[mandate.status] ?? mandate.status}
                </strong>
                <span>
                  Akcje: {mandate.actions.join(", ")}. Limit pojedynczy{" "}
                  {zl(mandate.singleLimitMinor)}, miesięczny{" "}
                  {zl(mandate.monthlyLimitMinor)} (zużyto{" "}
                  {zl(mandate.monthlyUsedMinor)}, zostało{" "}
                  {zl(mandate.monthlyRemainingMinor)}). Pewność min.{" "}
                  {mandate.minConfidence.toFixed(2)}, okno{" "}
                  {mandate.window.fromHour}:00–{mandate.window.toHour}:00.
                  {mandate.suspendReason
                    ? ` Powód wstrzymania: ${mandate.suspendReason}`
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
                                reason: "Wstrzymany przez właściciela.",
                              }),
                            );
                            return `Mandat „${mandate.name}” wstrzymany; oczekujące operacje anulowane.`;
                          })
                        }
                      >
                        Wstrzymaj
                      </button>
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
                            return `Mandat „${mandate.name}” ponownie aktywny.`;
                          })
                        }
                      >
                        Wznów po przeglądzie
                      </button>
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
                              reason: "Odwołany przez właściciela.",
                            }),
                          );
                          return `Mandat „${mandate.name}” odwołany natychmiast i nieodwracalnie.`;
                        })
                      }
                    >
                      Odwołaj mandat
                    </button>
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
                return `Mandat „${name}” utworzony z MFA. Pamiętaj włączyć autonomię kill switchem powyżej.`;
              });
            }}
          >
            <h3>Nowy mandat (właściciel + MFA)</h3>
            <label className="field">
              <span>Nazwa</span>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <fieldset className="field">
              <span>Zakres akcji</span>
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
              <span>Limit pojedynczej operacji (zł)</span>
              <input
                inputMode="decimal"
                value={singleLimit}
                onChange={(e) => setSingleLimit(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Limit miesięczny (zł)</span>
              <input
                inputMode="decimal"
                value={monthlyLimit}
                onChange={(e) => setMonthlyLimit(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Wymagana pewność (0–1)</span>
              <input
                inputMode="decimal"
                value={minConfidence}
                onChange={(e) => setMinConfidence(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Okno godzin Europe/Warsaw (od–do)</span>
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
              <span>NIP-y dozwolone (opcjonalnie, rozdzielone przecinkami)</span>
              <input
                value={allowNips}
                onChange={(e) => setAllowNips(e.target.value)}
              />
            </label>
            <label className="field">
              <span>NIP-y zablokowane</span>
              <input
                value={denyNips}
                onChange={(e) => setDenyNips(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Hasło właściciela</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
              />
            </label>
            <label className="field">
              <span>Kod MFA</span>
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="one-time-code"
              />
            </label>
            <button className="button" disabled={busy} type="submit">
              Utwórz mandat z MFA
            </button>
          </form>
        )}
      </section>

      <section className="panel" aria-labelledby="operations-heading">
        <h2 id="operations-heading">Kolejka operacji PCAFE</h2>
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
              return `Operacja ${result.operation.id}: ${STATUS_LABELS[result.operation.status] ?? result.operation.status}. Decyzja mandatu: ${result.mandateDecision}. ${result.mandateReasons.join(" ")}`;
            });
          }}
        >
          <h3>Zaplanuj operację (Plan + Check GUARDIAN)</h3>
          <label className="field">
            <span>Akcja</span>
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
              ID podmiotu (propozycji dekretacji / faktury / dokumentu; dla
              pakietu płatności opcjonalnie)
            </span>
            <input
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
            />
          </label>
          {opAction === "send-receivable-reminder" && (
            <label className="field">
              <span>E-mail kontrahenta</span>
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
                <span>Odbiorca</span>
                <input value={payName} onChange={(e) => setPayName(e.target.value)} />
              </label>
              <label className="field">
                <span>NIP odbiorcy (opcjonalnie)</span>
                <input value={payNip} onChange={(e) => setPayNip(e.target.value)} />
              </label>
              <label className="field">
                <span>IBAN odbiorcy (szyfrowany, pokazywany tylko po akceptacji)</span>
                <input value={payIban} onChange={(e) => setPayIban(e.target.value)} />
              </label>
              <label className="field">
                <span>Kwota (zł)</span>
                <input
                  inputMode="decimal"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                />
              </label>
              <label className="field">
                <span>Tytuł przelewu</span>
                <input value={payTitle} onChange={(e) => setPayTitle(e.target.value)} />
              </label>
            </>
          )}
          <button className="button" disabled={busy} type="submit">
            Zaplanuj i sprawdź (PCAFE)
          </button>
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
                    ? ` · mandat „${operation.mandateName}”`
                    : " · bez mandatu"}
                  {operation.approval?.mode
                    ? ` · akceptacja: ${operation.approval.mode === "auto" ? "automatyczna w mandacie" : "człowiek"}`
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
                {operation.error && <span>Błąd: {operation.error}</span>}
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
                          return "Operacja zatwierdzona przez człowieka i zakolejkowana do wykonania z jednorazowym tokenem.";
                        })
                      }
                    >
                      Zatwierdź i wykonaj
                    </button>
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
                              reason: "Odrzucone na ekranie Autonomia.",
                            }),
                          );
                          return "Operacja odrzucona; decyzja zapisana jako doświadczenie kolektywu.";
                        })
                      }
                    >
                      Odrzuć
                    </button>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel" aria-labelledby="packages-heading">
        <h2 id="packages-heading">Pakiety płatności do akceptacji</h2>
        <p className="status-empty">
          SALDO przygotowuje dane przelewu, ale nigdy go nie wykonuje.
          Akceptacja pokazuje pełny IBAN osobie decydującej, która płaci we
          własnym banku.
        </p>
        {revealedIban && (
          <p className="form-ok">
            IBAN zaakceptowanego pakietu: <strong>{revealedIban}</strong> —
            wykonaj przelew we własnym banku.
          </p>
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
                  {pkg.dueDate ? ` · termin ${pkg.dueDate}` : ""} ·{" "}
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
                          return "Pakiet zaakceptowany. SALDO nie wykonało przelewu — zapłać we własnym banku.";
                        })
                      }
                    >
                      Akceptuję — pokaż IBAN
                    </button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await fetchJson(
                            `/api/autonomy/payment-packages/${pkg.id}/decide`,
                            post({ organizationId, decision: "reject" }),
                          );
                          return "Pakiet płatności odrzucony.";
                        })
                      }
                    >
                      Odrzuć
                    </button>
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
