"use client";

import HelpLink from "@/app/HelpLink";
import { ph } from "@/app/i18n-client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
} from "react";
import { formatMoney } from "@/domain/money";
import EmptyState from "../EmptyState";
import LanguageSwitcher from "../LanguageSwitcher";
import { useT } from "../i18n-client";

/**
 * Onboarding wizard (P0-13): profile → security → integrations → data →
 * activation. Progress is saved server-side and resumable; skipping is
 * explicit with its consequence stated. The activation checklist is
 * detected from real system state — nothing here can tick it by hand,
 * and no demo data is ever created.
 */

interface Organization {
  id: string;
  kind: string;
  legalName: string;
  nip: string | null;
  taxRegime: string;
  role: string;
}

interface ChecklistItem {
  id: string;
  title: string;
  status: "done" | "skipped" | "todo";
  href: string;
}

interface OnboardingState {
  organization: Organization & {
    addressLine1: string | null;
    addressLine2: string | null;
  };
  wizard: {
    currentStep: string;
    skipped: string[];
    steps: {
      id: string;
      title: string;
      description: string;
      skipConsequence: string;
      skippable: boolean;
    }[];
    activationCompletedAt: string | null;
  };
  checklist: {
    items: ChecklistItem[];
    doneCount: number;
    totalCount: number;
    percentComplete: number;
    complete: boolean;
    hidden: boolean;
    nextRecommended: ChecklistItem | null;
  };
  security: { email: string; emailVerified: boolean; mfaEnabled: boolean };
  profile: {
    taxSettings: {
      incomeTaxForm: string;
      ryczaltRateBps: number | null;
      vatPayer: boolean;
      vatPeriod: string;
      incomeTaxPeriod: string;
      citSmallTaxpayer: boolean;
      zusVariant: string;
      zusSicknessInsurance: boolean;
      zusEmployer: boolean;
      businessStartDate: string | null;
      configured: boolean;
    } | null;
    legalProfile: { fiscalYearEndMonth: number; oppStatus: boolean };
  };
  integrations: {
    ksef: {
      connected: boolean;
      status?: string;
      environment?: string;
      credentialKeyConfigured: boolean;
      instructions: string;
    };
    banking: {
      providerConfigured: boolean;
      activeConnections: number;
      statementImported: boolean;
      instructions: string;
    };
    smtp: { configured: boolean; note: string };
  };
  openingBalance: { minor: number; date: string | null; note: string } | null;
  briefingSettings: {
    enabled: boolean;
    localTime: string;
    timezone: string;
    channels: string[];
    smtpConfigured: boolean;
  };
  billing: {
    configured: boolean;
    plan: { name: string; netMinor: number; grossMinor: number };
    access: { state: string; writable: boolean; trialEnd: string | null; reason: string };
  } | null;
  welcomeEmail: { status: string | null; smtpConfigured: boolean };
  metrics: {
    minutesToFirstDocument: number | null;
    minutesToFirstPosting: number | null;
    minutesToFirstBriefing: number | null;
  };
  imports: {
    id: string;
    kind: string;
    rowsImported: number;
    rowsError: number;
    rowsSkippedDuplicate: number;
    createdAt: string;
  }[];
}

interface ImportPreview {
  headers: string[];
  mapping: Record<string, number>;
  missingColumns: string[];
  rowsTotal: number;
  rowsValid: number;
  rowsError: number;
  duplicatesInFile: { line: number; number: string }[];
  duplicatesExisting: { line: number; number: string }[];
  errors: { line: number; errors: string[] }[];
  sample: {
    line: number;
    number: string;
    issueDate: string;
    counterpartyName: string;
    netMinor: number;
    vatMinor: number;
    grossMinor: number;
  }[];
}

const KIND_LABELS: Record<string, string> = {
  get personal() { return ph("Osoba prywatna — SALDO PRIVATE 99 zł brutto/mies."); },
  get jdg() { return ph("JDG — SALDO JDG 149 zł brutto/mies."); },
  get company() { return ph("Spółka z o.o. — SALDO COMPANY 499 zł brutto/mies."); },
  get ngo() { return ph("Fundacja — SALDO FOUNDATION 499 zł brutto/mies."); },
};
const REGIME_LABELS: Record<string, string> = {
  get none() { return ph("Brak działalności — osoba prywatna"); },
  kpir: "KPiR",
  get ryczalt() { return ph("Ryczałt"); },
  get "full-accounting"() { return ph("Pełna księgowość"); },
};
const IMPORT_FIELD_LABELS: Record<string, string> = {
  get number() { return ph("Numer faktury"); },
  get issueDate() { return ph("Data wystawienia"); },
  get saleDate() { return ph("Data sprzedaży"); },
  get dueDate() { return ph("Termin płatności"); },
  get counterpartyName() { return ph("Kontrahent"); },
  get counterpartyNip() { return ph("NIP kontrahenta"); },
  get net() { return ph("Netto"); },
  vat: "VAT",
  get gross() { return ph("Brutto"); },
  get vatRate() { return ph("Stawka VAT"); },
  get currency() { return ph("Waluta"); },
  get description() { return ph("Opis"); },
};

function zl(minor: number): string {
  return formatMoney({ minor, currency: "PLN" });
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    errors?: Record<string, string>;
    preview?: ImportPreview;
  };
  if (!response.ok) {
    const details = data.errors ? Object.values(data.errors).join(" ") : "";
    const error = new Error(
      details || data.error || ph("Żądanie nie powiodło się."),
    ) as Error & { preview?: ImportPreview };
    error.preview = data.preview;
    throw error;
  }
  return data;
}

export default function OnboardingPage() {
  const { t } = useT();
  const stepTitle = (id: string, fallback: string) =>
    id === "profile" ? t("onboarding.profile")
    : id === "security" ? t("onboarding.security")
    : id === "integrations" ? t("onboarding.integrations")
    : id === "data" ? t("onboarding.startingData")
    : id === "activation" ? t("onboarding.activation")
    : fallback;
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [state, setState] = useState<OnboardingState | null>(null);
  const [step, setStep] = useState("profile");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Create-organization form (first run, no organization yet).
  const [newKind, setNewKind] = useState("jdg");
  const [newNgoSubtype, setNewNgoSubtype] = useState("foundation");
  const [newName, setNewName] = useState("");
  const [newNip, setNewNip] = useState("");
  const [newRegime, setNewRegime] = useState("kpir");
  const [newBaseCurrency, setNewBaseCurrency] = useState("PLN");
  const [newLanguage, setNewLanguage] = useState("pl");

  // Profile form.
  const [legalName, setLegalName] = useState("");
  const [nip, setNip] = useState("");
  const [gusPreview, setGusPreview] = useState<{
    name: string | null; regon: string | null; legalForm: string | null;
    address: string | null; postalCode: string | null; city: string | null;
    pkd: string | null; environment: string;
  } | null>(null);
  const [taxRegime, setTaxRegime] = useState("kpir");
  const [addressLine1, setAddressLine1] = useState("");
  const [addressLine2, setAddressLine2] = useState("");
  const [incomeTaxForm, setIncomeTaxForm] = useState("pit-scale");
  const [ryczaltRateBps, setRyczaltRateBps] = useState("");
  const [vatPayer, setVatPayer] = useState(true);
  const [vatPeriod, setVatPeriod] = useState("monthly");
  const [incomeTaxPeriod, setIncomeTaxPeriod] = useState("monthly");
  const [zusVariant, setZusVariant] = useState("full");
  const [businessStartDate, setBusinessStartDate] = useState("");
  const [fiscalYearEndMonth, setFiscalYearEndMonth] = useState(12);
  const [oppStatus, setOppStatus] = useState(false);

  // Data step.
  const [statementFile, setStatementFile] = useState<File | null>(null);
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [importKind, setImportKind] = useState("purchase");
  const [importMode, setImportMode] = useState("all-or-nothing");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [openingAmount, setOpeningAmount] = useState("");
  const [openingDate, setOpeningDate] = useState("");

  // Activation step.
  const [briefingEnabled, setBriefingEnabled] = useState(true);
  const [briefingTime, setBriefingTime] = useState("07:00");
  const [briefingEmail, setBriefingEmail] = useState(false);

  const applyState = useCallback((next: OnboardingState) => {
    setState(next);
    setLegalName(next.organization.legalName);
    setNip(next.organization.nip ?? "");
    setTaxRegime(next.organization.taxRegime);
    setAddressLine1(next.organization.addressLine1 ?? "");
    setAddressLine2(next.organization.addressLine2 ?? "");
    const tax = next.profile.taxSettings;
    if (tax) {
      setIncomeTaxForm(tax.incomeTaxForm);
      setRyczaltRateBps(tax.ryczaltRateBps ? String(tax.ryczaltRateBps) : "");
      setVatPayer(tax.vatPayer);
      setVatPeriod(tax.vatPeriod);
      setIncomeTaxPeriod(tax.incomeTaxPeriod);
      setZusVariant(tax.zusVariant);
      setBusinessStartDate(tax.businessStartDate ?? "");
    }
    setFiscalYearEndMonth(next.profile.legalProfile.fiscalYearEndMonth);
    setOppStatus(next.profile.legalProfile.oppStatus);
    setBriefingEnabled(next.briefingSettings.enabled);
    setBriefingTime(next.briefingSettings.localTime);
    setBriefingEmail(next.briefingSettings.channels.includes("email"));
  }, []);

  const loadState = useCallback(
    async (orgId: string) => {
      const data = await fetchJson<{ onboarding: OnboardingState }>(
        `/api/onboarding/state?organizationId=${encodeURIComponent(orgId)}`,
      );
      applyState(data.onboarding);
      const requested = new URLSearchParams(window.location.search).get("step");
      setStep(
        requested && data.onboarding.wizard.steps.some((s) => s.id === requested)
          ? requested
          : data.onboarding.wizard.currentStep,
      );
    },
    [applyState],
  );

  const loadOrganizations = useCallback(async () => {
    try {
      const data = await fetchJson<{ organizations: Organization[] }>(
        "/api/organizations",
      );
      setOrganizations(data.organizations);
      const first = data.organizations[0];
      if (first) {
        setOrganizationId(first.id);
        await loadState(first.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : ph("Nie udało się wczytać organizacji."));
    }
  }, [loadState]);

  useEffect(() => {
    void loadOrganizations();
  }, [loadOrganizations]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (err) {
      const previewError = err as Error & { preview?: ImportPreview };
      if (previewError.preview) setPreview(previewError.preview);
      setError(err instanceof Error ? err.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  async function stepAction(body: Record<string, unknown>): Promise<string> {
    const data = await fetchJson<{ onboarding: OnboardingState; result: Record<string, unknown> }>(
      "/api/onboarding/step",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...body }),
      },
    );
    applyState(data.onboarding);
    return "";
  }

  async function createOrganization(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      const data = await fetchJson<{
        organization: Organization;
        welcomeEmail: { status: string };
      }>("/api/organizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: newKind,
          legalName: newName,
          nip: newNip || undefined,
          taxRegime: newRegime,
          baseCurrency: newBaseCurrency,
          language: newLanguage,
        }),
      });
      if (newKind === "ngo") {
        // Podtyp w ramach jednego profilu FOUNDATION — bez nowego profilu.
        await fetchJson(
          `/api/foundation?organizationId=${encodeURIComponent(data.organization.id)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "profile",
              subtype: newNgoSubtype,
            }),
          },
        ).catch(() => undefined);
      }
      setOrganizations((prev) => [...prev, data.organization]);
      setOrganizationId(data.organization.id);
      await loadState(data.organization.id);
      return data.welcomeEmail.status === "sent" ||
        data.welcomeEmail.status === "captured-test"
        ? ph("Organizacja utworzona, e-mail powitalny wysłany. Uzupełnij profil firmy.")
        : ph("Organizacja utworzona. E-mail powitalny nie został wysłany (brak konfiguracji SMTP) — status jest jawny, nic nie udajemy. Uzupełnij profil firmy.");
    });
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      await stepAction({
        action: "save-profile",
        legalName,
        nip: nip || undefined,
        taxRegime,
        addressLine1,
        addressLine2,
        fiscalYearEndMonth,
        oppStatus,
        taxSettings: {
          incomeTaxForm,
          ryczaltRateBps: ryczaltRateBps ? Number(ryczaltRateBps) : null,
          vatPayer,
          vatPeriod,
          incomeTaxPeriod,
          zusVariant,
          zusSicknessInsurance: true,
          zusEmployer: false,
          citSmallTaxpayer: false,
          businessStartDate: businessStartDate || null,
        },
      });
      setStep("security");
      return ph("Profil firmy i ustawienia podatkowe zapisane.");
    });
  }

  async function uploadStatement(event: FormEvent) {
    event.preventDefault();
    if (!statementFile) return;
    await run(async () => {
      const form = new FormData();
      form.set("organizationId", organizationId);
      form.set("file", statementFile);
      const data = await fetchJson<{
        report: { transactionsNew: number; transactionsDuplicate: number; documentEvidenceId: string };
      }>("/api/banking/import", { method: "POST", body: form });
      await loadState(organizationId);
      return ph("Wyciąg zaimportowany ({0}): {1} nowych transakcji, {2} duplikatów pominiętych.", data.report.documentEvidenceId, data.report.transactionsNew, data.report.transactionsDuplicate);
    });
  }

  async function uploadDocument(event: FormEvent) {
    event.preventDefault();
    if (!documentFile) return;
    await run(async () => {
      const form = new FormData();
      form.set("organizationId", organizationId);
      form.set("file", documentFile);
      const data = await fetchJson<{
        document: { evidenceId: string };
        duplicate: boolean;
      }>("/api/documents", { method: "POST", body: form });
      await loadState(organizationId);
      return data.duplicate
        ? ph("Ten dokument już istnieje ({0}) — duplikat nie został utworzony.", data.document.evidenceId)
        : ph("Dokument przyjęty z Evidence ID {0}.", data.document.evidenceId);
    });
  }

  async function importAction(previewOnly: boolean) {
    if (!importFile) return;
    await run(async () => {
      const form = new FormData();
      form.set("organizationId", organizationId);
      form.set("file", importFile);
      form.set("kind", importKind);
      form.set("mode", importMode);
      if (previewOnly) form.set("preview", "1");
      const chosenMapping = Object.fromEntries(
        Object.entries(mapping).filter(([, v]) => v),
      );
      if (Object.keys(chosenMapping).length > 0) {
        form.set("mapping", JSON.stringify(chosenMapping));
      }
      if (previewOnly) {
        const data = await fetchJson<{ preview: ImportPreview }>(
          "/api/import/invoices",
          { method: "POST", body: form },
        );
        setPreview(data.preview);
        return ph("Podgląd: {0} wierszy do importu, {1} z błędami, {2} duplikatów. Nic jeszcze nie zapisano.", data.preview.rowsValid, data.preview.rowsError, data.preview.duplicatesExisting.length + data.preview.duplicatesInFile.length);
      }
      const data = await fetchJson<{
        report: {
          rowsImported: number;
          rowsSkippedDuplicate: number;
          rowsError: number;
          evidenceId: string;
        };
      }>("/api/import/invoices", { method: "POST", body: form });
      setPreview(null);
      await loadState(organizationId);
      return ph("Zaimportowano {0} faktur (plik: {1}), pominięto duplikatów: {2}, wierszy z błędami: {3}.", data.report.rowsImported, data.report.evidenceId, data.report.rowsSkippedDuplicate, data.report.rowsError);
    });
  }

  const stepInfo = state?.wizard.steps.find((s) => s.id === step);

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>
          SALDO
        </Link>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/command">{ph("Centrum dowodzenia")}</Link>
          <Link href="/">{t("nav.dashboard")}</Link>
          <Link href="/documents">{t("nav.documents")}</Link>
          <Link href="/billing">{t("nav.billing")}</Link>
          <LanguageSwitcher />
        </nav>
      </header>

      <section className="hero">
        <p className="eyebrow">{t("onboarding.title")}</p>
        <h1>{t("onboarding.title")}</h1>
      <HelpLink taskId="onboarding" />
        <p className="lede">{t("onboarding.lede")}</p>
      </section>

      {error && (
        <div className="form-error" role="alert" style={{ marginTop: 24 }}>
          {error}{" "}
          <Link href="/login" style={{ color: "var(--accent)" }}>
            {ph("Przejdź do logowania")}</Link>
        </div>
      )}
      {notice && (
        <div className="form-ok" role="status" style={{ marginTop: 24 }}>
          {notice}
        </div>
      )}

      {organizations.length === 0 && !error && (
        <form className="card" onSubmit={createOrganization}>
          <h2 style={{ margin: 0 }}>{ph("Zacznij od organizacji")}</h2>
          <label className="field">
            <span>{ph("Rodzaj organizacji")}</span>
            <select
              value={newKind}
              onChange={(e) => {
                setNewKind(e.target.value);
                setNewRegime(e.target.value === "personal" ? "none" : e.target.value === "jdg" ? "kpir" : "full-accounting");
              }}
            >
              <option value="personal">{KIND_LABELS.personal}</option>
              <option value="jdg">{KIND_LABELS.jdg}</option>
              <option value="company">{KIND_LABELS.company}</option>
              <option value="ngo">{KIND_LABELS.ngo}</option>
            </select>
          </label>
          {newKind === "ngo" && (
            <label className="field">
              <span>{ph("Podtyp organizacji (profil FOUNDATION)")}</span>
              <select value={newNgoSubtype} onChange={(e) => setNewNgoSubtype(e.target.value)}>
                <option value="foundation">{ph("Fundacja")}</option>
                <option value="family_foundation">{ph("Fundacja rodzinna")}</option>
                <option value="association_registered">{ph("Stowarzyszenie rejestrowe")}</option>
                <option value="association_ordinary">{ph("Stowarzyszenie zwykłe")}</option>
              </select>
            </label>
          )}
          <label className="field">
            <span>{ph("Nazwa")}</span>
            <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={ph("np. Jan Kowalski Usługi IT")} />
          </label>
          <label className="field">
            <span>NIP{newKind === "jdg" || newKind === "personal" ? ph("(opcjonalny na tym etapie)") : " (wymagany)"}</span>
            <input inputMode="numeric" value={newNip} onChange={(e) => setNewNip(e.target.value)} placeholder={ph("np. 526-104-08-28")} />
          </label>
          <label className="field">
            <span>{ph("Reżim podatkowy")}</span>
            <select value={newRegime} onChange={(e) => setNewRegime(e.target.value)} disabled={newKind !== "jdg"}>
              {newKind === "jdg" ? (
                <>
                  <option value="kpir">{REGIME_LABELS.kpir}</option>
                  <option value="ryczalt">{REGIME_LABELS.ryczalt}</option>
                  <option value="full-accounting">{REGIME_LABELS["full-accounting"]}</option>
                </>
              ) : newKind === "personal" ? (
                <option value="none">{REGIME_LABELS.none}</option>
              ) : (
                <option value="full-accounting">{REGIME_LABELS["full-accounting"]}</option>
              )}
            </select>
          </label>
          <label className="field">
            <span>{t("settings.baseCurrency")}</span>
            <select value={newBaseCurrency} onChange={(e) => setNewBaseCurrency(e.target.value)}>
              <option value="PLN">PLN</option>
              <option value="EUR">EUR</option>
              <option value="USD">USD</option>
            </select>
          </label>
          <label className="field">
            <span>{t("settings.organizationLanguage")}</span>
            <select value={newLanguage} onChange={(e) => setNewLanguage(e.target.value)}>
              <option value="pl">{ph("Polski")}</option>
              <option value="en">English</option>
            </select>
          </label>
          <button className="button" type="submit" disabled={busy}>
            {busy ? "Tworzenie…" : ph("Utwórz organizację i rozpocznij onboarding")}
          </button>
        </form>
      )}

      {state && (
        <>
          <div className="settings-row" style={{ marginTop: 28 }}>
            <label className="field">
              <span>{ph("Organizacja")}</span>
              <select
                value={organizationId}
                onChange={(e) => {
                  setOrganizationId(e.target.value);
                  void run(async () => {
                    await loadState(e.target.value);
                    return "";
                  });
                }}
              >
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.legalName} ({KIND_LABELS[org.kind] ?? org.kind})
                  </option>
                ))}
              </select>
            </label>
          </div>

          <section className="panel" aria-label={ph("Checklista aktywacji")}>
            <h2>
              AKTYWACJA: {state.checklist.doneCount}/{state.checklist.totalCount} (
              {state.checklist.percentComplete}%)
            </h2>
            <div className="progress-track" role="progressbar" aria-valuenow={state.checklist.percentComplete} aria-valuemin={0} aria-valuemax={100}>
              <div className="progress-fill" style={{ width: `${state.checklist.percentComplete}%` }} />
            </div>
            <p className="status-empty" style={{ marginTop: 12 }}>
              {state.checklist.complete
                ? ph("Aktywacja kompletna — wszystkie pozycje wykryte w prawdziwych danych.")
                : state.checklist.nextRecommended
                  ? ph("Następny zalecany krok: {0}.", state.checklist.nextRecommended.title)
                  : ph("Pozostałe pozycje zostały pominięte — możesz je przywrócić na pulpicie.")}{" "}
              {ph("Czas do pierwszego dokumentu:")}{" "}
              {state.metrics.minutesToFirstDocument ?? "—"} {" "}{ph("min, do pierwszej dekretacji:")}{" "}{state.metrics.minutesToFirstPosting ?? "—"} {" "}{ph("min, do pierwszego briefingu:")}{" "}{state.metrics.minutesToFirstBriefing ?? "—"} min.
            </p>
          </section>

          <ol className="wizard-steps" aria-label={ph("Kroki kreatora")}>
            {state.wizard.steps.map((s, index) => (
              <li key={s.id}>
                <button
                  type="button"
                  aria-current={step === s.id ? "step" : undefined}
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await stepAction({ action: "goto", step: s.id });
                      setStep(s.id);
                      return "";
                    })
                  }
                >
                  {index + 1}. {stepTitle(s.id, s.title)}
                  {state.wizard.skipped.includes(s.id) ? ph("(pominięty)") : ""}
                </button>
              </li>
            ))}
          </ol>

          {stepInfo && (
            <section className="card" aria-label={stepTitle(stepInfo.id, stepInfo.title)}>
              <h2 style={{ margin: 0 }}>{stepTitle(stepInfo.id, stepInfo.title)}</h2>
              <p className="status-empty">{stepInfo.description}</p>

              {step === "profile" && (
                <form onSubmit={saveProfile} style={{ display: "grid", gap: 16 }}>
                  <label className="field">
                    <span>{ph("Nazwa firmy / organizacji")}</span>
                    <input required value={legalName} onChange={(e) => setLegalName(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>{ph("NIP (suma kontrolna weryfikowana)")}</span>
                    <input inputMode="numeric" value={nip} onChange={(e) => setNip(e.target.value)} placeholder={ph("np. 5261040828")} />
                  </label>
                  <div>
                    <button type="button" onClick={() => void run(async () => {
                      const data = await fetchJson<{
                        fetch: {
                          status: string; error: string | null;
                          environment: string;
                          profile: {
                            name: string | null; regon: string | null;
                            legalForm: string | null; address: string | null;
                            postalCode: string | null; city: string | null;
                            pkdPrimary: { code: string; name: string } | null;
                          } | null;
                        };
                      }>("/api/crm", {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({
                          organizationId, action: "gus-fetch", nip,
                        }),
                      });
                      if (data.fetch.status !== "found" || !data.fetch.profile) {
                        setGusPreview(null);
                        return data.fetch.error
                          ?? ph("GUS BIR nie znalazł podmiotu dla tego NIP.");
                      }
                      const p = data.fetch.profile;
                      setGusPreview({
                        name: p.name, regon: p.regon, legalForm: p.legalForm,
                        address: p.address, postalCode: p.postalCode,
                        city: p.city,
                        pkd: p.pkdPrimary
                          ? `${p.pkdPrimary.code} ${p.pkdPrimary.name}` : null,
                        environment: data.fetch.environment,
                      });
                      return ph("Pobrano dane z GUS REGON — sprawdź podgląd i wypełnij formularz.");
                    })}>
                      {ph("Pobierz dane z GUS po NIP")}
                    </button>
                    {gusPreview && (
                      <div>
                        <p>
                          {ph("Dane z rejestru GUS REGON")}
                          {gusPreview.environment === "test" &&
                            ` · ${ph("środowisko testowe GUS (dane archiwalne)")}`}
                          {`: ${gusPreview.name ?? "—"}`}
                          {gusPreview.regon ? ` · REGON ${gusPreview.regon}` : ""}
                          {gusPreview.legalForm ? ` · ${gusPreview.legalForm}` : ""}
                          {gusPreview.pkd ? ` · PKD ${gusPreview.pkd}` : ""}
                        </p>
                        <button type="button" onClick={() => {
                          if (gusPreview.name) setLegalName(gusPreview.name);
                          if (gusPreview.address) setAddressLine1(gusPreview.address);
                          const line2 = [gusPreview.postalCode, gusPreview.city]
                            .filter(Boolean).join(" ");
                          if (line2) setAddressLine2(line2);
                          setGusPreview(null);
                        }}>
                          {ph("Wypełnij formularz danymi z GUS")}
                        </button>
                      </div>
                    )}
                  </div>
                  <label className="field">
                    <span>{ph("Adres — linia 1")}</span>
                    <input value={addressLine1} onChange={(e) => setAddressLine1(e.target.value)} placeholder={ph("ul. Przykładowa 1")} />
                  </label>
                  <label className="field">
                    <span>{ph("Adres — linia 2")}</span>
                    <input value={addressLine2} onChange={(e) => setAddressLine2(e.target.value)} placeholder={ph("00-001 Warszawa")} />
                  </label>
                  <label className="field">
                    <span>{ph("Reżim podatkowy")}</span>
                    <select value={taxRegime} onChange={(e) => setTaxRegime(e.target.value)} disabled={state.organization.kind !== "jdg"}>
                      {state.organization.kind === "jdg" ? (
                        <>
                          <option value="kpir">{REGIME_LABELS.kpir}</option>
                          <option value="ryczalt">{REGIME_LABELS.ryczalt}</option>
                          <option value="full-accounting">{REGIME_LABELS["full-accounting"]}</option>
                        </>
                      ) : state.organization.kind === "personal" ? (
                        <option value="none">{REGIME_LABELS.none}</option>
                      ) : (
                        <option value="full-accounting">{REGIME_LABELS["full-accounting"]}</option>
                      )}
                    </select>
                  </label>
                  <label className="field">
                    <span>{ph("Forma opodatkowania dochodu")}</span>
                    <select value={incomeTaxForm} onChange={(e) => setIncomeTaxForm(e.target.value)}>
                      {state.organization.kind === "jdg" ? (
                        <>
                          <option value="pit-scale">{ph("PIT — skala podatkowa")}</option>
                          <option value="pit-flat">{ph("PIT — podatek liniowy 19%")}</option>
                          <option value="ryczalt">{ph("Ryczałt")}</option>
                        </>
                      ) : (
                        <option value="cit">CIT</option>
                      )}
                    </select>
                  </label>
                  {incomeTaxForm === "ryczalt" && (
                    <label className="field">
                      <span>{ph("Stawka ryczałtu")}</span>
                      <select required value={ryczaltRateBps} onChange={(e) => setRyczaltRateBps(e.target.value)}>
                        <option value="">{ph("Wybierz stawkę")}</option>
                        {[1700, 1500, 1400, 1250, 1200, 1000, 850, 550, 300, 200].map((bps) => (
                          <option key={bps} value={bps}>{bps / 100}%</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="checkbox-field">
                    <input type="checkbox" checked={vatPayer} onChange={(e) => setVatPayer(e.target.checked)} />
                    <span>{ph("Czynny podatnik VAT")}</span>
                  </label>
                  <label className="field">
                    <span>{ph("Okres rozliczeń VAT")}</span>
                    <select value={vatPeriod} onChange={(e) => setVatPeriod(e.target.value)}>
                      <option value="monthly">{ph("Miesięczny")}</option>
                      <option value="quarterly">{ph("Kwartalny")}</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>{ph("Okres zaliczek na podatek dochodowy")}</span>
                    <select value={incomeTaxPeriod} onChange={(e) => setIncomeTaxPeriod(e.target.value)}>
                      <option value="monthly">{ph("Miesięczny")}</option>
                      <option value="quarterly">{ph("Kwartalny")}</option>
                    </select>
                  </label>
                  {state.organization.kind === "jdg" && (
                    <>
                      <label className="field">
                        <span>{ph("Wariant ZUS")}</span>
                        <select value={zusVariant} onChange={(e) => setZusVariant(e.target.value)}>
                          <option value="full">{ph("Pełny ZUS")}</option>
                          <option value="preferential">{ph("Preferencyjny")}</option>
                          <option value="startup-relief">{ph("Ulga na start")}</option>
                        </select>
                      </label>
                      <label className="field">
                        <span>{ph("Data rozpoczęcia działalności")}</span>
                        <input type="date" value={businessStartDate} onChange={(e) => setBusinessStartDate(e.target.value)} />
                      </label>
                    </>
                  )}
                  <label className="field">
                    <span>{ph("Miesiąc końca roku obrotowego")}</span>
                    <select value={fiscalYearEndMonth} onChange={(e) => setFiscalYearEndMonth(Number(e.target.value))}>
                      {Array.from({ length: 12 }, (_, i) => i + 1).map((month) => (
                        <option key={month} value={month}>{month}</option>
                      ))}
                    </select>
                  </label>
                  {state.organization.kind === "ngo" && (
                    <label className="checkbox-field">
                      <input type="checkbox" checked={oppStatus} onChange={(e) => setOppStatus(e.target.checked)} />
                      <span>{ph("Status organizacji pożytku publicznego (OPP)")}</span>
                    </label>
                  )}
                  <button className="button" type="submit" disabled={busy}>
                    {ph("Zapisz profil i przejdź dalej")}</button>
                </form>
              )}

              {step === "security" && (
                <div style={{ display: "grid", gap: 16 }}>
                  <p className="status-empty">
                    E-mail {state.security.email}:{" "}
                    {state.security.emailVerified ? ph("zweryfikowany ✓") : "niezweryfikowany"}{ph(". MFA:")}{" "}
                    {state.security.mfaEnabled ? ph("aktywne ✓") : "nieaktywne"}.
                  </p>
                  <div className="wizard-actions">
                    {!state.security.emailVerified && (
                      <button
                        type="button"
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await fetchJson("/api/auth/email-verification/resend", { method: "POST" });
                            return ph("Link weryfikacyjny wysłany na Twój adres e-mail.");
                          })
                        }
                      >
                        {ph("Wyślij link weryfikacyjny ponownie")}</button>
                    )}
                    <Link href="/settings/security" className="button empty-state-button">
                      {state.security.mfaEnabled ? ph("Ustawienia bezpieczeństwa") : ph("Włącz MFA")}
                    </Link>
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await stepAction({ action: "goto", step: "integrations" });
                          setStep("integrations");
                          return "";
                        })
                      }
                    >
                      {ph("Dalej: integracje")}</button>
                  </div>
                </div>
              )}

              {step === "integrations" && (
                <div style={{ display: "grid", gap: 16 }}>
                  <div className="empty-state">
                    <strong>
                      KSeF: {state.integrations.ksef.connected
                        ? ph("połączony ✓ ({0})", state.integrations.ksef.environment ?? "")
                        : ph("niepołączony")}
                    </strong>
                    <p>{state.integrations.ksef.instructions}</p>
                    {!state.integrations.ksef.credentialKeyConfigured && (
                      <p>
                        {ph("Uwaga: operator SALDO nie skonfigurował jeszcze klucza szyfrowania poświadczeń KSeF (KSEF_CREDENTIAL_KEY) — połączenie będzie możliwe po jego ustawieniu.")}</p>
                    )}
                    <p className="empty-state-actions">
                      <Link href="/integrations/ksef" className="button empty-state-button">
                        {ph("Połącz KSeF tokenem")}</Link>
                    </p>
                  </div>
                  <div className="empty-state">
                    <strong>
                      {ph("Bank:")}{" "}{state.integrations.banking.activeConnections > 0
                        ? ph("zgoda aktywna ✓")
                        : state.integrations.banking.statementImported
                          ? ph("wyciąg zaimportowany ✓")
                          : ph("niepodłączony")}
                    </strong>
                    <p>{state.integrations.banking.instructions}</p>
                    <p className="empty-state-actions">
                      <Link href="/banking" className="button empty-state-button">
                        {ph("Bankowość i import wyciągu")}</Link>
                    </p>
                  </div>
                  <div className="empty-state">
                    <strong>
                      {ph("Poczta SMTP:")}{" "}{state.integrations.smtp.configured ? ph("skonfigurowana ✓") : "nieskonfigurowana"}
                    </strong>
                    <p>{state.integrations.smtp.note}</p>
                    <p>
                      {ph("E-mail powitalny:")}{" "}{state.welcomeEmail.status ?? ph("nie wysyłano")}.
                    </p>
                    <p className="empty-state-actions">
                      <button
                        type="button"
                        className="button-secondary"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const message = await stepAction({ action: "send-welcome-email" });
                            return message || ph("Próba wysyłki e-maila powitalnego zapisana ze statusem powyżej.");
                          })
                        }
                      >
                        {ph("Wyślij e-mail powitalny ponownie")}</button>
                    </p>
                  </div>
                  <div className="wizard-actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await stepAction({ action: "goto", step: "data" });
                          setStep("data");
                          return "";
                        })
                      }
                    >
                      {ph("Dalej: dane startowe")}</button>
                  </div>
                </div>
              )}

              {step === "data" && (
                <div style={{ display: "grid", gap: 24 }}>
                  <form onSubmit={uploadStatement} style={{ display: "grid", gap: 12 }}>
                    <h3 style={{ margin: 0 }}>{ph("Import wyciągu bankowego (CSV/MT940)")}</h3>
                    <label className="field">
                      <span>{ph("Plik wyciągu")}</span>
                      <input type="file" accept=".csv,.sta,.mt940,text/csv,text/plain" onChange={(e) => setStatementFile(e.target.files?.[0] ?? null)} />
                    </label>
                    <button className="button" type="submit" disabled={busy || !statementFile}>
                      {ph("Importuj wyciąg")}</button>
                  </form>

                  <form onSubmit={uploadDocument} style={{ display: "grid", gap: 12 }}>
                    <h3 style={{ margin: 0 }}>{ph("Pierwszy dokument")}</h3>
                    <label className="field">
                      <span>{ph("Faktura zakupowa PDF/JPEG/PNG/WebP/XML")}</span>
                      <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.xml" onChange={(e) => setDocumentFile(e.target.files?.[0] ?? null)} />
                    </label>
                    <button className="button" type="submit" disabled={busy || !documentFile}>
                      {ph("Dodaj dokument")}</button>
                  </form>

                  <div style={{ display: "grid", gap: 12 }}>
                    <h3 style={{ margin: 0 }}>{ph("Import historycznych faktur CSV")}</h3>
                    <p className="status-empty">
                      {ph("Szablon nagłówków: numer;data wystawienia;kontrahent;nip;netto;vat;brutto. Najpierw podgląd z raportem błędów per wiersz i mapowaniem kolumn, potem import: „wszystko albo nic” albo częściowy. Duplikaty (numer faktury / kontrahent+ numer) są wykrywane wobec bazy i wewnątrz pliku. Plik importu otrzymuje Evidence ID.")}</p>
                    <label className="field">
                      <span>{ph("Rodzaj faktur")}</span>
                      <select value={importKind} onChange={(e) => setImportKind(e.target.value)}>
                        <option value="purchase">{ph("Zakupowe")}</option>
                        <option value="sales">{ph("Sprzedażowe")}</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>{ph("Tryb importu")}</span>
                      <select value={importMode} onChange={(e) => setImportMode(e.target.value)}>
                        <option value="all-or-nothing">{ph("Wszystko albo nic")}</option>
                        <option value="partial">{ph("Częściowy (poprawne wiersze)")}</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>{ph("Plik CSV")}</span>
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        onChange={(e) => {
                          setImportFile(e.target.files?.[0] ?? null);
                          setPreview(null);
                          setMapping({});
                        }}
                      />
                    </label>
                    <div className="wizard-actions">
                      <button type="button" className="button-secondary" disabled={busy || !importFile} onClick={() => void importAction(true)}>
                        {ph("Podgląd i walidacja")}</button>
                      <button type="button" className="button" disabled={busy || !importFile} onClick={() => void importAction(false)}>
                        {ph("Importuj faktury")}</button>
                    </div>
                    {preview && (
                      <div style={{ display: "grid", gap: 12 }}>
                        <p className="status-empty">
                          Wierszy: {preview.rowsTotal}{ph(", do importu:")}{" "}{preview.rowsValid}{ph(", błędów:")}{" "}{preview.rowsError}{ph(", duplikatów w pliku:")}{" "}
                          {preview.duplicatesInFile.length}{ph(", duplikatów w bazie:")}{" "}
                          {preview.duplicatesExisting.length}
                          {preview.missingColumns.length > 0
                            ? ph(". Brakujące kolumny: {0} — zmapuj je poniżej.", preview.missingColumns.map((c) => IMPORT_FIELD_LABELS[c] ?? c).join(", "))
                            : "."}
                        </p>
                        <div style={{ display: "grid", gap: 8 }}>
                          {Object.keys(IMPORT_FIELD_LABELS).map((field) => (
                            <label key={field} className="field">
                              <span>
                                {IMPORT_FIELD_LABELS[field]}
                                {preview.mapping[field] !== undefined
                                  ? ` (wykryto: ${preview.headers[preview.mapping[field]]})`
                                  : ""}
                              </span>
                              <select
                                value={mapping[field] ?? ""}
                                onChange={(e) =>
                                  setMapping((prev) => ({ ...prev, [field]: e.target.value }))
                                }
                              >
                                <option value="">{ph("Automatycznie")}</option>
                                {preview.headers.map((header) => (
                                  <option key={header} value={header}>{header}</option>
                                ))}
                              </select>
                            </label>
                          ))}
                        </div>
                        {preview.sample.length > 0 && (
                          <table className="import-table">
                            <thead>
                              <tr><th>{ph("Wiersz")}</th><th>{ph("Numer")}</th><th>{ph("Data")}</th><th>{ph("Kontrahent")}</th><th>{ph("Netto")}</th><th>VAT</th><th>{ph("Brutto")}</th></tr>
                            </thead>
                            <tbody>
                              {preview.sample.map((row) => (
                                <tr key={row.line}>
                                  <td>{row.line}</td><td>{row.number}</td><td>{row.issueDate}</td>
                                  <td>{row.counterpartyName}</td><td>{zl(row.netMinor)}</td>
                                  <td>{zl(row.vatMinor)}</td><td>{zl(row.grossMinor)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        {preview.errors.length > 0 && (
                          <table className="import-table">
                            <thead><tr><th>{ph("Wiersz")}</th><th>{ph("Błędy")}</th></tr></thead>
                            <tbody>
                              {preview.errors.map((row) => (
                                <tr key={row.line}><td>{row.line}</td><td>{row.errors.join(" ")}</td></tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                    {state.imports.length > 0 && (
                      <p className="status-empty">
                        {ph("Ostatnie importy:")}{" "}
                        {state.imports
                          .map((i) => ph("{0} +{1} (błędów {2}, duplikatów {3})", i.kind === "sales" ? ph("sprzedaż") : "zakup", i.rowsImported, i.rowsError, i.rowsSkippedDuplicate))
                          .join(" · ")}
                      </p>
                    )}
                  </div>

                  <form
                    style={{ display: "grid", gap: 12 }}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(async () => {
                        await stepAction({
                          action: "opening-balance",
                          amount: openingAmount,
                          date: openingDate || undefined,
                        });
                        return ph("Saldo początkowe zapisane jako deklarowane (niezweryfikowane w banku).");
                      });
                    }}
                  >
                    <h3 style={{ margin: 0 }}>{ph("Saldo początkowe (deklarowane)")}</h3>
                    <p className="status-empty">
                      {state.openingBalance
                        ? `Aktualna deklaracja: ${zl(state.openingBalance.minor)} na ${state.openingBalance.date ?? ph("dziś")}. ${state.openingBalance.note}`
                        : ph("Jeśli nie masz jeszcze banku ani wyciągu, zadeklaruj saldo startowe. Będzie wszędzie oznaczone jako deklarowane, a prognoza pokaże niższą pewność.")}
                    </p>
                    <label className="field">
                      <span>{ph("Kwota (zł)")}</span>
                      <input inputMode="decimal" value={openingAmount} onChange={(e) => setOpeningAmount(e.target.value)} placeholder={ph("np. 12 500,00")} />
                    </label>
                    <label className="field">
                      <span>{ph("Data salda")}</span>
                      <input type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} />
                    </label>
                    <div className="wizard-actions">
                      <button className="button" type="submit" disabled={busy || !openingAmount}>
                        {ph("Zapisz deklarowane saldo")}</button>
                      {state.openingBalance && (
                        <button
                          type="button"
                          className="button-secondary"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await stepAction({ action: "opening-balance", clear: true });
                              return ph("Deklaracja salda początkowego usunięta.");
                            })
                          }
                        >
                          {ph("Usuń deklarację")}</button>
                      )}
                      <Link href="/invoices">{ph("Wystaw pierwszą fakturę")}</Link>
                    </div>
                  </form>

                  <div className="wizard-actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await stepAction({ action: "goto", step: "activation" });
                          setStep("activation");
                          return "";
                        })
                      }
                    >
                      {ph("Dalej: aktywacja")}</button>
                  </div>
                </div>
              )}

              {step === "activation" && (
                <div style={{ display: "grid", gap: 16 }}>
                  <p className="status-empty">
                    {ph("Aktywacja zakłada plan kont dla Twojego reżimu, uruchamia agentów analitycznych na prawdziwych danych i generuje pierwszy briefing.")}{" "}
                    {state.wizard.activationCompletedAt
                      ? `Aktywowano: ${state.wizard.activationCompletedAt.slice(0, 10)}.`
                      : ph("Jeszcze nie aktywowano.")}
                  </p>
                  <label className="checkbox-field">
                    <input type="checkbox" checked={briefingEnabled} onChange={(e) => setBriefingEnabled(e.target.checked)} />
                    <span>{ph("Daily Briefing włączony")}</span>
                  </label>
                  <label className="field">
                    <span>{ph("Godzina briefingu (Europe/Warsaw)")}</span>
                    <input type="time" value={briefingTime} onChange={(e) => setBriefingTime(e.target.value)} />
                  </label>
                  <label className="checkbox-field">
                    <input type="checkbox" checked={briefingEmail} onChange={(e) => setBriefingEmail(e.target.checked)} />
                    <span>
                      {ph("Wysyłaj briefing także e-mailem")}{state.briefingSettings.smtpConfigured ? "" : ph("(SMTP nieskonfigurowane — dostawa e-mail będzie jawnie niedostępna)")}
                    </span>
                  </label>
                  {state.billing && (
                    <p className="status-empty">
                      {ph("Plan:")}{" "}{state.billing.plan.name} — {zl(state.billing.plan.netMinor)} {" "}{ph("netto /")}{" "}
                      {zl(state.billing.plan.grossMinor)} {" "}{ph("brutto miesięcznie. Status:")}{" "}
                      {state.billing.access.reason}
                      {state.billing.access.trialEnd
                        ? ph("Okres próbny do {0}.", state.billing.access.trialEnd.slice(0, 10))
                        : ""}{" "}
                      <Link href="/billing">{t("nav.billing")}</Link>
          <LanguageSwitcher />
                    </p>
                  )}
                  <div className="wizard-actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await stepAction({
                            action: "activate",
                            briefing: {
                              enabled: briefingEnabled,
                              localTime: briefingTime,
                              timezone: "Europe/Warsaw",
                              channels: briefingEmail ? ["in_app", "email"] : ["in_app"],
                            },
                            generateBriefing: true,
                          });
                          return ph("SALDO aktywowane: plan kont założony, agenci wykonali przebieg, pierwszy briefing wygenerowany.");
                        })
                      }
                    >
                      {ph("Aktywuj SALDO")}</button>
                    <Link href="/briefing">{ph("Zobacz briefing")}</Link>
                    <Link href="/">{ph("Przejdź do pulpitu")}</Link>
                  </div>
                </div>
              )}

              {stepInfo.skippable && !state.wizard.skipped.includes(step) && (
                <p className="status-empty">
                  {ph("Możesz pominąć ten krok. Konsekwencja:")}{" "}{stepInfo.skipConsequence}{" "}
                  <button
                    type="button"
                    className="link-button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await stepAction({ action: "skip", target: step });
                        const steps = state.wizard.steps;
                        const index = steps.findIndex((s) => s.id === step);
                        if (index < steps.length - 1) setStep(steps[index + 1].id);
                        return ph("Krok „{0}” pominięty — możesz do niego wrócić w każdej chwili.", stepInfo.title);
                      })
                    }
                  >
                    {ph("Pomiń ten krok")}</button>
                </p>
              )}
              {state.wizard.skipped.includes(step) && (
                <p className="status-empty">
                  {ph("Ten krok jest pominięty.")}{" "}
                  <button
                    type="button"
                    className="link-button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await stepAction({ action: "unskip", target: step });
                        return ph("Krok przywrócony.");
                      })
                    }
                  >
                    {ph("Przywróć krok")}</button>
                </p>
              )}
            </section>
          )}

          {state.checklist.complete && (
            <div style={{ marginTop: 28 }}>
              <EmptyState
                title={ph("Onboarding kompletny")}
                description={ph("Wszystkie pozycje aktywacji zostały wykryte w prawdziwych danych firmy. SALDO obserwuje finanse, agenci pilnują ryzyk, a briefing podsumowuje dzień.")}
                actionHref="/"
                actionLabel={ph("Przejdź do pulpitu")}
                secondaryHref="/briefing"
                secondaryLabel={ph("Czytaj briefing")}
              />
            </div>
          )}
        </>
      )}
    </main>
  );
}
