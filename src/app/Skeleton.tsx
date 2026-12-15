"use client";

import { ph } from "./i18n-client";

/**
 * Loading skeleton (Premium Masterpiece): main screens show the
 * shape of the content being loaded instead of a blank panel or a
 * lone spinner. Purely presentational — the bars are aria-hidden and
 * the wrapper announces loading once via role="status". Motion
 * follows the design system and stops under prefers-reduced-motion
 * (globals.css).
 */
export default function Skeleton({
  rows = 4,
  label,
}: {
  rows?: number;
  label?: string;
}) {
  return (
    <div className="skeleton-stack" role="status">
      <span className="visually-hidden">{label ?? ph("Wczytywanie…")}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="skeleton-line"
          aria-hidden="true"
          style={{ width: `${94 - (index % 3) * 13}%` }}
        />
      ))}
    </div>
  );
}
