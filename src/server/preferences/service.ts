import type { Pool } from "pg";
import {
  isViewPreferenceKey,
  type ViewPreferenceKey,
} from "@/domain/simplicity";

/**
 * Preferencje widoku (PRZEGLĄD UPRASZCZAJĄCY, migracja 0060).
 *
 * Zapamiętane rozwinięcie sekcji „Pokaż więcej” per (organizacja,
 * użytkownik). Preferencja steruje wyłącznie ekspozycją widoku —
 * ukryta sekcja pozostaje dostępna jednym kliknięciem i żadna
 * funkcja nie jest przez nią wyłączana. Klucze pochodzą z zamkniętego
 * katalogu domenowego; nieznany klucz jest odrzucany, nie zapisywany.
 */

export class PreferencesError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function listViewPreferences(
  pool: Pool,
  organizationId: string,
  userId: string,
): Promise<Partial<Record<ViewPreferenceKey, boolean>>> {
  const { rows } = await pool.query(
    `select view_key, expanded from user_view_preferences
      where organization_id = $1 and user_id = $2`,
    [organizationId, userId],
  );
  const result: Partial<Record<ViewPreferenceKey, boolean>> = {};
  for (const row of rows as { view_key: string; expanded: boolean }[]) {
    if (isViewPreferenceKey(row.view_key)) {
      result[row.view_key] = row.expanded === true;
    }
  }
  return result;
}

export async function setViewPreference(
  pool: Pool,
  organizationId: string,
  userId: string,
  viewKey: unknown,
  expanded: unknown,
): Promise<{ viewKey: ViewPreferenceKey; expanded: boolean }> {
  if (!isViewPreferenceKey(viewKey)) {
    throw new PreferencesError(400, "Nieznany klucz widoku.");
  }
  if (typeof expanded !== "boolean") {
    throw new PreferencesError(400, "expanded musi być wartością logiczną.");
  }
  await pool.query(
    `insert into user_view_preferences (organization_id, user_id, view_key, expanded)
     values ($1, $2, $3, $4)
     on conflict (organization_id, user_id, view_key)
     do update set expanded = excluded.expanded, updated_at = now()`,
    [organizationId, userId, viewKey, expanded],
  );
  return { viewKey, expanded };
}
