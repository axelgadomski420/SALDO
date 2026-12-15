"use client";

import { ph } from "@/app/i18n-client";
import {
  lumenAreaPath,
  lumenDeadlineIndex,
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
 * Motion is transform/opacity only (the pulse ring); the global
 * reduced-motion rules freeze it, and the contrast theme thickens
 * the line and drops the glow via the --lumen-* tokens.
 */

export interface LumenForecastData {
  asOf: string;
  days: number;
  startingKnown: boolean;
  startingMinor: number;
  baseSeries: readonly number[];
  endingMinor: number;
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
              d={lumenRestingPath(WIDTH, HEIGHT, PAD)}
              stroke={`url(#${gradientId})`}
            />
          </g>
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
  if (hasData && data) {
    linePath = lumenSmoothPath(data.baseSeries, WIDTH, HEIGHT, PAD);
    areaPath = lumenAreaPath(data.baseSeries, WIDTH, HEIGHT, PAD);
    const scale = lumenScale(data.baseSeries, WIDTH, HEIGHT, PAD);
    zeroY = scale.min < 0 ? scale.y(0) : null;
    if (deadline) {
      markIndex = lumenDeadlineIndex(data.asOf, deadline.date, data.days);
      if (markIndex !== null) {
        mark = lumenPointAt(data.baseSeries, markIndex, WIDTH, HEIGHT, PAD);
      }
    }
  }

  return (
    <figure className="lumen-figure">
      {/* LUMEN+: a beam of light travels along the line (transform /
          opacity only, frozen under reduced-motion, no glow outside
          the dark theme — globals.css .lumen-flow-beam). Decorative:
          the data story stays in the SVG and the caption. */}
      <span className="lumen-flow-beam" aria-hidden="true" />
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
            d={linePath}
            stroke={`url(#${gradientId})`}
          />
        </g>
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
