import { cache, type CSSProperties } from "react";
import { identityForProfile } from "@/domain/identity";
import { languageOf } from "@/domain/i18n";
import { translatePhrase } from "@/domain/phrase";
import type { ProfileId } from "@/domain/pricing";
import ContextNotice from "./ContextNotice";
import {
  autonomyLevelTheme,
  orgColorVariant,
  profileTheme,
  themeForKind,
} from "@/domain/profileThemes";
import { getActiveProfileRow } from "@/server/activeProfile";
import { currentUser } from "@/server/currentUser";
import { getPool } from "@/server/db";
import { requestLocale } from "@/server/i18n";

export interface ActiveProfileContext {
  readonly profile: ProfileId;
  readonly organizationName: string;
  /** organizations.color_variant inside the profile family, or null. */
  readonly colorVariant: string | null;
  /** autonomy_settings.autonomy_level, or null when no settings row exists. */
  readonly autonomyLevel: number | null;
}

/**
 * The signed-in user's active organization (user_active_organization)
 * resolved to its product profile. Returns null when there is no
 * database, no session, or no active organization — callers render
 * nothing rather than guessing. Cached per request so layout.tsx
 * (data-profile) and the bar share one lookup.
 */
export const activeProfileContext = cache(
  async (): Promise<ActiveProfileContext | null> => {
    const pool = getPool();
    if (!pool) return null;
    try {
      const user = await currentUser(pool);
      if (!user) return null;
      const row = await getActiveProfileRow(pool, user.id);
      if (!row) return null;
      const level =
        row.autonomyLevel === null || row.autonomyLevel === undefined
          ? null
          : Number(row.autonomyLevel);
      return {
        profile: themeForKind(row.kind).profile,
        organizationName: row.legalName,
        colorVariant: row.colorVariant,
        autonomyLevel:
          level !== null && Number.isInteger(level) && level >= 0 && level <= 5
            ? level
            : null,
      };
    } catch {
      return null;
    }
  },
);

/**
 * Slim bar under the skip link identifying the active profile by
 * icon + text label (never colour alone), the organization name and,
 * when autonomy_settings exist, the autonomy level chip. Links to the
 * Command Center, where the profile switcher lives.
 *
 * LUMEN X: this bar is the always-visible entity context indicator
 * (docs/LUMEN_STYLE.md). It carries data-identity from the central
 * registry (src/domain/identity.ts) and is followed by a one-time
 * ContextNotice after a real context switch.
 */
export default async function ProfileBar() {
  const active = await activeProfileContext();
  if (!active) return null;
  const locale = await requestLocale(getPool() ?? undefined).catch(
    () => "pl-PL" as const,
  );
  const language = languageOf(locale);
  const theme = profileTheme(active.profile);
  const variant = orgColorVariant(active.colorVariant);
  const activeVariant =
    variant && variant.profile === active.profile ? variant : null;
  const levelTheme =
    active.autonomyLevel !== null
      ? autonomyLevelTheme(active.autonomyLevel)
      : null;
  const identity = identityForProfile(active.profile);
  const typeLabel = language === "en" ? theme.labelEn : theme.labelPl;
  return (
    <>
    <div
      className="profile-bar"
      data-profile={active.profile}
      data-identity={identity.id}
    >
      <span className="profile-chip">
        <span aria-hidden="true">{theme.icon}</span>{" "}
        {active.profile} · {language === "en" ? theme.labelEn : theme.labelPl}
      </span>
      <span className="profile-bar-org">{active.organizationName}</span>
      {activeVariant ? (
        <span className="profile-bar-variant">
          {translatePhrase(language, "Kolor organizacji")}:{" "}
          {language === "en" ? activeVariant.nameEn : activeVariant.namePl}
        </span>
      ) : null}
      {levelTheme ? (
        <span
          className="autonomy-chip"
          style={
            {
              "--lvl": levelTheme.colorLight,
              "--lvl-dark": levelTheme.colorDark,
            } as CSSProperties
          }
        >
          {translatePhrase(language, "Poziom autonomii")} {levelTheme.level}:{" "}
          {language === "en" ? levelTheme.nameEn : levelTheme.namePl}
        </span>
      ) : null}
      <a className="profile-bar-switch" href="/command">
        {translatePhrase(language, "Zmień profil")}
      </a>
    </div>
    <ContextNotice
      contextKey={`${active.profile}:${active.organizationName}`}
      message={`${theme.icon} ${translatePhrase(language, "Aktywny kontekst")}: ${active.organizationName} · ${typeLabel}`}
    />
    </>
  );
}
