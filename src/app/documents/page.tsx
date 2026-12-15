"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import EmptyState from "../EmptyState";
import ShowMore from "../ShowMore";
import Skeleton from "../Skeleton";
import VirtualList from "../VirtualList";

interface Organization {
  id: string;
  legalName: string;
  role: string;
}

interface DocumentMetadata {
  id: string;
  evidenceId: string;
  originalFilename: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  status: string;
  receivedAt: string;
  extractionStatus?: string | null;
}

const EXTRACTION_LABELS: Record<string, string> = {
  get pending() { return ph("Ekstrakcja oczekuje"); },
  get extracted() { return ph("Rozpoznana — do potwierdzenia"); },
  get needs_review() { return ph("Wymaga weryfikacji"); },
  get needs_ocr_provider() { return ph("Brak dostawcy OCR"); },
  get confirmed() { return ph("Potwierdzona"); },
  get rejected() { return ph("Odrzucona"); },
};

const STATUS_LABELS: Record<string, string> = {
  get received() { return ph("Przyjęty"); },
  get processing() { return ph("Przetwarzany"); },
  get processed() { return ph("Przetworzony"); },
  get rejected() { return ph("Odrzucony"); },
};

function formatSize(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function DocumentsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [documents, setDocuments] = useState<DocumentMetadata[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadDocuments = useCallback(async (orgId: string) => {
    if (!orgId) {
      setDocuments([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const response = await fetch(
        `/api/documents?organizationId=${encodeURIComponent(orgId)}`,
      );
      const data = (await response.json().catch(() => ({}))) as {
        documents?: DocumentMetadata[];
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? ph("Nie udało się pobrać dokumentów."));
        return;
      }
      setDocuments(data.documents ?? []);
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO."));
    } finally {
      setLoading(false);
    }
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
          setLoading(false);
          return;
        }
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) {
          setOrganizationId(orgs[0].id);
          await loadDocuments(orgs[0].id);
        } else {
          setLoading(false);
        }
      } catch {
        setError(ph("Brak połączenia z serwerem SALDO."));
        setLoading(false);
      }
    })();
  }, [loadDocuments]);

  async function onOrganizationChange(orgId: string) {
    setOrganizationId(orgId);
    setError(null);
    setNotice(null);
    await loadDocuments(orgId);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!organizationId || !file) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const form = new FormData();
      form.set("organizationId", organizationId);
      form.set("file", file);
      const response = await fetch("/api/documents", {
        method: "POST",
        body: form,
      });
      const data = (await response.json().catch(() => ({}))) as {
        document?: DocumentMetadata;
        duplicate?: boolean;
        error?: string;
      };
      if (!response.ok || !data.document) {
        setError(data.error ?? ph("Nie udało się dodać dokumentu."));
        return;
      }
      setNotice(
        data.duplicate
          ? ph("Ten dokument już istnieje w SALDO jako {0} — nie zapisano drugiej kopii.", data.document.evidenceId)
          : ph("Dokument przyjęty. Evidence ID: {0}. Jeśli to faktura zakupowa, wynik odczytu czeka w kolejce weryfikacji.", data.document.evidenceId),
      );
      setFile(null);
      // The server response is authoritative — insert the accepted
      // document locally instead of refetching the whole list. A
      // duplicate keeps the existing list untouched.
      if (!data.duplicate) {
        const accepted = data.document;
        setDocuments((current) => [
          accepted,
          ...current.filter((doc) => doc.id !== accepted.id),
        ]);
      }
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO. Spróbuj ponownie."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" tabIndex={-1} className="auth-shell" style={{ maxWidth: 720 }}>
      <header className="topbar">
        <Link
          href="/"
          className="wordmark"
          style={{ textDecoration: "none", color: "inherit" }}
        >
          SALDO
        </Link>
        <span className="stage">{ph("Dokumenty")}</span>
      </header>
      <h1>{ph("Dokumenty i dowody")}</h1>
      <HelpLink taskId="add-document" />
      <p className="lede">
        {ph("Wgraj dokument, a SALDO go rozpozna i przygotuje do potwierdzenia. Ten sam plik wgrany ponownie nie tworzy kopii.")}</p>

      {error && (
        <div className="form-error" role="alert" style={{ marginTop: 24 }}>
          {error}{" "}
          <Link href="/login" style={{ color: "var(--accent)" }}>
            {ph("Przejdź do logowania")}</Link>
        </div>
      )}

      {organizations.length === 0 && !error && (
        <div className="form-ok" role="status" style={{ marginTop: 24 }}>
          {ph("Nie masz jeszcze organizacji.")}{" "}
          <Link href="/onboarding" style={{ color: "var(--accent)" }}>
            {ph("Dodaj firmę lub organizację")}</Link>
          {ph(", aby przyjmować dokumenty.")}</div>
      )}

      {organizations.length > 0 && (
        <form className="card" onSubmit={onSubmit}>
          {notice && (
            <div className="form-ok" role="status">
              {notice}
            </div>
          )}
          <label className="field">
            <span>{ph("Organizacja")}</span>
            <select
              value={organizationId}
              onChange={(e) => void onOrganizationChange(e.target.value)}
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.legalName}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{ph("Plik dokumentu (PDF, JPEG, PNG, WebP, XML; maks. 25 MB)")}</span>
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp,.xml,application/pdf,image/jpeg,image/png,image/webp,application/xml,text/xml"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <button className="button" type="submit" disabled={busy || !file}>
            {busy ? "Przyjmowanie…" : ph("Dodaj dokument")}
          </button>
        </form>
      )}

      {organizations.length > 0 && (
        <ShowMore
          prefKey="documents.verification-help"
          organizationId={organizationId}
          label={ph("Jak działa rozpoznawanie?")}
        >
          <p className="status-empty">
            {ph("Każdy dokument dostaje trwały numer dowodu (Evidence ID). SALDO czyta faktury zakupowe automatycznie, ale niczego nie księguje samo: odczytane dane czekają w kolejce weryfikacji, aż je potwierdzisz. Przyjmujemy pliki PDF, JPEG, PNG, WebP i XML do 25 MB; typ pliku rozpoznajemy po zawartości, nie po nazwie.")}
          </p>
        </ShowMore>
      )}

      {organizations.length > 0 && loading && !error && (
        <div style={{ marginTop: 28 }}>
          <Skeleton rows={5} />
        </div>
      )}

      {organizations.length > 0 && !loading && documents.length === 0 && !error && (
        <div style={{ marginTop: 28 }}>
          <EmptyState
            title={ph("Nie ma jeszcze żadnego dokumentu")}
            description={ph("Wgraj pierwszą fakturę zakupową formularzem powyżej — SALDO ją rozpozna i przygotuje do potwierdzenia.")}
            actionHref="/onboarding?step=data"
            actionLabel={ph("Import historycznych faktur CSV")}
            secondaryHref="/integrations/ksef"
            secondaryLabel={ph("Połącz KSeF")}
          />
        </div>
      )}

      {documents.length > 0 && (
        <section aria-label={ph("Dokumenty organizacji")} style={{ marginTop: 28 }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            {ph("Przyjęte dokumenty")}</h2>
          <p>
            <strong>
              {ph("Do potwierdzenia: {0}", documents.filter(
                (doc) => doc.extractionStatus === "extracted" || doc.extractionStatus === "needs_review",
              ).length)}
            </strong>
            {" · "}{ph("Wszystkie: {0}", documents.length)}
          </p>
          <VirtualList
            items={documents}
            className="modules lumen-sheets"
            getKey={(doc) => doc.id}
            estimatedRowHeight={72}
            ariaLabel={ph("Dokumenty organizacji")}
            renderItem={(doc) => (
              <li key={doc.id}>
                <div>
                  <strong>{doc.evidenceId}</strong>
                  <span>
                    {doc.originalFilename ?? "dokument"} ·{" "}
                    {doc.mimeType ?? "typ nieznany"} · {formatSize(doc.sizeBytes)} ·{" "}
                    {new Date(doc.receivedAt).toLocaleString(currentPhraseLocale())}
                  </span>
                </div>
                {doc.extractionStatus === "confirmed" ? (
                  <span
                    className="lumen-seal"
                    role="img"
                    aria-label={ph("Dowód potwierdzony")}
                  >
                    ✓
                  </span>
                ) : null}
                <span className="badge badge-foundation">
                  {doc.extractionStatus
                    ? (EXTRACTION_LABELS[doc.extractionStatus] ?? doc.extractionStatus)
                    : (STATUS_LABELS[doc.status] ?? doc.status)}
                </span>
              </li>
            )}
          />
        </section>
      )}
    </main>
  );
}
