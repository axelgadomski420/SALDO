"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import ShowMore from "@/app/ShowMore";
import VirtualList from "@/app/VirtualList";
import { dueDateFromTerm } from "@/domain/simplicity";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  computeCorrection,
  computeInvoice,
  formatMinor,
  formatQuantityMilli,
  parsePlnToMinor,
  parseQuantityMilli,
  type InvoiceLineInput,
  type VatRate,
} from "@/domain/invoices";

interface Organization {
  id: string;
  legalName: string;
  nip: string | null;
  role: string;
}

interface InvoiceLine {
  name: string;
  unit: string | null;
  quantityMilli: number;
  unitNetMinor: number;
  vatRate: VatRate;
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
}

interface Invoice {
  id: string;
  number: string;
  buyerName: string;
  buyerNip: string | null;
  buyerAddressLine1?: string | null;
  issueDate: string;
  paymentDueDate?: string | null;
  netMinor?: number;
  vatMinor?: number;
  grossMinor: number;
  documentType?: string;
  correctionDirection?: string | null;
  correctionPath?: string | null;
  correctionReason?: string | null;
  correctedNumber?: string | null;
  correctedKsefNumber?: string | null;
  vatSettlementDate?: string | null;
  buyerConfirmationDate?: string | null;
  lines?: InvoiceLine[];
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
  productId: string;
}

interface ProductOption {
  id: string;
  sku: string;
  name: string;
  unit: string;
  vatRate: VatRate;
  salePriceNetMinor: number;
  gtuCode: string | null;
  stockQuantityMilli: number;
  active: boolean;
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
  get issued_offline() { return ph("Wystawiona poza KSeF (korekta offline)"); },
};

interface PurchaseCorrection {
  documentId: string;
  sellerName: string | null;
  sellerNip: string | null;
  invoiceNumber: string | null;
  issueDate: string | null;
  grossMinor: number | null;
  vatMinor: number | null;
  currency: string | null;
  correctionReason: string | null;
  correctedInvoiceNumber: string | null;
  linked: boolean;
  reviewStatus: string;
  receivedDate: string | null;
  vatSettlementDate: string | null;
  evidenceId: string | null;
  ksefNumber: string | null;
}

function parseQuantityOrZero(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === "0" || trimmed === "0,0" || trimmed === "0.0") return 0;
  return parseQuantityMilli(trimmed) ?? -1;
}
function parsePriceOrZero(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === "0" || trimmed === "0,00" || trimmed === "0.00") return 0;
  return parsePlnToMinor(trimmed) ?? -1;
}

const emptyLine = (): LineDraft => ({
  name: "",
  unit: "szt.",
  quantity: "1",
  unitNet: "",
  vatRate: "23",
  productId: "",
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
  const [buyerGus, setBuyerGus] = useState<{
    name: string | null; address: string | null;
    postalCode: string | null; city: string | null;
    environment: string;
  } | null>(null);

  async function fetchBuyerFromGus() {
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/crm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId, action: "gus-fetch", nip: buyerNip,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        fetch?: {
          status: string; error: string | null; environment: string;
          profile: {
            name: string | null; address: string | null;
            postalCode: string | null; city: string | null;
          } | null;
        };
      };
      if (!response.ok || !data.fetch) {
        throw new Error(data.error ?? ph("Pobranie z GUS nieudane."));
      }
      if (data.fetch.status !== "found" || !data.fetch.profile) {
        setBuyerGus(null);
        setError(
          data.fetch.error ?? ph("GUS BIR nie znalazł podmiotu dla tego NIP."),
        );
        return;
      }
      setBuyerGus({
        name: data.fetch.profile.name,
        address: data.fetch.profile.address,
        postalCode: data.fetch.profile.postalCode,
        city: data.fetch.profile.city,
        environment: data.fetch.environment,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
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
  const [products, setProducts] = useState<ProductOption[]>([]);

  // Correction form state
  const [correctionFor, setCorrectionFor] = useState<Invoice | null>(null);
  const [chain, setChain] = useState<{ root: Invoice; corrections: Invoice[] } | null>(null);
  const [beforeLines, setBeforeLines] = useState<InvoiceLineInput[]>([]);
  const [afterLines, setAfterLines] = useState<LineDraft[]>([]);
  const [correctionReason, setCorrectionReason] = useState("");
  const [correctionType, setCorrectionType] = useState("2");
  const [correctionIssueDate, setCorrectionIssueDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [causeDate, setCauseDate] = useState("");
  const [correctedBuyerName, setCorrectedBuyerName] = useState("");
  const [purchaseCorrections, setPurchaseCorrections] = useState<PurchaseCorrection[]>([]);
  const [receivedDates, setReceivedDates] = useState<Record<string, string>>({});
  const [confirmationDates, setConfirmationDates] = useState<Record<string, string>>({});

  const organization = organizations.find((org) => org.id === organizationId);

  // Autofill (PRZEGLĄD UPRASZCZAJĄCY): po wpisaniu NIP nabywcy formularz
  // sam podpowiada termin płatności i walutę z karty CRM / historii
  // faktur oraz adres sprzedawcy z danych organizacji. Każda wartość
  // ma widoczne źródło i pozostaje edytowalna; pola dotknięte ręcznie
  // przez użytkownika nie są nadpisywane.
  const dueTouchedRef = useRef(false);
  const currencyTouchedRef = useRef(false);
  const [autoHints, setAutoHints] = useState<{
    due?: string;
    currency?: string;
    seller?: string;
  }>({});

  useEffect(() => {
    const nip = buyerNip.replace(/[\s-]/g, "");
    if (!organizationId || !/^\d{10}$/.test(nip)) return;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(
            `/api/invoices/defaults?organizationId=${encodeURIComponent(organizationId)}&buyerNip=${encodeURIComponent(nip)}`,
          );
          if (!response.ok) return;
          const data = (await response.json().catch(() => ({}))) as {
            defaults?: {
              suggestion: {
                paymentTermDays: number | null;
                paymentTermSource: "crm" | "history" | null;
                currency: string | null;
                termSampleCount: number;
                currencySampleCount: number;
              };
              sellerAddress: { line1: string | null; line2: string | null } | null;
            };
          };
          const defaults = data.defaults;
          if (!defaults) return;
          const hints: { due?: string; currency?: string; seller?: string } = {};
          const { suggestion } = defaults;
          if (suggestion.paymentTermDays !== null && !dueTouchedRef.current) {
            const due = dueDateFromTerm(issueDate, suggestion.paymentTermDays);
            if (due) {
              setPaymentDueDate(due);
              hints.due =
                suggestion.paymentTermSource === "crm"
                  ? ph("Termin z karty kontrahenta w CRM ({0} dni) — możesz zmienić.", suggestion.paymentTermDays)
                  : ph("Termin z historii kontrahenta ({0} dni, mediana z {1} faktur) — możesz zmienić.", suggestion.paymentTermDays, suggestion.termSampleCount);
            }
          }
          if (suggestion.currency && !currencyTouchedRef.current) {
            setCurrency(suggestion.currency);
            hints.currency = ph(
              "Waluta z historii kontrahenta ({0} z {1} faktur) — możesz zmienić.",
              suggestion.currency,
              suggestion.currencySampleCount,
            );
          }
          if (defaults.sellerAddress) {
            setSellerAddressLine1((current) => current || (defaults.sellerAddress?.line1 ?? ""));
            setSellerAddressLine2((current) => current || (defaults.sellerAddress?.line2 ?? ""));
            hints.seller = ph("Adres sprzedawcy z danych organizacji — możesz zmienić.");
          }
          setAutoHints(hints);
        } catch {
          /* podpowiedzi są wygodą — ich brak nie blokuje formularza */
        }
      })();
    }, 400);
    return () => clearTimeout(timer);
    // issueDate celowo poza zależnościami: termin przelicza się przy
    // zmianie NIP, a nie przy każdej zmianie daty wystawienia.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buyerNip, organizationId]);

  const thisMonth = new Date().toISOString().slice(0, 7);
  const summary = useMemo(() => {
    const monthInvoices = invoices.filter((invoice) =>
      invoice.issueDate.startsWith(thisMonth),
    );
    return {
      drafts: invoices.filter((invoice) => invoice.status === "draft").length,
      monthCount: monthInvoices.length,
      monthGrossMinor: monthInvoices.reduce(
        (sum, invoice) => sum + invoice.grossMinor,
        0,
      ),
    };
  }, [invoices, thisMonth]);

  const parsedLines = useMemo(
    () =>
      lines.map((line) => ({
        name: line.name.trim(),
        unit: line.unit.trim() || null,
        quantityMilli: parseQuantityMilli(line.quantity) ?? 0,
        unitNetMinor: parsePlnToMinor(line.unitNet) ?? 0,
        vatRate: line.vatRate,
        productId: line.productId || null,
        gtuCode:
          products.find((product) => product.id === line.productId)
            ?.gtuCode ?? null,
      })),
    [lines, products],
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
      const invResponse = await fetch(
        `/api/inventory?organizationId=${encodeURIComponent(orgId)}`,
      );
      if (invResponse.ok) {
        const invData = (await invResponse.json().catch(() => ({}))) as {
          products?: ProductOption[];
        };
        setProducts((invData.products ?? []).filter((product) => product.active));
      }
      const pcResponse = await fetch(
        `/api/tax/purchase-corrections?organizationId=${encodeURIComponent(orgId)}`,
      );
      if (pcResponse.ok) {
        const pcData = (await pcResponse.json().catch(() => ({}))) as {
          corrections?: PurchaseCorrection[];
        };
        setPurchaseCorrections(pcData.corrections ?? []);
      }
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
      dueTouchedRef.current = false;
      currencyTouchedRef.current = false;
      setAutoHints({});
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

  async function openCorrection(invoice: Invoice) {
    setBusy(`chain:${invoice.id}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/invoices/${invoice.id}/chain?organizationId=${encodeURIComponent(organizationId)}`,
      );
      const data = (await response.json().catch(() => ({}))) as {
        chain?: { root: Invoice; corrections: Invoice[] };
        error?: string;
      };
      if (!response.ok || !data.chain) {
        setError(data.error ?? ph("Nie udało się pobrać łańcucha korekt."));
        return;
      }
      setChain(data.chain);
      const effective = data.chain.corrections.filter((c) =>
        ["accepted", "issued_offline", "imported"].includes(c.status),
      );
      const before = effective[effective.length - 1] ?? data.chain.root;
      const beforeInputs: InvoiceLineInput[] = (before.lines ?? []).map((line) => ({
        name: line.name,
        unit: line.unit,
        quantityMilli: line.quantityMilli,
        unitNetMinor: line.unitNetMinor,
        vatRate: line.vatRate,
      }));
      setBeforeLines(beforeInputs);
      setAfterLines(
        beforeInputs.map((line) => ({
          name: line.name,
          unit: line.unit ?? "",
          quantity: formatQuantityMilli(line.quantityMilli),
          unitNet: formatMinor(line.unitNetMinor),
          vatRate: line.vatRate as VatRate,
          productId: "",
        })),
      );
      setCorrectedBuyerName(before.buyerName);
      setCorrectionFor(data.chain.root);
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO."));
    } finally {
      setBusy(null);
    }
  }

  const parsedAfterLines = useMemo(
    () =>
      afterLines.map((line) => ({
        name: line.name.trim(),
        unit: line.unit.trim() || null,
        quantityMilli: parseQuantityOrZero(line.quantity),
        unitNetMinor: parsePriceOrZero(line.unitNet),
        vatRate: line.vatRate,
      })),
    [afterLines],
  );
  const correctionPreview = useMemo(() => {
    if (!correctionFor || beforeLines.length === 0) return null;
    if (parsedAfterLines.some((l) => l.quantityMilli < 0 || l.unitNetMinor < 0 || !l.name)) {
      return null;
    }
    return computeCorrection(beforeLines, parsedAfterLines);
  }, [correctionFor, beforeLines, parsedAfterLines]);

  async function onCreateCorrection(event: FormEvent) {
    event.preventDefault();
    if (!correctionFor || !correctionPreview) return;
    setBusy("correction");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/invoices/${correctionFor.id}/correction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          reason: correctionReason,
          typKorekty: Number(correctionType),
          issueDate: correctionIssueDate,
          causeDate: causeDate || null,
          afterLines: parsedAfterLines,
          correctedBuyerName:
            correctedBuyerName.trim() && correctedBuyerName.trim() !== correctionFor.buyerName
              ? correctedBuyerName.trim()
              : null,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        invoice?: Invoice;
        chain?: { root: Invoice; corrections: Invoice[] };
        error?: string;
      };
      if (!response.ok || !data.invoice) {
        setError(data.error ?? ph("Nie udało się utworzyć korekty."));
        return;
      }
      setNotice(
        ph(
          "Korekta {0} zapisana jako szkic (różnica brutto {1} {2}). {3}",
          data.invoice.number,
          formatMinor(data.invoice.grossMinor),
          data.invoice.currency ?? "PLN",
          data.invoice.correctionPath === "offline"
            ? ph("Ścieżka poza KSeF — wystaw ją przyciskiem przy korekcie.")
            : ph("Wyślij ją do KSeF przyciskiem przy korekcie."),
        ),
      );
      if (data.chain) setChain(data.chain);
      setCorrectionFor(null);
      setCorrectionReason("");
      await loadInvoices(organizationId);
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO. Spróbuj ponownie."));
    } finally {
      setBusy(null);
    }
  }

  async function onCorrectionAction(
    invoice: Invoice,
    action: "issue-offline" | "confirm-receipt",
  ) {
    setBusy(`${action}:${invoice.id}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/invoices/${invoice.id}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          confirmationDate: confirmationDates[invoice.id] ?? "",
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        invoice?: Invoice;
        error?: string;
      };
      if (!response.ok || !data.invoice) {
        setError(data.error ?? ph("Operacja nie powiodła się."));
      } else {
        setNotice(
          ph("Korekta {0}: {1}.", data.invoice.number, STATUS_LABELS[data.invoice.status] ?? data.invoice.status),
        );
      }
      await loadInvoices(organizationId);
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO."));
    } finally {
      setBusy(null);
    }
  }

  async function onPurchaseCorrection(
    correction: PurchaseCorrection,
    action: "confirm" | "reject",
  ) {
    setBusy(`pc:${correction.documentId}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/tax/purchase-corrections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          documentId: correction.documentId,
          action,
          receivedDate:
            receivedDates[correction.documentId] ?? correction.receivedDate ?? null,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        correction?: PurchaseCorrection;
        error?: string;
      };
      if (!response.ok || !data.correction) {
        setError(data.error ?? ph("Operacja nie powiodła się."));
      } else {
        setNotice(
          action === "confirm"
            ? ph("Korekta zakupowa {0} potwierdzona — VAT naliczony rozliczy się w okresie {1}.", data.correction.invoiceNumber ?? "", (data.correction.vatSettlementDate ?? "").slice(0, 7))
            : ph("Korekta zakupowa {0} odrzucona.", data.correction.invoiceNumber ?? ""),
        );
      }
      await loadInvoices(organizationId);
    } catch {
      setError(ph("Brak połączenia z serwerem SALDO."));
    } finally {
      setBusy(null);
    }
  }

  function updateAfterLine(index: number, patch: Partial<LineDraft>) {
    setAfterLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
  }

  function updateLine(index: number, patch: Partial<LineDraft>) {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    );
  }

  return (
    <main id="main" tabIndex={-1} className="auth-shell" style={{ maxWidth: 860 }}>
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
      <HelpLink taskId="create-invoice" />
      <p className="lede">
        {ph("Wystawiasz fakturę, a SALDO wysyła ją do KSeF i pilnuje potwierdzenia. Formularz wypełnia się sam tym, co SALDO już wie o Tobie i kontrahencie.")}</p>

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

      {organizations.length > 0 && invoices.length > 0 && (
        <section aria-label={ph("Podsumowanie faktur")} className="card" style={{ marginTop: 24 }}>
          <p style={{ margin: 0 }}>
            <strong>{ph("Szkice do wysłania: {0}", summary.drafts)}</strong>
            {" · "}{ph("Faktury w tym miesiącu: {0}", summary.monthCount)}
            {" · "}{ph("Razem brutto: {0} zł", formatMinor(summary.monthGrossMinor))}
          </p>
        </section>
      )}

      {organizations.length > 0 && (
        <ShowMore
          prefKey="invoices.create-form"
          organizationId={organizationId}
          label={ph("Wystaw fakturę")}
        >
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
          {autoHints.seller && (
            <p className="status-empty">{autoHints.seller}</p>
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
          <div>
            <button
              type="button"
              disabled={!buyerNip || !organizationId}
              onClick={() => void fetchBuyerFromGus()}
            >
              {ph("Pobierz nabywcę z GUS po NIP")}
            </button>
            {buyerGus && (
              <p>
                {ph("Dane z rejestru GUS REGON")}
                {buyerGus.environment === "test" &&
                  ` · ${ph("środowisko testowe GUS (dane archiwalne)")}`}
                {`: ${buyerGus.name ?? "—"}`}
                {buyerGus.address ? `, ${buyerGus.address}` : ""}
                <button
                  type="button"
                  onClick={() => {
                    if (buyerGus.name) setBuyerName(buyerGus.name);
                    if (buyerGus.address) setBuyerAddressLine1(buyerGus.address);
                    const line2 = [buyerGus.postalCode, buyerGus.city]
                      .filter(Boolean).join(" ");
                    if (line2) setBuyerAddressLine2(line2);
                    setBuyerGus(null);
                  }}
                >
                  {ph("Wypełnij formularz danymi z GUS")}
                </button>
              </p>
            )}
          </div>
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
            <select
              value={currency}
              onChange={(e) => {
                currencyTouchedRef.current = true;
                setCurrency(e.target.value);
              }}
            >
              <option value="PLN">PLN</option>
              <option value="EUR">EUR</option>
              <option value="USD">USD</option>
            </select>
          </label>
          {autoHints.currency && (
            <p className="status-empty">{autoHints.currency}</p>
          )}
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
              onChange={(e) => {
                dueTouchedRef.current = true;
                setPaymentDueDate(e.target.value);
              }}
            />
          </label>
          {autoHints.due && (
            <p className="status-empty">{autoHints.due}</p>
          )}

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
              {products.length > 0 && (
                <label className="field">
                  <span>{ph("Produkt z magazynu (opcjonalnie — WZ i koszt własny)")}</span>
                  <select
                    value={line.productId}
                    onChange={(e) => {
                      const product = products.find(
                        (item) => item.id === e.target.value,
                      );
                      updateLine(
                        index,
                        product
                          ? {
                              productId: product.id,
                              name: product.name,
                              unit: product.unit,
                              unitNet: formatMinor(product.salePriceNetMinor),
                              vatRate: product.vatRate,
                            }
                          : { productId: "" },
                      );
                    }}
                  >
                    <option value="">{ph("— bez produktu (usługa / pozycja ręczna) —")}</option>
                    {products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.sku} · {product.name} · {ph("stan")}{" "}
                        {formatQuantityMilli(product.stockQuantityMilli)}{" "}
                        {product.unit}
                      </option>
                    ))}
                  </select>
                </label>
              )}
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
        </ShowMore>
      )}

      {invoices.length > 0 && (
        <section aria-label={ph("Faktury organizacji")} style={{ marginTop: 28 }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            {ph("Faktury")}</h2>
          <VirtualList
            items={invoices}
            className="modules lumen-sheets"
            getKey={(invoice) => invoice.id}
            estimatedRowHeight={190}
            ariaLabel={ph("Faktury organizacji")}
            renderItem={(invoice) => (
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
                  {invoice.documentType === "correction" && (
                    <span style={{ display: "block", marginTop: 6 }}>
                      {ph("Korekta do {0}", invoice.correctedNumber ?? "")}
                      {invoice.correctedKsefNumber
                        ? ph(" · numer KSeF oryginału {0}", invoice.correctedKsefNumber)
                        : ph(" · oryginał poza KSeF")}
                      {invoice.correctionDirection
                        ? ` · ${invoice.correctionDirection.replace("_", " ")}`
                        : ""}
                      {invoice.correctionPath === "offline"
                        ? ph(" · ścieżka poza KSeF")
                        : ph(" · ścieżka KSeF")}
                      {invoice.vatSettlementDate
                        ? ph(" · rozliczenie VAT: {0}", invoice.vatSettlementDate)
                        : ph(" · rozliczenie VAT po potwierdzeniu odbioru")}
                      {invoice.correctionReason
                        ? ph(" · przyczyna: {0}", invoice.correctionReason)
                        : ""}
                    </span>
                  )}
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
                    {(invoice.status === "accepted" || invoice.status === "imported") && (
                      <button
                        type="button"
                        className="button"
                        disabled={busy !== null}
                        onClick={() => void openCorrection(invoice)}
                      >
                        {ph("Wystaw korektę")}
                      </button>
                    )}
                    {invoice.documentType === "correction" &&
                      invoice.correctionPath === "offline" &&
                      invoice.status === "draft" && (
                        <button
                          type="button"
                          className="button"
                          disabled={busy !== null}
                          onClick={() => void onCorrectionAction(invoice, "issue-offline")}
                        >
                          {ph("Wystaw poza KSeF")}
                        </button>
                      )}
                    {invoice.documentType === "correction" &&
                      invoice.correctionPath === "offline" &&
                      invoice.status === "issued_offline" &&
                      !invoice.buyerConfirmationDate && (
                        <>
                          <input
                            type="date"
                            aria-label={ph("Data potwierdzenia odbioru przez nabywcę")}
                            value={confirmationDates[invoice.id] ?? ""}
                            onChange={(e) =>
                              setConfirmationDates((current) => ({
                                ...current,
                                [invoice.id]: e.target.value,
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="button"
                            disabled={busy !== null || !confirmationDates[invoice.id]}
                            onClick={() => void onCorrectionAction(invoice, "confirm-receipt")}
                          >
                            {ph("Zapisz potwierdzenie odbioru")}
                          </button>
                        </>
                      )}
                    <a
                      href={`/api/invoices/${invoice.id}/xml?organizationId=${encodeURIComponent(organizationId)}`}
                      style={{ color: "var(--accent)", alignSelf: "center" }}
                    >
                      {ph("Pobierz XML FA(3)")}
                    </a>
                    {invoice.upoDocumentId && (
                      <Link
                        href="/documents"
                        style={{ color: "var(--accent)", alignSelf: "center" }}
                      >
                        {ph("Zobacz UPO w dokumentach")}</Link>
                    )}
                  </div>
                </div>
                {invoice.upoDocumentId ? (
                  <span
                    className="lumen-seal"
                    role="img"
                    aria-label={ph("Dowód potwierdzony")}
                  >
                    ✓
                  </span>
                ) : null}
                <span className="badge badge-foundation">
                  {STATUS_LABELS[invoice.status] ?? invoice.status}
                </span>
              </li>
            )}
          />
        </section>
      )}
      {chain && (
        <ShowMore
          prefKey="invoices.corrections-chain"
          organizationId={organizationId}
          label={ph("Łańcuch korekt")}
        >
        <section aria-label={ph("Łańcuch korekt")} style={{ marginTop: 28 }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            {ph("Łańcuch korekt: {0}", chain.root.number)}
          </h2>
          {chain.corrections.length === 0 ? (
            <p className="status-empty">{ph("Brak korekt do tej faktury.")}</p>
          ) : (
            <ul className="modules">
              {chain.corrections.map((correction) => (
                <li key={correction.id} style={{ alignItems: "flex-start" }}>
                  <div>
                    <strong>
                      {correction.number} · {formatMinor(correction.grossMinor)}{" "}
                      {correction.currency ?? "PLN"}
                    </strong>
                    <span>
                      {correction.issueDate}
                      {correction.correctionReason
                        ? ph(" · przyczyna: {0}", correction.correctionReason)
                        : ""}
                      {correction.vatSettlementDate
                        ? ph(" · rozliczenie VAT: {0}", correction.vatSettlementDate)
                        : ""}
                      {correction.ksefNumber
                        ? ` · numer KSeF ${correction.ksefNumber}`
                        : ""}
                    </span>
                  </div>
                  <span className="badge badge-foundation">
                    {STATUS_LABELS[correction.status] ?? correction.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        </ShowMore>
      )}

      {correctionFor && (
        <form className="card" onSubmit={onCreateCorrection} style={{ marginTop: 28 }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            {ph("Nowa korekta do faktury {0}", correctionFor.number)}
          </h2>
          <p className="status-empty">
            {correctionFor.ksefNumber
              ? ph("Faktura pierwotna jest w KSeF — korekta KOR pójdzie do KSeF z numerem oryginału. Kwoty korekty to różnice ze znakiem (P_13/P_14/P_15), nie stan po korekcie.")
              : ph("Faktura pierwotna nie ma numeru KSeF — korekta zostanie jawnie oznaczona jako ścieżka poza KSeF. Przy korekcie in minus obniżenie VAT rozliczy się dopiero po potwierdzeniu odbioru przez nabywcę.")}
          </p>
          <label className="field">
            <span>{ph("Przyczyna korekty (PrzyczynaKorekty)")}</span>
            <input
              value={correctionReason}
              onChange={(e) => setCorrectionReason(e.target.value)}
              placeholder={ph("np. zwrot towaru, błędna cena, opust")}
              required
            />
          </label>
          <label className="field">
            <span>{ph("Data wystawienia korekty")}</span>
            <input
              type="date"
              value={correctionIssueDate}
              onChange={(e) => setCorrectionIssueDate(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>{ph("TypKorekty (skutek w ewidencji VAT)")}</span>
            <select value={correctionType} onChange={(e) => setCorrectionType(e.target.value)}>
              <option value="1">{ph("1 — w dacie faktury pierwotnej (in plus z przyczyny pierwotnej)")}</option>
              <option value="2">{ph("2 — w dacie wystawienia korekty (in minus przez KSeF)")}</option>
              <option value="3">{ph("3 — inna data przyczyny (podaj poniżej)")}</option>
            </select>
          </label>
          {correctionType === "3" && (
            <label className="field">
              <span>{ph("Data zaistnienia przyczyny korekty")}</span>
              <input type="date" value={causeDate} onChange={(e) => setCauseDate(e.target.value)} />
            </label>
          )}
          <label className="field">
            <span>{ph("Nazwa nabywcy po korekcie (korekta danych, bez zmiany NIP)")}</span>
            <input value={correctedBuyerName} onChange={(e) => setCorrectedBuyerName(e.target.value)} />
          </label>
          <h3 className="section-title">{ph("Pozycje po korekcie (0 = pozycja usunięta / korekta do zera)")}</h3>
          {afterLines.map((line, index) => (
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
              <span className="status-empty">
                {ph("Przed: {0} × {1} zł netto, VAT {2}", beforeLines[index] ? formatQuantityMilli(beforeLines[index].quantityMilli) : "—", beforeLines[index] ? formatMinor(beforeLines[index].unitNetMinor) : "—", beforeLines[index]?.vatRate ?? "—")}
              </span>
              {products.length > 0 && (
                <label className="field">
                  <span>{ph("Produkt z magazynu (opcjonalnie — WZ i koszt własny)")}</span>
                  <select
                    value={line.productId}
                    onChange={(e) => {
                      const product = products.find(
                        (item) => item.id === e.target.value,
                      );
                      updateLine(
                        index,
                        product
                          ? {
                              productId: product.id,
                              name: product.name,
                              unit: product.unit,
                              unitNet: formatMinor(product.salePriceNetMinor),
                              vatRate: product.vatRate,
                            }
                          : { productId: "" },
                      );
                    }}
                  >
                    <option value="">{ph("— bez produktu (usługa / pozycja ręczna) —")}</option>
                    {products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.sku} · {product.name} · {ph("stan")}{" "}
                        {formatQuantityMilli(product.stockQuantityMilli)}{" "}
                        {product.unit}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="field">
                <span>{ph("Nazwa towaru lub usługi")}</span>
                <input value={line.name} onChange={(e) => updateAfterLine(index, { name: e.target.value })} required />
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 10 }}>
                <label className="field">
                  <span>{ph("Jednostka")}</span>
                  <input value={line.unit} onChange={(e) => updateAfterLine(index, { unit: e.target.value })} />
                </label>
                <label className="field">
                  <span>{ph("Ilość po korekcie")}</span>
                  <input value={line.quantity} onChange={(e) => updateAfterLine(index, { quantity: e.target.value })} inputMode="decimal" required />
                </label>
                <label className="field">
                  <span>{ph("Cena netto po korekcie")}</span>
                  <input value={line.unitNet} onChange={(e) => updateAfterLine(index, { unitNet: e.target.value })} inputMode="decimal" required />
                </label>
                <label className="field">
                  <span>{ph("Stawka VAT")}</span>
                  <select value={line.vatRate} onChange={(e) => updateAfterLine(index, { vatRate: e.target.value as VatRate })}>
                    <option value="23">23%</option>
                    <option value="8">8%</option>
                    <option value="5">5%</option>
                    <option value="0">{ph("0% (krajowa)")}</option>
                    <option value="zw">{ph("zw (zwolniona)")}</option>
                  </select>
                </label>
              </div>
            </div>
          ))}
          <button
            type="button"
            className="button"
            style={{ background: "transparent", color: "var(--text)", border: "1px solid var(--panel-border)" }}
            onClick={() => setAfterLines((current) => [...current, emptyLine()])}
          >
            {ph("Dodaj pozycję po korekcie")}
          </button>
          {correctionPreview && (
            <div className="form-ok" role="status">
              {ph("Przed: netto {0}, VAT {1}, brutto {2}. Po: netto {3}, VAT {4}, brutto {5}. Różnica (P_15): {6}.", formatMinor(correctionPreview.before.netMinor), formatMinor(correctionPreview.before.vatMinor), formatMinor(correctionPreview.before.grossMinor), formatMinor(correctionPreview.after.netMinor), formatMinor(correctionPreview.after.vatMinor), formatMinor(correctionPreview.after.grossMinor), formatMinor(correctionPreview.grossMinor))}
              {correctionPreview.summaries.map((summary) => (
                <div key={summary.vatRate}>
                  {ph("Stawka {0}: różnica netto {1}, VAT {2}", summary.vatRate, formatMinor(summary.netMinor), formatMinor(summary.vatMinor))}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="button" type="submit" disabled={busy !== null || !correctionPreview}>
              {busy === "correction" ? ph("Zapisywanie korekty…") : ph("Zapisz korektę jako szkic")}
            </button>
            <button
              type="button"
              className="button"
              style={{ background: "transparent", color: "var(--text)", border: "1px solid var(--panel-border)" }}
              onClick={() => setCorrectionFor(null)}
            >
              {ph("Anuluj korektę")}
            </button>
          </div>
        </form>
      )}

      {purchaseCorrections.length > 0 && (
        <section aria-label={ph("Korekty zakupowe")} style={{ marginTop: 28 }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            {ph("Korekty zakupowe (od dostawców)")}
          </h2>
          <p className="status-empty">
            {ph("Korekta zakupowa czeka na potwierdzenie — dopiero po nim zmienia VAT naliczony, w okresie otrzymania (art. 86 ust. 19a). Dla KSeF datą otrzymania jest dzień nadania numeru KSeF.")}
          </p>
          <ul className="modules">
            {purchaseCorrections.map((correction) => (
              <li key={correction.documentId} style={{ alignItems: "flex-start" }}>
                <div>
                  <strong>
                    {correction.invoiceNumber ?? correction.evidenceId} ·{" "}
                    {formatMinor(correction.grossMinor ?? 0)} {correction.currency ?? "PLN"}
                  </strong>
                  <span>
                    {correction.sellerName ?? ""}
                    {correction.sellerNip ? ` · NIP ${correction.sellerNip}` : ""}
                    {correction.correctedInvoiceNumber
                      ? ph(" · do faktury {0}", correction.correctedInvoiceNumber)
                      : ""}
                    {correction.linked
                      ? ph(" · powiązana z oryginałem")
                      : ph(" · BRAK oryginału w SALDO")}
                    {correction.correctionReason
                      ? ph(" · przyczyna: {0}", correction.correctionReason)
                      : ""}
                    {correction.vatSettlementDate
                      ? ph(" · rozliczenie VAT: {0}", correction.vatSettlementDate)
                      : ""}
                  </span>
                  {correction.reviewStatus === "pending" && (
                    <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                      <input
                        type="date"
                        aria-label={ph("Data otrzymania korekty")}
                        value={receivedDates[correction.documentId] ?? correction.receivedDate ?? ""}
                        onChange={(e) =>
                          setReceivedDates((current) => ({
                            ...current,
                            [correction.documentId]: e.target.value,
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="button"
                        disabled={busy !== null}
                        onClick={() => void onPurchaseCorrection(correction, "confirm")}
                      >
                        {ph("Potwierdź korektę zakupową")}
                      </button>
                      <button
                        type="button"
                        className="button"
                        style={{ background: "transparent", color: "var(--text)", border: "1px solid var(--panel-border)" }}
                        disabled={busy !== null}
                        onClick={() => void onPurchaseCorrection(correction, "reject")}
                      >
                        {ph("Odrzuć")}
                      </button>
                    </div>
                  )}
                </div>
                <span className="badge badge-foundation">
                  {correction.reviewStatus === "pending"
                    ? ph("Oczekuje potwierdzenia")
                    : correction.reviewStatus === "confirmed"
                      ? ph("Potwierdzona")
                      : ph("Odrzucona")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
