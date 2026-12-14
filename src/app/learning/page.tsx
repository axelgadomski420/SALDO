"use client";

import { ph } from "@/app/i18n-client";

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

interface LoopStat {
  loop: string;
  sample: number;
  successes: number;
  rate: number | null;
  priorRate: number | null;
  deltaPp: number | null;
  drift: boolean;
  smallSample: boolean;
  note: string;
}

interface RuleProposal {
  id: string;
  loop: string;
  title: string;
  rationale: string;
  evidenceCount: number;
  shadow: { verdict?: string; note?: string };
  status: string;
  createdAt: string;
}

const LOOP_LABELS: Record<string, string> = {
  get categorization() { return ph("Kategoryzacja transakcji"); },
  get matching() { return ph("Dopasowania transakcja–faktura"); },
  get extraction() { return ph("Ekstrakcja dokumentów"); },
  get forecast() { return ph("Prognozy płynności"); },
  get collections() { return ph("Windykacja (skuteczność przypomnień)"); },
  get offers() { return ph("Oferty (konwersja)"); },
};

interface Parameter {
  id: string;
  parameterKey: string;
  value: number;
  version: number;
  active: boolean;
  createdAt: string;
}

function percent(value: number | null): string {
  return value === null ? ph("brak danych") : `${Math.round(value * 100)}%`;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(data.error ?? ph("Żądanie nie powiodło się."));
  return data;
}

export default function LearningPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [scorecards, setScorecards] = useState<Scorecard[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [loops, setLoops] = useState<LoopStat[]>([]);
  const [ruleProposals, setRuleProposals] = useState<RuleProposal[]>([]);
  const [parameters, setParameters] = useState<Parameter[]>([]);
  const [weeklyReport, setWeeklyReport] = useState<string[]>([]);
  const [boundary, setBoundary] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    const query = `organizationId=${encodeURIComponent(orgId)}`;
    const [cards, proposalData, loopData, ruleData] = await Promise.all([
      fetchJson<{
        scorecards: Scorecard[];
        parameters: Parameter[];
        weeklyReport: string[];
        boundary: string;
      }>(`/api/learning/scorecards?${query}`),
      fetchJson<{ proposals: Proposal[] }>(`/api/learning/proposals?${query}`),
      fetchJson<{ loops: LoopStat[] }>(`/api/learning/loops?${query}`),
      fetchJson<{ proposals: RuleProposal[] }>(
        `/api/learning/rule-proposals?${query}`,
      ),
    ]);
    setLoops(loopData.loops ?? []);
    setRuleProposals(ruleData.proposals ?? []);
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
            : ph("Brak połączenia z serwerem SALDO."),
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
        caught instanceof Error ? caught.message : ph("Operacja nie powiodła się."),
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
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/">{ph("Pulpit")}</Link>
          <Link href="/agents">{ph("Agenci")}</Link>
          <Link href="/agents/memory">{ph("Pamięć agentów")}</Link>
          <Link href="/operator">OPERATOR</Link>
          <Link href="/strategy">{ph("Strategia")}</Link>
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{ph("SALDO COLLECTIVE · Etap III")}</p>
        <h1>{ph("LEARNING mierzy kolektyw i proponuje strojenie.")}</h1>
        <p className="lede">
          {ph("Karty skuteczności, dryf i propozycje zmiany priorytetów ocenione backtestem shadow na historycznych decyzjach.")}{" "}{boundary}
        </p>
      </section>

      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-ok">{notice}</p> : null}

      {organizations.length > 1 ? (
        <label className="field" style={{ maxWidth: 420, marginBottom: 16 }}>
          <span>{ph("Organizacja")}</span>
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
        <h2>{ph("KARTY SKUTECZNOŚCI AGENTÓW")}</h2>
        <ul className="modules">
          {scorecards.map((card) => (
            <li key={card.agentId} style={{ alignItems: "flex-start" }}>
              <div style={{ display: "grid", gap: 4 }}>
                <strong>
                  {card.agentId.toUpperCase()}
                  {card.drift ? ph("· DRYF SKUTECZNOŚCI") : ""}
                  {card.smallSample ? ph("· mała próba") : ""}
                </strong>
                <span>
                  {ph("Ustalenia:")}{" "}{card.findingsTotal}{ph(", rozstrzygnięte:")}{" "}{card.decided}{" "}
                  ({card.acknowledged} potwierdzonych, {card.dismissed}{" "}
                  {ph("odrzuconych) · trafność")}{" "}{percent(card.confirmedRate)} {" "}{ph("· fałszywe alarmy")}{" "}{percent(card.falseInterventionRate)}
                </span>
                <span>
                  {ph("Doświadczenia zweryfikowane:")}{" "}{card.experiencesVerified} {" "}{ph("· średnia skuteczność")}{" "}{percent(card.meanEffectiveness)}
                  {card.forecastMeanAbsErrorMinor !== null
                    ? ph("· błąd kalibracji prognoz śr. {0} zł", (card.forecastMeanAbsErrorMinor / 100).toFixed(2))
                    : ""}
                </span>
                <span>
                  {ph("Trend trafności 30 dni vs poprzednie 60:")}{" "}
                  {percent(card.trend.last30Rate)} vs{" "}
                  {percent(card.trend.priorRate)}
                  {card.trend.deltaPp !== null
                    ? ` (${card.trend.deltaPp > 0 ? "+" : ""}${card.trend.deltaPp} pp)`
                    : ""}
                  {card.trend.smallSample ? ph("— mała próba") : ""}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>{ph("PĘTLE SPRZĘŻENIA (30 DNI VS POPRZEDNIE 30)")}</h2>
        <p className="status-empty">
          {ph("Każda pętla jest mierzona z rzeczywistych wyników: decyzji człowieka, wpłat i konwersji. Spadek skuteczności o co najmniej 20 pp przy wystarczającej próbie zgłasza alert dryfu.")}
        </p>
        <ul className="modules">
          {loops.map((loop) => (
            <li key={loop.loop} style={{ alignItems: "flex-start" }}>
              <div style={{ display: "grid", gap: 4 }}>
                <strong>
                  {LOOP_LABELS[loop.loop] ?? loop.loop}
                  {loop.drift ? ph("· ALERT DRYFU") : ""}
                  {loop.smallSample ? ph("· mała próba") : ""}
                </strong>
                <span>
                  {ph("Skuteczność:")} {percent(loop.rate)} ({loop.successes}/
                  {loop.sample})
                  {loop.deltaPp !== null
                    ? ph("· zmiana {0} pp", loop.deltaPp)
                    : ""}
                </span>
                <span>{loop.note}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>{ph("PROPOZYCJE REGUŁ DO AKCEPTACJI")}</h2>
        <button
          className="button"
          disabled={busy || !organizationId}
          onClick={() =>
            void act(async () => {
              const data = await post("/api/learning/rule-proposals", {});
              const created = (data.created as unknown[] | undefined)?.length ?? 0;
              return ph("Przegląd propozycji reguł zakończony: nowych propozycji {0}.", created);
            })
          }
        >
          {ph("Uruchom przegląd propozycji reguł")}
        </button>
        {ruleProposals.length === 0 ? (
          <p className="status-empty" style={{ marginTop: 16 }}>
            {ph("Brak propozycji reguł. LEARNING proponuje regułę dopiero po przekroczeniu progu dowodów i porównaniu shadow na historii — nigdy nie aktywuje jej samodzielnie.")}
          </p>
        ) : (
          <ul className="modules" style={{ marginTop: 16 }}>
            {ruleProposals.map((proposal) => (
              <li key={proposal.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <strong>
                    {proposal.title} {ph("·")} {proposal.status}
                  </strong>
                  <span>{proposal.rationale}</span>
                  <span>
                    {ph("Dowody:")} {proposal.evidenceCount}
                    {proposal.shadow?.note
                      ? ` · ${proposal.shadow.note}`
                      : ""}
                    {proposal.shadow?.verdict
                      ? ph(" Werdykt shadow: {0}.", proposal.shadow.verdict)
                      : ""}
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
                            `/api/learning/rule-proposals/${proposal.id}/decide`,
                            { decision: "approved" },
                          );
                          return ph("Propozycja zaakceptowana. Reguła kategoryzacji jest aktywna i usuwalna w module Bankowość; propozycje doradcze wymagają jeszcze Twojej decyzji wykonawczej.");
                        })
                      }
                    >
                      {ph("Zatwierdź")}
                    </button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await post(
                            `/api/learning/rule-proposals/${proposal.id}/decide`,
                            { decision: "rejected" },
                          );
                          return ph("Propozycja odrzucona; nic się nie zmieniło.");
                        })
                      }
                    >
                      {ph("Odrzuć")}
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>{ph("PROPOZYCJE STROJENIA (TRYB SHADOW)")}</h2>
        <button
          className="button"
          disabled={busy || !organizationId}
          onClick={() =>
            void act(async () => {
              const data = await post("/api/learning/proposals", {});
              const created = (data.created as unknown[] | undefined)?.length ?? 0;
              return ph("Przegląd LEARNING zakończony: nowych propozycji {0}.", created);
            })
          }
        >
          {ph("Uruchom przegląd LEARNING")}</button>
        {proposals.length === 0 ? (
          <p className="status-empty" style={{ marginTop: 16 }}>
            {ph("Brak propozycji. LEARNING potrzebuje co najmniej kilku rozstrzygniętych ustaleń tego samego typu, aby proponować zmianę priorytetu — nie stroi na szumie.")}</p>
        ) : (
          <ul className="modules" style={{ marginTop: 16 }}>
            {proposals.map((proposal) => (
              <li key={proposal.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <strong>
                    {proposal.parameterKey}: {proposal.currentValue} →{" "}
                    {proposal.proposedValue} {" "}{ph("pkt ·")}{" "}{proposal.status}
                  </strong>
                  <span>{proposal.rationale}</span>
                  <span>
                    {ph("Backtest shadow:")}{" "}{proposal.backtest.note} Werdykt:{" "}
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
                          return ph("Parametr aktywowany jako nowa wersja; możesz go cofnąć rollbackiem.");
                        })
                      }
                    >
                      {ph("Zatwierdź")}</button>
                    <button
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await post(
                            `/api/learning/proposals/${proposal.id}/decide`,
                            { decision: "rejected" },
                          );
                          return ph("Propozycja odrzucona; nic się nie zmieniło.");
                        })
                      }
                    >
                      {ph("Odrzuć")}</button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>{ph("AKTYWNE PARAMETRY I ROLLBACK")}</h2>
        {activeParameters.length === 0 ? (
          <p className="status-empty">
            {ph("Brak aktywnych parametrów strojenia — priorytety ustaleń wynikają wyłącznie z reguł i pamięci doświadczeń.")}</p>
        ) : (
          <ul className="modules">
            {activeParameters.map((parameter) => (
              <li key={parameter.id} style={{ alignItems: "flex-start" }}>
                <div style={{ display: "grid", gap: 4 }}>
                  <strong>
                    {parameter.parameterKey}: {parameter.value} {" "}{ph("pkt (wersja")}{" "}
                    {parameter.version})
                  </strong>
                  <span>
                    {ph("Historia wersji:")}{" "}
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
                      return ph("Rollback wykonany: parametr = {0} pkt (nowa wersja {1}).", rolled.value, rolled.version);
                    })
                  }
                >
                  {ph("Rollback")}</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>{ph("RAPORT TYGODNIOWY UCZENIA")}</h2>
        <ul className="modules">
          {weeklyReport.map((line, index) => (
            <li key={index}>
              <span>{line}</span>
            </li>
          ))}
        </ul>
        <p className="status-empty">
          {ph("Ten sam raport trafia do poniedziałkowego Daily Briefingu.")}</p>
      </section>
    </main>
  );
}
