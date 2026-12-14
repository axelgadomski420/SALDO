"use client";

import { ph } from "@/app/i18n-client";

import { useCallback, useEffect, useState } from "react";
import LanguageSwitcher from "../LanguageSwitcher";
import { useT } from "../i18n-client";

interface Organization {
  id: string;
  legalName: string;
  kind?: string;
  nip?: string | null;
  role: string;
  baseCurrency?: string;
  language?: string;
  locale?: string;
}

interface GusOrgPreview {
  fetchId: string;
  name: string | null;
  regon: string | null;
  legalForm: string | null;
  address: string | null;
  environment: string;
}

/**
 * Etap V settings: interface language (user preference), organization
 * base currency (changeable only before the first transaction — the API
 * returns an explicit 409 afterwards) and organization document/briefing
 * language.
 */
export default function OrganizationSettings() {
  const { t } = useT();
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [baseCurrency, setBaseCurrency] = useState("PLN");
  const [colorVariant, setColorVariant] = useState<string>("");
  const [colorVariants, setColorVariants] = useState<
    { id: string; namePl: string; nameEn: string; accentLight: string; accentDark: string }[]
  >([]);
  const [language, setLanguage] = useState("pl");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [gusPreview, setGusPreview] = useState<GusOrgPreview | null>(null);
  const [ngoSubtype, setNgoSubtype] = useState("foundation");

  async function loadSubtype(orgId: string) {
    const response = await fetch(`/api/foundation?organizationId=${encodeURIComponent(orgId)}`);
    const data = (await response.json().catch(() => ({}))) as { subtype?: string };
    if (response.ok && data.subtype) setNgoSubtype(data.subtype);
  }

  async function saveSubtype() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/foundation?organizationId=${encodeURIComponent(organizationId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "profile", subtype: ngoSubtype }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? t("common.error"));
      setNotice(ph("Zapisano podtyp organizacji (profil FOUNDATION)."));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  const selectedOrg = organizations.find((o) => o.id === organizationId);

  async function gusFetch() {
    if (!selectedOrg?.nip) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/crm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId, action: "gus-fetch", nip: selectedOrg.nip,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        fetch?: {
          fetchId: string; status: string; error: string | null;
          environment: string;
          profile: {
            name: string | null; regon: string | null;
            legalForm: string | null; address: string | null;
          } | null;
        };
      };
      if (!response.ok || !data.fetch) {
        throw new Error(data.error ?? t("common.error"));
      }
      if (data.fetch.status !== "found" || !data.fetch.profile) {
        setGusPreview(null);
        setError(
          data.fetch.error ?? ph("GUS BIR nie znalazł podmiotu dla tego NIP."),
        );
        return;
      }
      setGusPreview({
        fetchId: data.fetch.fetchId,
        name: data.fetch.profile.name,
        regon: data.fetch.profile.regon,
        legalForm: data.fetch.profile.legalForm,
        address: data.fetch.profile.address,
        environment: data.fetch.environment,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  async function gusApply() {
    if (!gusPreview) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/crm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId, action: "gus-apply",
          fetchId: gusPreview.fetchId, forOrganization: true,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) throw new Error(data.error ?? t("common.error"));
      setGusPreview(null);
      setNotice(ph("Dane rejestrowe organizacji zaktualizowane z GUS REGON."));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  const loadSettings = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const response = await fetch(`/api/organizations/${orgId}/settings`);
    const data = (await response.json().catch(() => ({}))) as {
      settings?: {
        baseCurrency: string;
        language: string;
        colorVariant: string | null;
        colorVariants: {
          id: string; namePl: string; nameEn: string;
          accentLight: string; accentDark: string;
        }[];
      };
      error?: string;
    };
    if (!response.ok || !data.settings) {
      throw new Error(data.error ?? t("common.error"));
    }
    setBaseCurrency(data.settings.baseCurrency);
    setLanguage(data.settings.language);
    setColorVariant(data.settings.colorVariant ?? "");
    setColorVariants(data.settings.colorVariants ?? []);
  }, [t]);

  useEffect(() => {
    fetch("/api/organizations")
      .then((r) => r.json())
      .then(async (data: { organizations?: Organization[] }) => {
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const first = orgs[0]?.id ?? "";
        setOrganizationId(first);
        await loadSettings(first);
        if (orgs[0]?.kind === "ngo") await loadSubtype(first);
      })
      .catch((e: Error) => setError(e.message));
  }, [loadSettings]);

  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/organizations/${organizationId}/settings`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          baseCurrency,
          language,
          colorVariant: colorVariant === "" ? null : colorVariant,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? t("common.error"));
      setNotice(t("settings.saved"));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-card" aria-labelledby="org-settings-heading">
      <h2 id="org-settings-heading">{t("settings.title")}</h2>
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <div className="form-ok" role="status">{notice}</div>}
      <label className="field">
        <span>{t("settings.language")}</span>
        <LanguageSwitcher />
      </label>
      {organizations.length > 0 && (
        <>
          <label className="field">
            <span>{t("billing.organization")}</span>
            <select
              value={organizationId}
              onChange={(e) => {
                setOrganizationId(e.target.value);
                void loadSettings(e.target.value).catch((err: Error) =>
                  setError(err.message),
                );
                const org = organizations.find((o) => o.id === e.target.value);
                if (org?.kind === "ngo") void loadSubtype(e.target.value);
              }}
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>{org.legalName}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t("settings.baseCurrency")}</span>
            <select value={baseCurrency} onChange={(e) => setBaseCurrency(e.target.value)}>
              <option value="PLN">PLN</option>
              <option value="EUR">EUR</option>
              <option value="USD">USD</option>
            </select>
          </label>
          <label className="field">
            <span>{ph("Kolor organizacji (wygląd aplikacji)")}</span>
            <select value={colorVariant} onChange={(e) => setColorVariant(e.target.value)}>
              <option value="">{ph("Domyślny kolor profilu")}</option>
              {colorVariants.map((variant) => (
                <option key={variant.id} value={variant.id}>
                  ● {variant.namePl}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t("settings.organizationLanguage")}</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              <option value="pl">{ph("Polski")}</option>
              <option value="en">English</option>
            </select>
          </label>
          <button className="button" type="button" disabled={busy} onClick={() => void save()}>
            {t("settings.save")}
          </button>
          {selectedOrg?.kind === "ngo" && (
            <div>
              <h3>{ph("Podtyp organizacji (profil FOUNDATION)")}</h3>
              <label className="field">
                <span>{ph("Podtyp")}</span>
                <select value={ngoSubtype} onChange={(e) => setNgoSubtype(e.target.value)}>
                  <option value="foundation">{ph("Fundacja")}</option>
                  <option value="family_foundation">{ph("Fundacja rodzinna")}</option>
                  <option value="association_registered">{ph("Stowarzyszenie rejestrowe")}</option>
                  <option value="association_ordinary">{ph("Stowarzyszenie zwykłe")}</option>
                </select>
              </label>
              <button className="button" type="button" disabled={busy} onClick={() => void saveSubtype()}>
                {ph("Zapisz podtyp")}
              </button>
            </div>
          )}
          <div>
            <h3>{ph("Dane rejestrowe z GUS REGON")}</h3>
            <p>
              {ph("Pobierz aktualną nazwę, REGON i adres siedziby organizacji z rejestru GUS po jej NIP. Zapis następuje dopiero po akceptacji podglądu.")}
              {selectedOrg?.nip
                ? ` NIP: ${selectedOrg.nip}`
                : ` ${ph("Organizacja nie ma zapisanego NIP — uzupełnij go w kreatorze profilu.")}`}
            </p>
            <button
              className="button" type="button" disabled={busy || !selectedOrg?.nip}
              onClick={() => void gusFetch()}
            >
              {ph("Pobierz dane z GUS po NIP")}
            </button>
            {gusPreview && (
              <div>
                <p>
                  {gusPreview.name ?? "—"}
                  {gusPreview.regon ? ` · REGON ${gusPreview.regon}` : ""}
                  {gusPreview.legalForm ? ` · ${gusPreview.legalForm}` : ""}
                  {gusPreview.address ? ` · ${gusPreview.address}` : ""}
                  {gusPreview.environment === "test" &&
                    ` · ${ph("środowisko testowe GUS (dane archiwalne)")}`}
                </p>
                <button
                  className="button" type="button" disabled={busy}
                  onClick={() => void gusApply()}
                >
                  {ph("Zastosuj dane z GUS w profilu organizacji")}
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
