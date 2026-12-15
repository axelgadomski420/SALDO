/**
 * LUMEN — the SALDO visual identity ("light passing through a ledger",
 * docs/LUMEN_STYLE.md). This module holds the pure geometry behind the
 * living liquidity line: the line is the REAL base-scenario cashflow
 * series from the forecast engine, drawn as an SVG signature. No data
 * means a resting line — the geometry here never invents a curve that
 * looks like data: the resting path is a fixed, gentle wave that is
 * always paired with an explicit "brak danych" label by the component.
 *
 * Warm deadline colour per theme. These constants are the testable
 * source (tests/lumen.test.ts pins WCAG AA contrast for each against
 * its theme backgrounds); globals.css carries the same values in the
 * --lumen-warm token and the test asserts they match.
 */
export const LUMEN_WARM = {
  dark: "#ffb454",
  light: "#9a5200",
  contrast: "#ffff66",
} as const;

/** Round to one decimal — stable path strings for tests and SSR. */
function n(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1);
}

export interface LumenScale {
  min: number;
  max: number;
  x: (index: number, count: number) => number;
  y: (value: number) => number;
}

/**
 * Scale for a balance series: the domain always includes zero (the
 * ledger baseline), exactly like the /future forecast chart, so a line
 * above/below the dashed zero rule reads the same everywhere.
 */
export function lumenScale(
  values: readonly number[],
  width: number,
  height: number,
  pad: number,
): LumenScale {
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const range = max - min || 1;
  return {
    min,
    max,
    x: (index, count) =>
      pad + (index / Math.max(count - 1, 1)) * (width - pad * 2),
    y: (value) => pad + ((max - value) / range) * (height - pad * 2),
  };
}

/**
 * Smooth path through the series (Catmull-Rom → cubic Bézier). With a
 * single point the line rests at that value; with no points there is
 * no path at all (the component renders the resting line instead).
 */
export function lumenSmoothPath(
  values: readonly number[],
  width: number,
  height: number,
  pad: number,
): string {
  if (values.length === 0) return "";
  const scale = lumenScale(values, width, height, pad);
  const points = values.map((value, i) => ({
    x: scale.x(i, values.length),
    y: scale.y(value),
  }));
  if (points.length === 1) {
    return `M ${n(pad)},${n(points[0].y)} L ${n(width - pad)},${n(points[0].y)}`;
  }
  let d = `M ${n(points[0].x)},${n(points[0].y)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(i - 1, 0)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(i + 2, points.length - 1)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${n(c1x)},${n(c1y)} ${n(c2x)},${n(c2y)} ${n(p2.x)},${n(p2.y)}`;
  }
  return d;
}

/** Area under the line, closed to the bottom edge (the glass fill). */
export function lumenAreaPath(
  values: readonly number[],
  width: number,
  height: number,
  pad: number,
): string {
  const line = lumenSmoothPath(values, width, height, pad);
  if (!line) return "";
  return `${line} L ${n(width - pad)},${n(height - pad)} L ${n(pad)},${n(height - pad)} Z`;
}

/**
 * The resting line: a fixed, calm wave used when there is no data (and
 * as the LUMEN signature on the login screen). Deterministic — the
 * same path on every render, so it can never be mistaken for a chart
 * of somebody's money.
 */
export function lumenRestingPath(width: number, height: number, pad: number): string {
  const mid = height / 2;
  const amp = height * 0.08;
  const x0 = pad;
  const x1 = width - pad;
  const step = (x1 - x0) / 4;
  return (
    `M ${n(x0)},${n(mid)}` +
    ` C ${n(x0 + step * 0.5)},${n(mid - amp)} ${n(x0 + step * 0.5)},${n(mid - amp)} ${n(x0 + step)},${n(mid)}` +
    ` C ${n(x0 + step * 1.5)},${n(mid + amp)} ${n(x0 + step * 2.5)},${n(mid + amp)} ${n(x0 + step * 3)},${n(mid)}` +
    ` C ${n(x0 + step * 3.5)},${n(mid - amp)} ${n(x0 + step * 3.5)},${n(mid - amp)} ${n(x1)},${n(mid)}`
  );
}

/** Whole days between two ISO dates (UTC, date-only arithmetic). */
export function lumenDayDiff(fromDate: string, toDate: string): number {
  const from = Date.parse(`${fromDate.slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${toDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return Number.NaN;
  return Math.round((to - from) / 86_400_000);
}

/**
 * Index of a date inside the forecast horizon, or null when the date
 * falls outside it — a deadline beyond the horizon gets a caption,
 * never a marker floating off the line.
 */
export function lumenDeadlineIndex(
  asOf: string,
  date: string,
  days: number,
): number | null {
  const diff = lumenDayDiff(asOf, date);
  if (Number.isNaN(diff) || diff < 0 || diff > days) return null;
  return diff;
}

export interface LumenEventLike {
  readonly date: string;
}

/**
 * The next real forecast event inside the horizon. Events are the
 * dated cash-flow facts already carried by the forecast (documents,
 * obligations and deadlines that changed the series); the line uses
 * the earliest upcoming one as its event point. An event outside the
 * horizon — or no event at all — returns null, never a decorative
 * marker detached from the data.
 */
export function lumenNextEvent<T extends LumenEventLike>(
  events: readonly T[],
  asOf: string,
  days: number,
): { event: T; index: number } | null {
  let best: { event: T; index: number } | null = null;
  for (const event of events) {
    const index = lumenDeadlineIndex(asOf, event.date, days);
    if (index === null) continue;
    if (best === null || index < best.index) best = { event, index };
  }
  return best;
}

/**
 * Index of the travelling light point. The point is not interpolated
 * or invented: it lands exactly on successive real series points, so
 * its height is always the balance of that day.
 */
export function lumenFlowIndex(tick: number, count: number): number | null {
  if (!Number.isFinite(tick) || count <= 0) return null;
  const whole = Math.trunc(tick);
  return ((whole % count) + count) % count;
}

/** Point on the scaled series at a (possibly fractional) index. */
export function lumenPointAt(
  values: readonly number[],
  index: number,
  width: number,
  height: number,
  pad: number,
): { x: number; y: number } {
  const scale = lumenScale(values, width, height, pad);
  const clamped = Math.min(Math.max(index, 0), values.length - 1);
  const low = Math.floor(clamped);
  const high = Math.min(low + 1, values.length - 1);
  const frac = clamped - low;
  const value = values[low] + (values[high] - values[low]) * frac;
  return { x: scale.x(clamped, values.length), y: scale.y(value) };
}
