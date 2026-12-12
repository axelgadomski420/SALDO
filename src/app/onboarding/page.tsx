"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface Organization {
  id: string;
  kind: string;
  legalName: string;
  nip: string | null;
  taxRegime: string;
  role: string;
}

const KIND_LABELS: Record<string, string> = {
  jdg: "JDG — jednoosobowa działalność",
  company: "Spółka",
  ngo: "NGO — fundacja lub stowarzyszenie",
};

const REGIME_LABELS: Record<string, string> = {
  kpir: "KPiR",
  ryczalt: "Ryczałt",
  "full-accounting": "Pełna księgowość",
};

export default function OnboardingPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kind, setKind] = useState("jdg");
  const [legalName, setLegalName] = useState("");
  const [nip, setNip] = useState("");
  const [taxRegime, setTaxRegime] = useState("kpir");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/organizations");
      const data = (await response.json().catch(() => ({}))) as {
        organizations?: Organization[];
        error?: string;
      };
      if (!response.ok) {
        setLoadError(data.error ?? "Nie udało się pobrać organizacji.");
        return;
      }
      setLoadError(null);
      setOrganizations(data.organizations ?? []);
    } catch {
      setLoadError("Brak połączenia z serwerem SALDO.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function onKindChange(value: string) {
    setKind(value);
    setTaxRegime(value === "jdg" ? "kpir" : "full-accounting");
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await fetch("/api/organizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, legalName, nip: nip || undefined, taxRegime }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        errors?: Record<string, string>;
        organization?: Organization;
      };
      if (!response.ok) {
        const details = data.errors ? Object.values(data.errors).join(" ") : "";
        setError(details || data.error || "Nie udało się utworzyć organizacji.");
        return;
      }
      setSuccess(
        `Organizacja „${data.organization?.legalName}” została utworzona. Jesteś jej właścicielem.`,
      );
      setLegalName("");
      setNip("");
      await load();
    } catch {
      setError("Brak połączenia z serwerem SALDO. Spróbuj ponownie.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell" style={{ maxWidth: 640 }}>
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>
          SALDO
        </Link>
        <span className="stage">Twoja organizacja</span>
      </header>
      <h1>Dodaj firmę lub organizację</h1>
      <p className="lede">
        SALDO dobierze silnik księgowy i obowiązki podatkowe do rodzaju
        organizacji. Dane możesz uzupełnić później, zanim połączysz KSeF i bank.
      </p>

      {loadError && (
        <div className="form-error" role="alert" style={{ marginTop: 24 }}>
          {loadError}{" "}
          <Link href="/login" style={{ color: "var(--accent)" }}>
            Przejdź do logowania
          </Link>
        </div>
      )}

      {organizations.length > 0 && (
        <section aria-label="Twoje organizacje" style={{ marginTop: 28 }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            Twoje organizacje
          </h2>
          <ul className="modules">
            {organizations.map((org) => (
              <li key={org.id}>
                <div>
                  <strong>{org.legalName}</strong>
                  <span>
                    {KIND_LABELS[org.kind] ?? org.kind} ·{" "}
                    {REGIME_LABELS[org.taxRegime] ?? org.taxRegime}
                    {org.nip ? ` · NIP ${org.nip}` : " · NIP do uzupełnienia"}
                  </span>
                </div>
                <span className="badge badge-foundation">{org.role}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <form className="card" onSubmit={onSubmit}>
        {error && <div className="form-error" role="alert">{error}</div>}
        {success && <div className="form-ok" role="status">{success}</div>}
        <label className="field">
          <span>Rodzaj organizacji</span>
          <select value={kind} onChange={(e) => onKindChange(e.target.value)}>
            <option value="jdg">{KIND_LABELS.jdg}</option>
            <option value="company">{KIND_LABELS.company}</option>
            <option value="ngo">{KIND_LABELS.ngo}</option>
          </select>
        </label>
        <label className="field">
          <span>Nazwa</span>
          <input
            required
            value={legalName}
            onChange={(e) => setLegalName(e.target.value)}
            placeholder="np. Jan Kowalski Usługi IT"
          />
        </label>
        <label className="field">
          <span>
            NIP{kind === "jdg" ? " (opcjonalny na tym etapie)" : " (wymagany)"}
          </span>
          <input
            inputMode="numeric"
            value={nip}
            onChange={(e) => setNip(e.target.value)}
            placeholder="np. 526-104-08-28"
          />
        </label>
        <label className="field">
          <span>Reżim podatkowy</span>
          <select
            value={taxRegime}
            onChange={(e) => setTaxRegime(e.target.value)}
            disabled={kind !== "jdg"}
          >
            {kind === "jdg" ? (
              <>
                <option value="kpir">{REGIME_LABELS.kpir}</option>
                <option value="ryczalt">{REGIME_LABELS.ryczalt}</option>
                <option value="full-accounting">{REGIME_LABELS["full-accounting"]}</option>
              </>
            ) : (
              <option value="full-accounting">{REGIME_LABELS["full-accounting"]}</option>
            )}
          </select>
        </label>
        <button className="button" type="submit" disabled={busy}>
          {busy ? "Tworzenie…" : "Utwórz organizację"}
        </button>
      </form>
    </main>
  );
}
