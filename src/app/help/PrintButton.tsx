"use client";

import { ph } from "@/app/i18n-client";

/** Print the help chapter (browser print dialog → paper or PDF). */
export default function PrintButton() {
  return (
    <button
      className="button-secondary"
      type="button"
      onClick={() => window.print()}
    >
      {ph("Drukuj instrukcję")}
    </button>
  );
}
