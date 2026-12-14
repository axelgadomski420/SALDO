"use client";

import { ph } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface ExtractedField {
  value: string | number | string[];
  confidence: "high" | "medium" | "low";
  source: string;
  origin: string;
}

interface Extraction {
  id: string;
  documentId: string;
  evidenceId: string;
  originalFilename: string | null;
  status: string;
  method: string | null;
  fields: Record<string, ExtractedField | null>;
  issues: string[];
  duplicateOfEvidenceId: string | null;
}

const FIELD_LABELS: Record<string, string> = {
  get invoiceNumber() { return ph("Numer faktury"); },
  get issueDate() { return ph("Data wystawienia"); },
  get saleDate() { return ph("Data sprzedaży"); },
  get paymentDueDate() { return ph("Termin płatności"); },
  get sellerName() { return ph("Sprzedawca"); },
  get sellerNip() { return ph("NIP sprzedawcy"); },
  get buyerName() { return ph("Nabywca"); },
  get buyerNip() { return ph("NIP nabywcy"); },
  get netMinor() { return ph("Netto (zł)"); },
  get vatMinor() { return ph("VAT (zł)"); },
  get grossMinor() { return ph("Brutto (zł)"); },
  get vatRates() { return ph("Stawki VAT"); },
  get bankAccount() { return ph("Rachunek bankowy"); },
  get currency() { return ph("Waluta"); },
};

const STATUS_LABELS: Record<string, string> = {
  get pending() { return ph("Oczekuje"); },
  get extracted() { return ph("Rozpoznana — do potwierdzenia"); },
  get needs_review() { return ph("Wymaga weryfikacji"); },
  get needs_ocr_provider() { return ph("Brak dostawcy OCR"); },
  get confirmed() { return ph("Potwierdzona"); },
  get rejected() { return ph("Odrzucona"); },
};

const CONFIDENCE_LABELS: Record<string, string> = {
  get high() { return ph("pewność wysoka"); },
  get medium() { return ph("pewność średnia"); },
  get low() { return ph("pewność niska"); },
};

const CONFIDENCE_COLORS: Record<string, string> = {
  high: "var(--accent)",
  medium: "var(--warning)",
  low: "var(--danger)",
};

function displayValue(key: string, field: ExtractedField | null): string {
  if (!field) return "";
  if (key.endsWith("Minor") && typeof field.value === "number") {
    return (field.value / 100).toFixed(2).replace(".", ",");
  }
  if (Array.isArray(field.value)) return field.value.join(", ");
  return String(field.value);
}

export default function ReviewQueuePage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [queue, setQueue] = useState<Extraction[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadQueue = useCallback(async (orgId: string) => {
    if (!orgId) {
      setQueue([]);
      return;
    }
    const response = await fetch(
      `/api/documents/review-queue?organizationId=${encodeURIComponent(orgId)}`,
    );
    const data = (await response.json().catch(() => ({}))) as {
      queue?: Extraction[];
      error?: string;
    };
    if (!response.ok) {
      setError(data.error ?? ph("Nie udało się pobrać kolejki weryfikacji."));
      return;
    }
    const items = data.queue ?? [];
    setQueue(items);
    const nextDrafts: Record<string, Record<string, string>> = {};
    for (const item of items) {
      nextDrafts[item.documentId] = Object.fromEntries(
        Object.keys(FIELD_LABELS).map((key) => [
          key,
          displayValue(key, item.fields[key] ?? null),
        ]),
      );
    }
    setDrafts(nextDrafts);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch("/api/organizations");
        const data = (await response.json().catch(() => ({}))) as {
          organizations?: Organization[];
          error?: string;
        };
        if (!response.ok) {
          setError(data.error ?? ph("Nie udało się pobrać organizacji."));
          return;
        }
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) {
          setOrganizationId(orgs[0].id);
          await loadQueue(orgs[0].id);
        }
      } catch {
        setError(ph("Brak połączenia z serwerem SALDO."));
      }
    })();
  }, [loadQueue]);

  async function act(
    item: Extraction,
    action: "save" | "confirm" | "reject" | "extract",
  ) {
    setBusyId(item.documentId);
    setError(null);
    setNotice(null);
    try {
      let response: Response;
      if (action === "save") {
        const draft = drafts[item.documentId] ?? {};
        const patches = Object.entries(draft)
          .filter(
            ([key, value]) =>
              value !== displayValue(key, item.fields[key] ?? null),
          )
          .map(([key, value]) => ({
            key,
            value: key === "vatRates" ? value.split(",").map((v) => v.trim()) : value,
          }));
        if (patches.length === 0) {
          setNotice(ph("Brak zmian do zapisania."));
          return;
        }
        response = await fetch(`/api/documents/${item.documentId}/extraction`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ patches }),
        });
      } else if (action === "reject") {
        response = await fetch(`/api/documents/${item.documentId}/reject`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: ph("Odrzucono w kolejce weryfikacji.") }),
        });
      } else {
        response = await fetch(
          `/api/documents/${item.documentId}/${action === "confirm" ? "confirm" : "extract"}`,
          { method: "POST" },
        );
      }
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? ph("Operacja nie powiodła się."));
        return;
      }
      setNotice(
        action === "confirm"
          ? ph("Faktura {0} potwierdzona — VAT naliczony zasila obliczenia podatkowe.", item.evidenceId)
          : action === "reject"
            ? ph("Dokument {0} odrzucony.", item.evidenceId)
            : action === "extract"
              ? `Ekstrakcja dokumentu ${item.evidenceId} uruchomiona ponownie.`
              : `Korekty dokumentu ${item.evidenceId} zapisane.`,
      );
      await loadQueue(organizationId);
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO. Spróbuj ponownie."));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>
          SALDO
        </Link>
        <nav className="nav-links" aria-label={ph("Nawigacja")}>
          <Link href="/documents">{ph("Dokumenty")}</Link>
          <Link href="/taxes">{ph("Podatki")}</Link>
        </nav>
      </header>
      <section className="hero">
        <p className="eyebrow">{ph("SALDO DOCUMENT INTELLIGENCE · Etap II")}</p>
        <h1>{ph("Kolejka weryfikacji dokumentów")}</h1>
        <p className="lede">
          {ph("SALDO czyta faktury zakupowe z PDF i zdjęć, ale niczego nie księguje na podstawie zgadywania. Każde pole ma poziom pewności i fragment źródłowy — popraw, co trzeba, i potwierdź. Dopiero potwierdzenie zapisuje dane do obliczeń VAT.")}</p>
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

      {organizations.length > 0 && (
        <label className="field" style={{ maxWidth: 420, marginTop: 24 }}>
          <span>{ph("Organizacja")}</span>
          <select
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              void loadQueue(e.target.value);
            }}
          >
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.legalName}
              </option>
            ))}
          </select>
        </label>
      )}

      {organizations.length > 0 && queue.length === 0 && !error && (
        <div className="form-ok" role="status" style={{ marginTop: 24 }}>
          {ph("Kolejka jest pusta — żaden dokument nie czeka na weryfikację.")}{" "}
          <Link href="/documents" style={{ color: "var(--accent)" }}>
            {ph("Dodaj dokument")}</Link>
          {ph(", a SALDO spróbuje go odczytać.")}</div>
      )}

      {queue.map((item) => (
        <section key={item.id} className="panel" aria-label={ph("Dokument {0}", item.evidenceId)}>
          <h2>
            {item.evidenceId} · {item.originalFilename ?? "dokument"}
          </h2>
          <p className="status-empty">
            {ph("Status:")}{" "}{STATUS_LABELS[item.status] ?? item.status}
            {item.method ? ` · metoda: ${item.method}` : ""}
            {item.duplicateOfEvidenceId
              ? ph("· możliwy duplikat dokumentu {0}", item.duplicateOfEvidenceId)
              : ""}
          </p>
          {item.issues.map((issue, index) => (
            <p key={index} className="form-error" style={{ marginTop: 10 }}>
              {issue}
            </p>
          ))}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 14,
              marginTop: 18,
            }}
          >
            {Object.entries(FIELD_LABELS).map(([key, label]) => {
              const field = item.fields[key] ?? null;
              return (
                <label key={key} className="field">
                  <span>
                    {label}
                    {field ? (
                      <span style={{ color: CONFIDENCE_COLORS[field.confidence] }}>
                        {" "}
                        · {CONFIDENCE_LABELS[field.confidence]}
                        {field.origin === "ai" ? ph("· propozycja AI") : ""}
                        {field.origin === "human" ? ph("· poprawione") : ""}
                      </span>
                    ) : (
                      <span style={{ color: "var(--danger)" }}> {" "}{ph("· nie rozpoznano")}</span>
                    )}
                  </span>
                  <input
                    value={drafts[item.documentId]?.[key] ?? ""}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [item.documentId]: {
                          ...(prev[item.documentId] ?? {}),
                          [key]: e.target.value,
                        },
                      }))
                    }
                    placeholder={key.endsWith("Minor") ? ph("np. 1 230,00") : ""}
                  />
                  {field?.source && (
                    <span style={{ fontSize: 12 }}>{ph("Źródło:")}{" "}{field.source}</span>
                  )}
                </label>
              );
            })}
          </div>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 18 }}>
            <button
              className="button"
              disabled={busyId === item.documentId}
              onClick={() => void act(item, "save")}
            >
              {ph("Zapisz korekty")}</button>
            <button
              className="button"
              disabled={busyId === item.documentId}
              onClick={() => void act(item, "confirm")}
            >
              {ph("Potwierdź fakturę zakupową")}</button>
            <button
              className="button"
              disabled={busyId === item.documentId}
              onClick={() => void act(item, "extract")}
            >
              {ph("Uruchom ekstrakcję ponownie")}</button>
            <button
              className="button"
              disabled={busyId === item.documentId}
              onClick={() => void act(item, "reject")}
            >
              {ph("Odrzuć dokument")}</button>
          </div>
        </section>
      ))}
    </main>
  );
}
