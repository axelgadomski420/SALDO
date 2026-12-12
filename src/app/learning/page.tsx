"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface Scorecard {
  agentId: string;
  findingsTotal: number;
  decided: number;
  acknowledged: number;
  dismissed: number;
  confirmedRate: number | null;
  falseInterventionRate: number | null;
  experiencesVerified: number;
  meanEffectiveness: number | null;
  forecastMeanAbsErrorMinor: number | null;
  trend: {
    last30Rate: number | null;
    priorRate: number | null;
    deltaPp: number | null;
    smallSample: boolean;
  };
  drift: boolean;
  smallSample: boolean;
}

interface Proposal {
  id: string;
  parameterKey: string;
  agentId: string;
  findingType: string;
  currentValue: number;
  proposedValue: number;
  rationale: string;
  backtest: {
    sampleDecided: number;
    netBenefit: number;
    verdict: string;
    note: string;
  };
  status: string;
  createdAt: string;
}

interface Parameter {
  id: string;
  parameterKey: string;
  value: number;
  version: number;
  active: boolean;
  createdAt: string;
}

function percent(value: number | null): string {
  return value === null ? "brak danych" : `${Math.round(value * 100)}%`;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? "Żądanie nie powiodło się.");
  return data;
}

export default function LearningPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [scorecards, setScorecards] = useState<Scorecard[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [parameters, setParameters] = useState<Parameter[]>([]);
  const [weeklyReport, setWeeklyReport] = useState<string[]>([]);
  const [boundary, setBoundary] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    const query = `organizationId=${encodeURIComponent(orgId)}`;
    const [cards, proposalData] = await Promise.all([
      fetchJson<{
        scorecards: Scorecard[];
        parameters: Parameter[];
        weeklyReport: string[];
        boundary: string;
      }>(`/api/learning/scorecards?${query}`),
      fetchJson<{ proposals: Proposal[] }>(`/api/learning/proposals?${query}`),
    ]);
    setScorecards(cards.scorecards);
    setParameters(cards.parameters);
    setWeeklyReport(cards.weeklyReport);
    setBoundary(cards.boundary);
    setProposals(proposalData.proposals);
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
        if (orgId) await load(orgId);
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : "Brak połączenia z serwerem SALDO.",
        );
      }
    })();
  }, [load]);

  async function act(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      await load(organizationId);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Operacja nie powiodła się.",
      );
    } finally {
      setBusy(false);
    }
  }

  const post = (url: string, body: Record<string, unknown>) =>
    fetchJson<Record<string, unknown>>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, ...body }),
    });

  const activeParameters = parameters.filter((p) => p.active);

  return (
    <main className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label="Nawigacja">
          <Link href="/">Pulpit</Link>
          <Link href="/agents">Agenci</Link>
          <Link href="/agents/memory">Pamięć agentów</Link>
          <Link href="/operator">OPERATOR</Link>
          <Link href="/strategy">Strategia</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">SALDO COLLECTIVE · Etap III</p>
        <h1>LEARNING mierzy kolektyw i proponuje strojenie.</h1>
        <p className="lede">
          Karty skuteczności, dryf i propozycje zmiany priorytetów ocenione
          backtestem shadow na historycznych decyzjach. {boundary}
        </p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      {organizations.length > 1 ? (
        <label className="field" style={{ maxWidth: 420, marginBottom: 16 }}>
          <span>Organizacja</span>
          <select
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              void load(e.target.value);
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.legalName}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <section className="panel">
        <h2>KARTY SKUTECZNOŚCI AGENTÓW</h2>
        <ul className="modules">
          {scorecards.map((card) => (
            <li key={card.agentId} style={{ alignItems: "flex-start" }}>
              <div style={{ display: "grid", gap: 4 }}>
                <strong>
                  {card.agentId.toUpperCase()}
                  {card.drift ? " · DRYF SKUTECZNOŚCI" : ""}
                  {card.smallSample ? " · mała próba" : ""}
                </strong>
                <span>
                  Ustalenia: {card.findingsTotal}, rozstrzygnięte: {card.decided}{" "}
                  ({card.acknowledged} potwierdzonych, {card.dismissed}{" "}
                  odrzuconych) · trafność {percent(card.confirmedRate)} ·
                  fałszywe alarmy {percent(card.falseInterventionRate)}
                </span>
                <span>
                  Doświadczenia zweryfikowane: {card.experiencesVerified} ·
                  średnia skuteczność {percent(card.meanEffectiveness)}
                  {card.forecastMeanAbsErrorMinor !== null
                    ? ` · błąd kalibracji prognoz śr. ${(card.forecastMeanAbsErrorMinor / 100).toFixed(2)} zł`
                    : ""}
                </span>
                <span>
                  Trend trafności 30 dni vs poprzednie 60:{" "}
                  {percent(card.trend.last30Rate)} vs{" "}
                  {percent(card.trend.priorRate)}
                  {card.trend.deltaPp !== null
                    ? ` (${card.trend.deltaPp > 0 ? "+" : ""}${card.trend.deltaPp} pp)`
                    : ""}
                  {card.trend.smallSample ? " — mała próba" : ""}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>PROPOZYCJE STROJENIA (TRYB SHADOW)</h2>
        <button
          className="button"
          disabled={busy || !organizationId}
          onClick={() =>
            void act(async () => {
              const data = await post("/api/learning/proposals", {});
              const created = (data.created as unknown[] | undefined)?.length ?? 0;
              return `Przegląd LEARNING zakończony: nowych propozycji ${created}.`;
            })
          }
        >
          Uruchom przegląd LEARNING
        </button>
        {proposals.length === 0 ? (
          <p className="status-empty" style={{ marginTop: 16 }}>
            Brak propozycji. LEARNING potrzebuje co najmniej kilku
            rozstrzygniętych ustaleń tego samego typu, aby proponować zmianę
            priorytetu — nie stroi na szumie.
          </p>
        ) : (
          <ul className="modules" style={{ marginTop: 16 }}>
            {proposals.map((proposal) => (
              <li key={proposal.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <strong>
                    {proposal.parameterKey}: {proposal.currentValue} →{" "}
                    {proposal.proposedValue} pkt · {proposal.status}
                  </strong>
                  <span>{proposal.rationale}</span>
                  <span>
                    Backtest shadow: {proposal.backtest.note} Werdykt:{" "}
                    {proposal.backtest.verdict}.
                  </span>
                </div>
                {proposal.status === "proposed" ? (
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await post(
                            `/api/learning/proposals/${proposal.id}/decide`,
                            { decision: "approved" },
                          );
                          return "Parametr aktywowany jako nowa wersja; możesz go cofnąć rollbackiem.";
                        })
                      }
                    >
                      Zatwierdź
                    </button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await post(
                            `/api/learning/proposals/${proposal.id}/decide`,
                            { decision: "rejected" },
                          );
                          return "Propozycja odrzucona; nic się nie zmieniło.";
                        })
                      }
                    >
                      Odrzuć
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>AKTYWNE PARAMETRY I ROLLBACK</h2>
        {activeParameters.length === 0 ? (
          <p className="status-empty">
            Brak aktywnych parametrów strojenia — priorytety ustaleń wynikają
            wyłącznie z reguł i pamięci doświadczeń.
          </p>
        ) : (
          <ul className="modules">
            {activeParameters.map((parameter) => (
              <li key={parameter.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 4 }}>
                  <strong>
                    {parameter.parameterKey}: {parameter.value} pkt (wersja{" "}
                    {parameter.version})
                  </strong>
                  <span>
                    Historia wersji:{" "}
                    {parameters
                      .filter((p) => p.parameterKey === parameter.parameterKey)
                      .map((p) => `v${p.version}=${p.value}`)
                      .join(", ")}
                  </span>
                </div>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const data = await post(
                        "/api/learning/parameters/rollback",
                        { parameterKey: parameter.parameterKey },
                      );
                      const rolled = data.parameter as { value: number; version: number };
                      return `Rollback wykonany: parametr = ${rolled.value} pkt (nowa wersja ${rolled.version}).`;
                    })
                  }
                >
                  Rollback
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>RAPORT TYGODNIOWY UCZENIA</h2>
        <ul className="modules">
          {weeklyReport.map((line, index) => (
            <li key={index}>
              <span>{line}</span>
            </li>
          ))}
        </ul>
        <p className="status-empty">
          Ten sam raport trafia do poniedziałkowego Daily Briefingu.
        </p>
      </section>
    </main>
  );
}
