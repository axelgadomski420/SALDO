"use client";

import { ph } from "@/app/i18n-client";
import {
  lumenAreaPath,
  lumenDeadlineIndex,
  lumenFlowIndex,
  lumenNextEvent,
  lumenPointAt,
  lumenRestingPath,
  lumenScale,
  lumenSmoothPath,
} from "@/domain/lumen";
import { useEffect, useId, useState } from "react";

/**
 * LUMEN — the living liquidity line (docs/LUMEN_STYLE.md).
 *
 * The line is the base-scenario daily balance series of the real
 * forecast for the active organization — the same numbers the hero
 * metric prints — drawn as the style signature. States are honest:
 * while loading and whenever the starting balance is unknown, the
 * line rests (a fixed calm wave) and the caption says "brak danych";
 * no curve is ever drawn from invented values. The nearest statutory
 * deadline inside the horizon gets a warm light point on the line at
 * its date, with a text label in the caption — never colour alone.
 *
 * Motion is transform/opacity only in CSS (the pulse rings). The
 * Ultimate Pro travelling light is different: a point advances from
 * one REAL series point to the next, so its height is always a real
 * daily balance; reduced motion stops the interval and leaves the
 * line static. The contrast theme thickens the line and drops the
 * glow via the --lumen-* tokens.
 */

export interface LumenForecastEvent {
  date: string;
  label: string;
  amountMinor: number;
}

export interface LumenForecastData {
  asOf: string;
  days: number;
  startingKnown: boolean;
  startingMinor: number;
  baseSeries: readonly number[];
  endingMinor: number;
  events?: readonly LumenForecastEvent[];
}

export interface LumenDeadlineMark {
  date: string;
  title: string;
}

interface LumenLineProps {
  organizationId?: string;
  /** Preloaded forecast (e.g. /future already fetched it). */
  forecast?: LumenForecastData | null;
  deadline?: LumenDeadlineMark | null;
  /** "signature" = static decorative sign (login, empty states). */
  variant?: "live" | "signature";
}

const WIDTH = 720;
const HEIGHT = 168;
const PAD = 10;

function zl(minor: number): string {
  return new Intl.NumberFormat("pl-PL", {
    style: "currency",
    currency: "PLN",
  }).format(minor / 100);
}

interface ForecastResponse {
  forecast?: {
    asOf: string;
    days: number;
    startingKnown: boolean;
    startingMinor: number;
    scenarios: {
      assumptions: { id: string };
      dailyBalanceMinor: number[];
      endingMinor: number;
      events?: LumenForecastEvent[];
    }[];
  };
}

function toLumenData(data: ForecastResponse["forecast"]): LumenForecastData | null {
  if (!data) return null;
  const base = data.scenarios.find((s) => s.assumptions.id === "base");
  if (!base || base.dailyBalanceMinor.length === 0) return null;
  return {
    asOf: data.asOf,
    days: data.days,
    startingKnown: data.startingKnown,
    startingMinor: data.startingMinor,
    baseSeries: base.dailyBalanceMinor,
    endingMinor: base.endingMinor,
    events: base.events ?? [],
  };
}

export default function LumenLine({
  organizationId,
  forecast,
  deadline,
  variant = "live",
}: LumenLineProps) {
  const rawId = useId();
  const gradientId = `lumen-grad-${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const areaId = `lumen-area-${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const [fetched, setFetched] = useState<LumenForecastData | null>(null);
  const [fetchDone, setFetchDone] = useState(false);
  const [flowTick, setFlowTick] = useState(0);

  useEffect(() => {
    if (variant === "signature" || forecast !== undefined || !organizationId) {
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(
          `/api/future/cashflow?organizationId=${encodeURIComponent(organizationId)}&days=90`,
        );
        const data = (await response.json().catch(() => ({}))) as ForecastResponse;
        if (!cancelled) setFetched(response.ok ? toLumenData(data.forecast) : null);
      } catch {
        if (!cancelled) setFetched(null);
      } finally {
        if (!cancelled) setFetchDone(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [variant, forecast, organizationId]);

  const flowSource = forecast !== undefined ? forecast : fetched;
  const flowPointCount = flowSource?.baseSeries.length ?? 0;
  const canFlow = Boolean(
    variant === "live" && flowSource?.startingKnown && flowPointCount > 1,
  );

  useEffect(() => {
    if (!canFlow) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setFlowTick((tick) => tick + 1);
    }, 150);
    return () => window.clearInterval(timer);
  }, [canFlow, flowPointCount]);

  if (variant === "signature") {
    return (
      <div className="lumen-signature" aria-hidden="true">
        <svg
          className="lumen-svg"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.25" />
              <stop offset="50%" stopColor="var(--accent)" stopOpacity="0.95" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.25" />
            </linearGradient>
          </defs>
          <g className="lumen-glow">
            <path
              className="lumen-path"
              pathLength={1}
              d={lumenRestingPath(WIDTH, HEIGHT, PAD)}
              stroke={`url(#${gradientId})`}
            />
          </g>
          {/* AXUI Wygląd 1, wybór sędziego CORE: linia sygnatury wariant
              B „Po — węzeł sprawy" — wyraźny węzeł na linii (jak węzły
              zdarzeń/terminów w wariancie live); etykieta z wartością
              żyje w podpisie figcaption wariantu live. */}
          <circle
            className="lumen-signature-node"
            cx={WIDTH - PAD - (WIDTH - 2 * PAD) / 4}
            cy={HEIGHT / 2}
            r="5.5"
            fill="var(--panel)"
            stroke="var(--accent)"
            strokeWidth="2.5"
          />
        </svg>
      </div>
    );
  }

  const data = forecast !== undefined ? forecast : fetched;
  const hasData = Boolean(
    data && data.startingKnown && data.baseSeries.length > 1,
  );
  const loading = forecast === undefined && !fetchDone && Boolean(organizationId);

  const summary = hasData && data
    ? ph(
        "Przepływ pieniędzy według prognozy bazowej: saldo początkowe {0}, saldo końcowe {1}.",
        zl(data.startingMinor),
        zl(data.endingMinor),
      )
    : ph("Linia płynności: brak danych — wgraj wyciąg albo podłącz bank.");

  let linePath = lumenRestingPath(WIDTH, HEIGHT, PAD);
  let areaPath = "";
  let zeroY: number | null = null;
  let mark: { x: number; y: number } | null = null;
  let markIndex: number | null = null;
  let flowPoint: { x: number; y: number } | null = null;
  let nextEvent: ReturnType<typeof lumenNextEvent<LumenForecastEvent>> = null;
  let eventPoint: { x: number; y: number } | null = null;
  if (hasData && data) {
    linePath = lumenSmoothPath(data.baseSeries, WIDTH, HEIGHT, PAD);
    areaPath = lumenAreaPath(data.baseSeries, WIDTH, HEIGHT, PAD);
    const scale = lumenScale(data.baseSeries, WIDTH, HEIGHT, PAD);
    zeroY = scale.min < 0 ? scale.y(0) : null;
    const flowIndex = lumenFlowIndex(flowTick, data.baseSeries.length);
    if (flowIndex !== null) {
      flowPoint = lumenPointAt(data.baseSeries, flowIndex, WIDTH, HEIGHT, PAD);
    }
    nextEvent = lumenNextEvent(data.events ?? [], data.asOf, data.days);
    if (nextEvent) {
      eventPoint = lumenPointAt(
        data.baseSeries,
        nextEvent.index,
        WIDTH,
        HEIGHT,
        PAD,
      );
    }
    if (deadline) {
      markIndex = lumenDeadlineIndex(data.asOf, deadline.date, data.days);
      if (markIndex !== null) {
        mark = lumenPointAt(data.baseSeries, markIndex, WIDTH, HEIGHT, PAD);
      }
    }
  }

  return (
    <figure className="lumen-figure">
      <svg
        className="lumen-svg"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={summary}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.55" />
            <stop offset="55%" stopColor="var(--accent)" stopOpacity="1" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.75" />
          </linearGradient>
          <linearGradient id={areaId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {zeroY !== null ? (
          <line
            x1={PAD}
            x2={WIDTH - PAD}
            y1={zeroY}
            y2={zeroY}
            stroke="var(--muted)"
            strokeDasharray="4 4"
            strokeWidth="1"
          />
        ) : null}
        {areaPath ? <path d={areaPath} fill={`url(#${areaId})`} /> : null}
        <g className="lumen-glow">
          <path
            className="lumen-path"
            pathLength={1}
            d={linePath}
            stroke={`url(#${gradientId})`}
          />
        </g>
        {flowPoint ? (
          <g className="lumen-flow-point" aria-hidden="true">
            <circle
              className="lumen-flow-halo"
              cx={flowPoint.x}
              cy={flowPoint.y}
              r="13"
            />
            <circle
              className="lumen-flow-core"
              cx={flowPoint.x}
              cy={flowPoint.y}
              r="4.5"
            />
          </g>
        ) : null}
        {eventPoint ? (
          <g className="lumen-event-point" aria-hidden="true">
            <circle
              className="lumen-event-pulse"
              cx={eventPoint.x}
              cy={eventPoint.y}
              r="9"
            />
            <circle
              className="lumen-event-core"
              cx={eventPoint.x}
              cy={eventPoint.y}
              r="5"
            />
          </g>
        ) : null}
        {mark ? (
          <g>
            <line
              x1={mark.x}
              x2={mark.x}
              y1={PAD}
              y2={HEIGHT - PAD}
              stroke="var(--lumen-warm)"
              strokeDasharray="3 5"
              strokeWidth="1"
            />
            <circle
              className="lumen-pulse"
              cx={mark.x}
              cy={mark.y}
              r="7"
              fill="none"
              stroke="var(--lumen-warm)"
              strokeWidth="1.5"
            />
            <circle cx={mark.x} cy={mark.y} r="4" fill="var(--lumen-warm)" />
          </g>
        ) : null}
      </svg>
      <figcaption className="lumen-caption">
        <span>
          {hasData ? `${ph("Linia płynności")}: ${summary}` : summary}
          {loading ? ` (${ph("wczytywanie…")})` : ""}
        </span>
        {nextEvent ? (
          <span className="lumen-event-text">
            {ph(
              "Najbliższe zdarzenie prognozy: {0} — {1} ({2})",
              nextEvent.event.date,
              nextEvent.event.label,
              zl(nextEvent.event.amountMinor),
            )}
          </span>
        ) : null}
        {deadline ? (
          <span className="lumen-deadline-text">
            {ph("Najbliższy termin ustawowy: {0} — {1}", deadline.date, deadline.title)}
            {markIndex === null && hasData
              ? ` (${ph("poza horyzontem linii")})`
              : ""}
          </span>
        ) : null}
      </figcaption>
    </figure>
  );
}
