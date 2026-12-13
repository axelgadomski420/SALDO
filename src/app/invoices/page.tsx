"use client";

import { ph } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  computeInvoice,
  formatMinor,
  parsePlnToMinor,
  parseQuantityMilli,
  type VatRate,
} from "@/domain/invoices";

interface Organization {
  id: string;
  legalName: string;
  nip: string | null;
  role: string;
}

interface Invoice {
  id: string;
  number: string;
  buyerName: string;
  buyerNip: string | null;
  issueDate: string;
  grossMinor: number;
  currency?: string;
  fxRate?: number | null;
  fxRateDate?: string | null;
  fxTableNo?: string | null;
  baseVatMinor?: number | null;
  baseGrossMinor?: number | null;
  status: string;
  ksefNumber: string | null;
  ksefStatusDescription: string | null;
  upoDocumentId: string | null;
  lastError: string | null;
}

interface LineDraft {
  name: string;
  unit: string;
  quantity: string;
  unitNet: string;
  vatRate: VatRate;
}

const STATUS_LABELS: Record<string, string> = {
  get draft() { return ph("Szkic"); },
  get sending() { return ph("Wysyłanie…"); },
  get sent() { return ph("Wysłana, oczekuje na KSeF"); },
  get accepted() { return ph("Przyjęta przez KSeF"); },
  get rejected() { return ph("Odrzucona przez KSeF"); },
  get error() { return ph("Błąd wysyłki"); },
  get needs_reconciliation() { return ph("Wymaga uzgodnienia"); },
  get imported() { return ph("Historyczna (import CSV, poza KSeF)"); },
};

const emptyLine = (): LineDraft => ({
  name: "",
  unit: "szt.",
  quantity: "1",
  unitNet: "",
  vatRate: "23",
});

export default function InvoicesPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [sellerAddressLine1, setSellerAddressLine1] = useState("");
  const [sellerAddressLine2, setSellerAddressLine2] = useState("");
  const [buyerName, setBuyerName] = useState("");
  const [buyerNip, setBuyerNip] = useState("");
  const [buyerAddressLine1, setBuyerAddressLine1] = useState("");
  const [buyerAddressLine2, setBuyerAddressLine2] = useState("");
  const [issueDate, setIssueDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [saleDate, setSaleDate] = useState("");
  const [paymentDueDate, setPaymentDueDate] = useState(() =>
    new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  );
  const [exemptionBasis, setExemptionBasis] = useState("");
  const [currency, setCurrency] = useState("PLN");
  const [lines, setLines] = useState<LineDraft[]>([emptyLine()]);

  const organization = organizations.find((org) => org.id === organizationId);

  const parsedLines = useMemo(
    () =>
      lines.map((line) => ({
        name: line.name.trim(),
        unit: line.unit.trim() || null,
        quantityMilli: parseQuantityMilli(line.quantity) ?? 0,
        unitNetMinor: parsePlnToMinor(line.unitNet) ?? 0,
        vatRate: line.vatRate,
      })),
    [lines],
  );
  const totals = useMemo(
    () =>
      parsedLines.every((line) => line.quantityMilli > 0 && line.unitNetMinor > 0)
        ? computeInvoice(parsedLines)
        : null,
    [parsedLines],
  );
  const hasExemptLine = lines.some((line) => line.vatRate === "zw");

  const loadInvoices = useCallback(async (orgId: string) => {
    if (!orgId) return;
    try {
      const response = await fetch(
        `/api/invoices?organizationId=${encodeURIComponent(orgId)}`,
      );
      const data = (await response.json().catch(() => ({}))) as {
        invoices?: Invoice[];
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? ph("Nie udało się pobrać faktur."));
        return;
      }
      setInvoices(data.invoices ?? []);
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO."));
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
          return;
        }
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        if (orgs[0]) {
          setOrganizationId(orgs[0].id);
          await loadInvoices(orgs[0].id);
        }
      } catch {
        setError(ph("Brak połączenia z serwerem SALDO."));
      }
    })();
  }, [loadInvoices]);

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    if (!organization) return;
    setBusy("create");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          sellerName: organization.legalName,
          sellerNip: organization.nip ?? "",
          sellerAddressLine1,
          sellerAddressLine2,
          buyerName,
          buyerNip,
          buyerAddressLine1,
          buyerAddressLine2,
          issueDate,
          saleDate,
          paymentDueDate,
          exemptionBasis,
          currency,
          lines: parsedLines,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        invoice?: Invoice;
        error?: string;
        fields?: Record<string, string>;
      };
      if (!response.ok || !data.invoice) {
        const fieldErrors = data.fields
          ? Object.values(data.fields).join(" ")
          : "";
        setError([data.error, fieldErrors].filter(Boolean).join(" "));
        return;
      }
      setNotice(ph("Faktura {0} zapisana jako szkic.", data.invoice.number));
      setBuyerName("");
      setBuyerNip("");
      setLines([emptyLine()]);
      await loadInvoices(organizationId);
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO. Spróbuj ponownie."));
    } finally {
      setBusy(null);
    }
  }

  async function onInvoiceAction(invoice: Invoice, action: "send" | "refresh") {
    if (
      action === "send" &&
      !window.confirm(
        ph("Wysłać fakturę {0} ({1} zł brutto) do KSeF? Po przyjęciu przez KSeF faktury nie da się wycofać — tylko skorygować.", invoice.number, formatMinor(invoice.grossMinor)),
      )
    ) {
      return;
    }
    setBusy(`${action}:${invoice.id}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/invoices/${invoice.id}/${action === "send" ? "send" : "refresh-status"}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId }),
        },
      );
      const data = (await response.json().catch(() => ({}))) as {
        invoice?: Invoice;
        error?: string;
      };
      if (!response.ok || !data.invoice) {
        setError(data.error ?? ph("Operacja nie powiodła się."));
      } else {
        setNotice(
          ph("Faktura {0}: {1}{2}.", data.invoice.number, STATUS_LABELS[data.invoice.status] ?? data.invoice.status, data.invoice.ksefNumber ? `, numer KSeF ${data.invoice.ksefNumber}` : ""),
        );
      }
      await loadInvoices(organizationId);
    } catch {
      setError(
        ph("Brak połączenia z serwerem SALDO. Jeśli wysyłka trwała, odśwież status zamiast wysyłać ponownie."),
      );
      await loadInvoices(organizationId);
    } finally {
      setBusy(null);
    }
  }

  function updateLine(index: number, patch: Partial<LineDraft>) {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
  }

  return (
    <main className="auth-shell" style={{ maxWidth: 860 }}>
      <header className="topbar">
        <Link
          href="/"
          className="wordmark"
          style={{ textDecoration: "none", color: "inherit" }}
        >
          SALDO
        </Link>
        <span className="stage">{ph("Faktury sprzedażowe")}</span>
      </header>
      <h1>{ph("Faktury i KSeF")}</h1>
      <p className="lede">
        {ph("Wystaw fakturę w strukturze FA(3) i wyślij ją do KSeF w sesji interaktywnej. SALDO zapisuje status przed wysyłką i nigdy nie wysyła tej samej faktury dwa razy — przy niejednoznacznym wyniku uzgadnia ją z KSeF po referencji. Po przyjęciu pobiera UPO do dokumentów.")}</p>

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
        <div className="form-ok" role="status" style={{ marginTop: 24 }}>
          {ph("Nie masz jeszcze organizacji.")}{" "}
          <Link href="/onboarding" style={{ color: "var(--accent)" }}>
            {ph("Dodaj firmę lub organizację")}</Link>
          {ph(", aby wystawiać faktury.")}</div>
      )}

      {organizations.length > 0 && (
        <form className="card" onSubmit={onCreate}>
          <label className="field">
            <span>{ph("Organizacja (sprzedawca)")}</span>
            <select
              value={organizationId}
              onChange={(e) => {
                setOrganizationId(e.target.value);
                void loadInvoices(e.target.value);
              }}
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.legalName}
                  {org.nip ? ` · NIP ${org.nip}` : ph("· brak NIP")}
                </option>
              ))}
            </select>
          </label>
          {organization && !organization.nip && (
            <div className="form-error" role="alert">
              {ph("Ta organizacja nie ma zapisanego NIP — faktura FA(3) wymaga NIP sprzedawcy. Uzupełnij go w danych organizacji.")}</div>
          )}
          <label className="field">
            <span>{ph("Adres sprzedawcy (ulica i numer)")}</span>
            <input
              value={sellerAddressLine1}
              onChange={(e) => setSellerAddressLine1(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>{ph("Kod pocztowy i miejscowość sprzedawcy")}</span>
            <input
              value={sellerAddressLine2}
              onChange={(e) => setSellerAddressLine2(e.target.value)}
            />
          </label>
          <label className="field">
            <span>{ph("Nabywca (nazwa albo imię i nazwisko)")}</span>
            <input
              value={buyerName}
              onChange={(e) => setBuyerName(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>{ph("NIP nabywcy (puste dla konsumenta bez NIP)")}</span>
            <input
              value={buyerNip}
              onChange={(e) => setBuyerNip(e.target.value)}
              inputMode="numeric"
            />
          </label>
          <label className="field">
            <span>{ph("Adres nabywcy (opcjonalnie)")}</span>
            <input
              value={buyerAddressLine1}
              onChange={(e) => setBuyerAddressLine1(e.target.value)}
            />
          </label>
          <label className="field">
            <span>{ph("Kod pocztowy i miejscowość nabywcy (opcjonalnie)")}</span>
            <input
              value={buyerAddressLine2}
              onChange={(e) => setBuyerAddressLine2(e.target.value)}
            />
          </label>
          <label className="field">
            <span>{ph("Waluta faktury")}</span>
            <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              <option value="PLN">PLN</option>
              <option value="EUR">EUR</option>
              <option value="USD">USD</option>
            </select>
          </label>
          {currency !== "PLN" && (
            <p className="status-empty">
              {ph("Kwoty pozycji podaj w")}{" "}{currency}{ph(". VAT i księgowość przeliczymy na PLN kursem NBP (tabela A) z ostatniego dnia roboczego przed wcześniejszą z dat: wystawienia i sprzedaży (art. 31a ustawy o VAT). Brak kursu w cache = jawny błąd, bez zgadywania.")}</p>
          )}
          <label className="field">
            <span>{ph("Data wystawienia")}</span>
            <input
              type="date"
              value={issueDate}
              onChange={(e) => setIssueDate(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>{ph("Data sprzedaży (puste, gdy równa dacie wystawienia)")}</span>
            <input
              type="date"
              value={saleDate}
              onChange={(e) => setSaleDate(e.target.value)}
            />
          </label>
          <label className="field">
            <span>{ph("Termin płatności (do prognozy płynności)")}</span>
            <input
              type="date"
              value={paymentDueDate}
              onChange={(e) => setPaymentDueDate(e.target.value)}
            />
          </label>

          <h2 className="section-title" style={{ margin: 0 }}>
            {ph("Pozycje")}</h2>
          {lines.map((line, index) => (
            <div
              key={index}
              style={{
                display: "grid",
                gap: 10,
                border: "1px solid var(--panel-border)",
                borderRadius: 14,
                padding: 14,
              }}
            >
              <label className="field">
                <span>{ph("Nazwa towaru lub usługi")}</span>
                <input
                  value={line.name}
                  onChange={(e) => updateLine(index, { name: e.target.value })}
                  required
                />
              </label>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
                  gap: 10,
                }}
              >
                <label className="field">
                  <span>{ph("Jednostka")}</span>
                  <input
                    value={line.unit}
                    onChange={(e) => updateLine(index, { unit: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{ph("Ilość")}</span>
                  <input
                    value={line.quantity}
                    onChange={(e) =>
                      updateLine(index, { quantity: e.target.value })
                    }
                    inputMode="decimal"
                    required
                  />
                </label>
                <label className="field">
                  <span>{ph("Cena netto (zł)")}</span>
                  <input
                    value={line.unitNet}
                    onChange={(e) =>
                      updateLine(index, { unitNet: e.target.value })
                    }
                    inputMode="decimal"
                    required
                  />
                </label>
                <label className="field">
                  <span>{ph("Stawka VAT")}</span>
                  <select
                    value={line.vatRate}
                    onChange={(e) =>
                      updateLine(index, { vatRate: e.target.value as VatRate })
                    }
                  >
                    <option value="23">23%</option>
                    <option value="8">8%</option>
                    <option value="5">5%</option>
                    <option value="0">{ph("0% (krajowa)")}</option>
                    <option value="zw">{ph("zw (zwolniona)")}</option>
                  </select>
                </label>
              </div>
              {lines.length > 1 && (
                <button
                  type="button"
                  className="button"
                  style={{ background: "transparent", color: "var(--text)", border: "1px solid var(--panel-border)" }}
                  onClick={() =>
                    setLines((current) => current.filter((_, i) => i !== index))
                  }
                >
                  {ph("Usuń pozycję")}</button>
              )}
            </div>
          ))}
          <button
            type="button"
            className="button"
            style={{ background: "transparent", color: "var(--text)", border: "1px solid var(--panel-border)" }}
            onClick={() => setLines((current) => [...current, emptyLine()])}
          >
            {ph("Dodaj pozycję")}</button>

          {hasExemptLine && (
            <label className="field">
              <span>{ph("Podstawa zwolnienia z VAT (wymagana dla stawki zw)")}</span>
              <input
                value={exemptionBasis}
                onChange={(e) => setExemptionBasis(e.target.value)}
                placeholder={ph("np. art. 113 ust. 1 ustawy o VAT")}
                required
              />
            </label>
          )}

          {totals && (
            <div className="form-ok" role="status">
              {ph("Netto")}{" "}{formatMinor(totals.netMinor)} {currency} {" "}{ph("· VAT")}{" "}
              {formatMinor(totals.vatMinor)} {currency} ·{" "}
              <strong>{ph("Brutto")}{" "}{formatMinor(totals.grossMinor)} {currency}</strong>
              {totals.summaries.map((summary) => (
                <div key={summary.vatRate}>
                  {ph("Stawka")}{" "}{summary.vatRate === "zw" ? "zw" : `${summary.vatRate}%`}{ph(": netto")}{" "}{formatMinor(summary.netMinor)} {currency}{ph(", VAT")}{" "}
                  {formatMinor(summary.vatMinor)} {currency}
                </div>
              ))}
            </div>
          )}

          <button
            className="button"
            type="submit"
            disabled={busy !== null || !totals || !organization?.nip}
          >
            {busy === "create" ? "Zapisywanie…" : ph("Zapisz fakturę jako szkic")}
          </button>
        </form>
      )}

      {invoices.length > 0 && (
        <section aria-label={ph("Faktury organizacji")} style={{ marginTop: 28 }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            {ph("Faktury")}</h2>
          <ul className="modules">
            {invoices.map((invoice) => (
              <li key={invoice.id} style={{ alignItems: "flex-start" }}>
                <div>
                  <strong>
                    {invoice.number} · {formatMinor(invoice.grossMinor)} {invoice.currency ?? "PLN"}
                  </strong>
                  <span>
                    {invoice.buyerName}
                    {invoice.buyerNip ? ` · NIP ${invoice.buyerNip}` : ""} ·{" "}
                    {invoice.issueDate}
                    {invoice.ksefNumber
                      ? ` · numer KSeF ${invoice.ksefNumber}`
                      : ""}
                    {invoice.upoDocumentId ? ph("· UPO zapisane w dokumentach") : ""}
                    {invoice.currency && invoice.currency !== "PLN"
                      ? invoice.baseGrossMinor !== null && invoice.baseGrossMinor !== undefined
                        ? ph("· brutto {0} zł, VAT {1} zł (kurs NBP {2} z {3}{4})", formatMinor(invoice.baseGrossMinor), formatMinor(invoice.baseVatMinor ?? 0), invoice.fxRate ?? "—", invoice.fxRateDate ?? "—", invoice.fxTableNo ? `, tabela ${invoice.fxTableNo}` : "")
                        : ph("· brak wyceny PLN (brak kursu NBP)")
                      : ""}
                  </span>
                  {invoice.lastError && (
                    <span style={{ display: "block", marginTop: 6 }}>
                      {invoice.lastError}
                    </span>
                  )}
                  <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                    {(invoice.status === "draft" || invoice.status === "error") && (
                      <button
                        type="button"
                        className="button"
                        disabled={busy !== null}
                        onClick={() => void onInvoiceAction(invoice, "send")}
                      >
                        {busy === `send:${invoice.id}`
                          ? ph("Wysyłanie do KSeF…")
                          : ph("Wyślij do KSeF")}
                      </button>
                    )}
                    {(invoice.status === "sent" ||
                      invoice.status === "sending" ||
                      invoice.status === "needs_reconciliation" ||
                      (invoice.status === "accepted" && !invoice.upoDocumentId)) && (
                      <button
                        type="button"
                        className="button"
                        disabled={busy !== null}
                        onClick={() => void onInvoiceAction(invoice, "refresh")}
                      >
                        {busy === `refresh:${invoice.id}`
                          ? "Sprawdzanie…"
                          : ph("Odśwież status i UPO")}
                      </button>
                    )}
                    {invoice.upoDocumentId && (
                      <Link
                        href="/documents"
                        style={{ color: "var(--accent)", alignSelf: "center" }}
                      >
                        {ph("Zobacz UPO w dokumentach")}</Link>
                    )}
                  </div>
                </div>
                <span className="badge badge-foundation">
                  {STATUS_LABELS[invoice.status] ?? invoice.status}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
