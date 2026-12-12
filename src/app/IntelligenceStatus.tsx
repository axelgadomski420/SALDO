"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatMoney } from "@/domain/money";
import EmptyState from "./EmptyState";

interface TwinResponse {
  twin: {
    hasData: boolean;
    cash: {
      totalMinor: number | null;
      restrictedMinor?: number;
      freeMinor?: number | null;
    };
    grantFirewall?: {
      restrictedMinor: number;
      projects: unknown[];
    };
    receivables: { openMinor: number; overdueMinor: number; overdueCount: number };
    tax: {
      vatPayableMinor: number | null;
      vatDueDate: string;
      nextObligation: { title: string; dueDate: string } | null;
    };
    health: { score: number | null };
  };
}

interface ForecastResponse {
  forecast: {
    startingKnown: boolean;
    scenarios: {
      assumptions: { id: string };
      minBalanceMinor: number;
      minBalanceDate: string;
      firstNegativeDate: string | null;
    }[];
  };
}

function zl(minor: number): string {
  return formatMoney({ minor, currency: "PLN" });
}

/**
 * Live SALDO INTELLIGENCE STATUS from the Digital Twin. When the user is
 * not logged in or the organization has no data yet, it shows the honest
 * empty state instead of invented numbers.
 */
export default function IntelligenceStatus() {
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "empty" }
    | {
        kind: "ready";
        twin: TwinResponse["twin"];
        base: ForecastResponse["forecast"]["scenarios"][number] | undefined;
        startingKnown: boolean;
        openFindings: number;
        briefingHeadline: string | null;
        autonomyLine: string | null;
      }
  >({ kind: "loading" });

  useEffect(() => {
    void (async () => {
      try {
        const orgResponse = await fetch("/api/organizations");
        if (!orgResponse.ok) {
          setState({ kind: "empty" });
          return;
        }
        const orgData = (await orgResponse.json()) as {
          organizations: { id: string }[];
        };
        const organizationId = orgData.organizations?.[0]?.id;
        if (!organizationId) {
          setState({ kind: "empty" });
          return;
        }
        const query = `organizationId=${encodeURIComponent(organizationId)}`;
        const [twinResponse, forecastResponse, findingsResponse, briefingResponse, autonomyResponse] =
          await Promise.all([
            fetch(`/api/twin?${query}`),
            fetch(`/api/future/cashflow?${query}&days=90`),
            fetch(`/api/agents/findings?${query}&status=open`),
            fetch(`/api/briefing/today?${query}`),
            fetch(`/api/autonomy?${query}`),
          ]);
        if (!twinResponse.ok) {
          setState({ kind: "empty" });
          return;
        }
        const twin = ((await twinResponse.json()) as TwinResponse).twin;
        if (!twin.hasData) {
          setState({ kind: "empty" });
          return;
        }
        const forecast = forecastResponse.ok
          ? ((await forecastResponse.json()) as ForecastResponse).forecast
          : null;
        const findings = findingsResponse.ok
          ? ((await findingsResponse.json()) as { findings: unknown[] }).findings
          : [];
        const briefingHeadline = briefingResponse.ok
          ? ((await briefingResponse.json()) as {
              briefing: { headline: string } | null;
            }).briefing?.headline ?? null
          : null;
        let autonomyLine: string | null = null;
        if (autonomyResponse.ok) {
          const autonomy = (await autonomyResponse.json()) as {
            settings: { enabled: boolean; pausedUntil: string | null };
            mandates: { status: string }[];
            operations: { status: string }[];
          };
          const activeMandates = autonomy.mandates.filter(
            (m) => m.status === "active",
          ).length;
          const awaiting = autonomy.operations.filter(
            (o) => o.status === "awaiting_approval",
          ).length;
          autonomyLine = autonomy.settings.enabled
            ? `Autonomia WŁĄCZONA: ${activeMandates} aktywnych mandatów${awaiting > 0 ? `, ${awaiting} operacji PCAFE czeka na Twoją decyzję` : ""}.`
            : "Autonomia wyłączona (kill switch) — operacje wymagają akceptacji człowieka.";
        }
        setState({
          kind: "ready",
          twin,
          base: forecast?.scenarios.find((s) => s.assumptions.id === "base"),
          startingKnown: forecast?.startingKnown ?? false,
          openFindings: findings.length,
          briefingHeadline,
          autonomyLine,
        });
      } catch {
        setState({ kind: "empty" });
      }
    })();
  }, []);

  if (state.kind === "loading") {
    return <p className="status-empty">Wczytuję obraz przedsiębiorstwa…</p>;
  }
  if (state.kind !== "ready") {
    return (
      <EmptyState
        title="Brak danych przedsiębiorstwa"
        description="Zaloguj się, załóż organizację i przejdź kreator onboardingu: profil firmy, KSeF lub import wyciągu, dane startowe i pierwszy przebieg agentów. Wtedy zobaczysz tu kondycję firmy, prognozę płynności i ustalenia agentów. Do tego czasu nie pokazujemy żadnych liczb — SALDO nie zgaduje finansów Twojej firmy."
        actionHref="/onboarding"
        actionLabel="Rozpocznij onboarding"
        secondaryHref="/register"
        secondaryLabel="Załóż konto"
      />
    );
  }

  const { twin, base, startingKnown, openFindings, briefingHeadline, autonomyLine } = state;
  const risk = base?.firstNegativeDate && startingKnown;
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <p className="status-empty">
        {twin.health.score !== null
          ? `Kondycja firmy: ${twin.health.score}/100 (formuła jawna, rozbicie na ekranie Future). `
          : "Za mało danych na ocenę kondycji. "}
        {twin.cash.totalMinor !== null
          ? `Gotówka na rachunkach: ${zl(twin.cash.totalMinor)}. `
          : "Brak salda z banku. "}
        {twin.grantFirewall && twin.grantFirewall.projects.length > 0
          ? `Grant Firewall: zastrzeżone projektowo ${zl(twin.grantFirewall.restrictedMinor)}, swobodne ${twin.cash.freeMinor !== null && twin.cash.freeMinor !== undefined ? zl(twin.cash.freeMinor) : "nieznane bez salda"}. `
          : ""}
        {twin.receivables.overdueMinor > 0
          ? `Przeterminowane należności: ${zl(twin.receivables.overdueMinor)} (${twin.receivables.overdueCount} faktur). `
          : "Brak przeterminowanych należności. "}
        {risk
          ? `Prognoza bazowa: saldo poniżej zera od ${base.firstNegativeDate}. `
          : base && startingKnown
            ? `Prognoza 90 dni: najniższe saldo ${zl(base.minBalanceMinor)} (${base.minBalanceDate}). `
            : ""}
        {twin.tax.nextObligation
          ? `Najbliższy obowiązek podatkowy: ${twin.tax.nextObligation.title} (${twin.tax.nextObligation.dueDate}). `
          : ""}
        {openFindings > 0
          ? `Agenci mają ${openFindings} otwartych ustaleń.`
          : "Brak otwartych ustaleń agentów."}
      </p>
      {autonomyLine ? (
        <p className="status-empty">
          {autonomyLine} <Link href="/autonomy">Mandaty i operacje PCAFE</Link>
        </p>
      ) : null}
      {briefingHeadline ? (
        <p className="status-empty">
          Dzisiejszy briefing: {briefingHeadline}{" "}
          <Link href="/briefing">Czytaj całość</Link>
        </p>
      ) : null}
      <p className="status-empty">
        <Link href="/future">Prognoza płynności i Digital Twin</Link>
        {" · "}
        <Link href="/agents">Ustalenia agentów</Link>
        {" · "}
        <Link href="/taxes">Podatki i terminy</Link>
        {" · "}
        <Link href="/ngo">NGO PRO i Grant Firewall</Link>
      </p>
    </div>
  );
}
