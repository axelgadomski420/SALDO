"use client";

import { ph } from "@/app/i18n-client";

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
            ? ph("Autonomia WŁĄCZONA: {0} aktywnych mandatów{1}.", activeMandates, awaiting > 0 ? ph(", {0} operacji PCAFE czeka na Twoją decyzję", awaiting) : "")
            : ph("Autonomia wyłączona (kill switch) — operacje wymagają akceptacji człowieka.");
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
    return <p className="status-empty">{ph("Wczytuję obraz przedsiębiorstwa…")}</p>;
  }
  if (state.kind !== "ready") {
    return (
      <EmptyState
        title={ph("Brak danych przedsiębiorstwa")}
        description={ph("Zaloguj się, załóż organizację i przejdź kreator onboardingu: profil firmy, KSeF lub import wyciągu, dane startowe i pierwszy przebieg agentów. Wtedy zobaczysz tu kondycję firmy, prognozę płynności i ustalenia agentów. Do tego czasu nie pokazujemy żadnych liczb — SALDO nie zgaduje finansów Twojej firmy.")}
        actionHref="/onboarding"
        actionLabel={ph("Rozpocznij onboarding")}
        secondaryHref="/register"
        secondaryLabel={ph("Załóż konto")}
      />
    );
  }

  const { twin, base, startingKnown, openFindings, briefingHeadline, autonomyLine } = state;
  const risk = base?.firstNegativeDate && startingKnown;
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <p className="status-empty">
        {twin.health.score !== null
          ? ph("Kondycja firmy: {0}/100 (formuła jawna, rozbicie na ekranie Future).", twin.health.score)
          : ph("Za mało danych na ocenę kondycji.")}
        {twin.cash.totalMinor !== null
          ? ph("Gotówka na rachunkach: {0}.", zl(twin.cash.totalMinor))
          : ph("Brak salda z banku.")}
        {twin.grantFirewall && twin.grantFirewall.projects.length > 0
          ? ph("Grant Firewall: zastrzeżone projektowo {0}, swobodne {1}.", zl(twin.grantFirewall.restrictedMinor), twin.cash.freeMinor !== null && twin.cash.freeMinor !== undefined ? zl(twin.cash.freeMinor) : ph("nieznane bez salda"))
          : ""}
        {twin.receivables.overdueMinor > 0
          ? ph("Przeterminowane należności: {0} ({1} faktur).", zl(twin.receivables.overdueMinor), twin.receivables.overdueCount)
          : ph("Brak przeterminowanych należności.")}
        {risk
          ? ph("Prognoza bazowa: saldo poniżej zera od {0}.", base.firstNegativeDate)
          : base && startingKnown
            ? ph("Prognoza 90 dni: najniższe saldo {0} ({1}).", zl(base.minBalanceMinor), base.minBalanceDate)
            : ""}
        {twin.tax.nextObligation
          ? ph("Najbliższy obowiązek podatkowy: {0} ({1}).", twin.tax.nextObligation.title, twin.tax.nextObligation.dueDate)
          : ""}
        {openFindings > 0
          ? ph("Agenci mają {0} otwartych ustaleń.", openFindings)
          : ph("Brak otwartych ustaleń agentów.")}
      </p>
      {autonomyLine ? (
        <p className="status-empty">
          {autonomyLine} <Link href="/autonomy">{ph("Mandaty i operacje PCAFE")}</Link>
        </p>
      ) : null}
      {briefingHeadline ? (
        <p className="status-empty">
          {ph("Dzisiejszy briefing:")}{" "}{briefingHeadline}{" "}
          <Link href="/briefing">{ph("Czytaj całość")}</Link>
        </p>
      ) : null}
      <p className="status-empty">
        <Link href="/future">{ph("Prognoza płynności i Digital Twin")}</Link>
        {" · "}
        <Link href="/agents">{ph("Ustalenia agentów")}</Link>
        {" · "}
        <Link href="/taxes">{ph("Podatki i terminy")}</Link>
        {" · "}
        <Link href="/ngo">{ph("SALDO FOUNDATION i Grant Firewall")}</Link>
      </p>
    </div>
  );
}
