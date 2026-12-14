"use client";

import { ph } from "./i18n-client";

/**
 * Visible AI disclosure badge. Shown next to every AI result: the text
 * is readable at normal size on purpose — liability notices that are
 * hidden or unreadable are ineffective. Wording lives in
 * src/domain/aiDisclosure.ts and the terms (draft for a lawyer).
 */
export default function AiBadge() {
  return (
    <p className="ai-disclosure" role="note">
      <strong>{ph("AI · niezweryfikowane")}</strong>{" "}
      {ph("Wynik AI — niezweryfikowany. SALDO nie decyduje za Ciebie: sprawdź go przed decyzją finansową.")}
    </p>
  );
}
