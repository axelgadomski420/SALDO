"use client";

import { ph } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatDate, formatMoneyMinor } from "@/domain/i18n";
import LanguageSwitcher from "../LanguageSwitcher";
import { useT } from "../i18n-client";

interface Organization { id: string; legalName: string; role: string }
interface BillingInvoice {
  stripeInvoiceId: string;
  number: string | null;
  status: string;
  netMinor: number | null;
  vatMinor: number | null;
  grossMinor: number | null;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
  issuedAt: string | null;
}
interface Billing {
  configured: boolean;
  webhookConfigured: boolean;
  enforcementBypassed: boolean;
  trialDays: number;
  trialRequiresPaymentMethod: boolean;
  graceDays: number;
  blikEnabled: boolean;
  plan: {
    name: string;
    netMinor: number;
    vatMinor: number;
    grossMinor: number;
    priceBasis: string;
    priceMinor: number;
    vatNote: string;
  };
  access: {
    state: string;
    writable: boolean;
    trialEnd: string | null;
    graceEnd: string | null;
    reason: string;
  };
  subscription: {
    status: string;
    currentPeriodEnd: string | null;
    trialEnd: string | null;
    cancelAtPeriodEnd: boolean;
    pastDueSince: string | null;
  } | null;
  invoices: BillingInvoice[];
}

const STATUS_LABELS: Record<string, string> = {
  get trialing() { return ph("Okres próbny"); },
  get active() { return ph("Aktywna"); },
  get past_due() { return ph("Zaległa płatność"); },
  get canceled() { return ph("Anulowana"); },
  get incomplete() { return ph("Niedokończona płatność"); },
  get incomplete_expired() { return ph("Wygasła niedokończona płatność"); },
  get unpaid() { return ph("Nieopłacona"); },
  get paused() { return ph("Wstrzymana"); },
  get paid() { return ph("Opłacona"); },
  get payment_failed() { return ph("Płatność nieudana"); },
  get open() { return ph("Otwarta"); },
  get draft() { return ph("Szkic"); },
  get void() { return ph("Unieważniona"); },
  get uncollectible() { return ph("Nieściągalna"); },
};

const STATUS_LABELS_EN: Record<string, string> = {
  get trialing() { return ph("Trial"); }, get active() { return ph("Active"); }, get past_due() { return ph("Past due"); },
  get canceled() { return ph("Canceled"); }, get incomplete() { return ph("Incomplete payment"); },
  get incomplete_expired() { return ph("Expired incomplete payment"); }, get unpaid() { return ph("Unpaid"); },
  get paused() { return ph("Paused"); }, get paid() { return ph("Paid"); }, get payment_failed() { return ph("Payment failed"); },
  get open() { return ph("Open"); }, get draft() { return ph("Draft"); }, get void() { return ph("Void"); }, get uncollectible() { return ph("Uncollectible"); },
};

async function api(path: string, init?: RequestInit) {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : ph("Operacja nie powiodła się."),
    );
  }
  return data;
}

export default function BillingPage() {
  const { locale, t } = useT();
  const zl = (minor: number | null) => minor === null ? "—" : formatMoneyMinor(locale, minor, "PLN");
  const datePl = (value: string | null) => value ? formatDate(locale, value) : "—";
  const statusLabel = (status: string) => (locale === "en-GB" ? STATUS_LABELS_EN : STATUS_LABELS)[status] ?? status;
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [billing, setBilling] = useState<Billing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await api(`/api/billing?organizationId=${orgId}`);
    setBilling(data.billing as Billing);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") === "success") {
      setNotice(
        ph("Wróciłeś z płatności Stripe. Status subskrypcji aktualizuje webhook — odśwież stronę za chwilę, jeśli jeszcze się nie zmienił."),
      );
    } else if (params.get("checkout") === "cancelled") {
      setNotice(ph("Płatność została przerwana. Nic nie zostało pobrane."));
    }
    api("/api/organizations")
      .then(async (data) => {
        const orgs = data.organizations as Organization[];
        setOrganizations(orgs);
        const first = orgs[0]?.id ?? "";
        setOrganizationId(first);
        await load(first);
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  async function run(action: () => Promise<string | null>) {
    setBusy(true);
    setError(null);
    try {
      const message = await action();
      if (message) setNotice(message);
      await load(organizationId);
    } catch (e) {
      setError(e instanceof Error ? e.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  async function redirectTo(path: string) {
    const data = await api(path, {
      method: "POST",
      body: JSON.stringify({ organizationId }),
    });
    if (typeof data.url === "string") {
      window.location.href = data.url;
      return null;
    }
    throw new Error(ph("Stripe nie zwrócił adresu przekierowania."));
  }

  const myRole = organizations.find((o) => o.id === organizationId)?.role;
  const canManage = myRole === "owner" || myRole === "admin";
  const sub = billing?.subscription;

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>
          SALDO
        </Link>
        <nav className="nav-links" aria-label={t("nav.billing")}>
          <Link href="/settings/members">{t("nav.members")}</Link>
          <Link href="/settings/security">{t("nav.security")}</Link>
          <Link href="/">{t("nav.dashboard")}</Link>
          <LanguageSwitcher />
        </nav>
      </header>
      <h1>{t("billing.title")}</h1>
      <p className="lede">{t("billing.lede")}</p>
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <div className="form-ok" role="status">{notice}</div>}
      {organizations.length === 0 && !error && (
        <p className="status-empty">{t("billing.noOrganization")}</p>
      )}
      {organizations.length > 0 && billing && (
        <div className="settings-grid">
          <section className="settings-card">
            <label className="field">
              <span>{t("billing.organization")}</span>
              <select
                value={organizationId}
                onChange={(e) => {
                  setOrganizationId(e.target.value);
                  void load(e.target.value).catch((err: Error) => setError(err.message));
                }}
              >
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>{org.legalName}</option>
                ))}
              </select>
            </label>

            <h2>{billing.plan.name}</h2>
            <p>
              <strong>
                {zl(billing.plan.priceMinor)}{" "}
                {billing.plan.priceBasis === "gross"
                  ? ph("brutto / miesiąc")
                  : t("billing.netMonthly")}
              </strong>
              {" · "}{ph("netto")} {zl(billing.plan.netMinor)}
              {ph("· VAT")}{zl(billing.plan.vatMinor)}
              {" · "}{t("billing.totalGross", { amount: zl(billing.plan.grossMinor) })}
            </p>
            <p>{billing.plan.vatNote}</p>

            {!billing.configured && (
              <div className="form-error" role="alert">
                {ph("Płatności Stripe nie są jeszcze skonfigurowane na serwerze (brak STRIPE_SECRET_KEY). Subskrypcji nie da się aktywować — SALDO nie udaje płatności.")}</div>
            )}
            {billing.configured && !billing.webhookConfigured && (
              <div className="form-error" role="alert">
                {ph("Brak STRIPE_WEBHOOK_SECRET: statusy subskrypcji nie będą się aktualizować po płatności. Skonfiguruj webhook Stripe.")}</div>
            )}
            {billing.enforcementBypassed && (
              <div className="form-error" role="alert">
                {ph("Bramkowanie płatności jest wyłączone (BILLING_ENFORCEMENT=off, tylko poza produkcją).")}</div>
            )}

            <p>
              <strong>{t("billing.accessStatus")}</strong> {billing.access.reason}
            </p>
            {billing.access.trialEnd && (
              <p>{ph("Okres próbny do:")}{" "}{datePl(billing.access.trialEnd)} ({billing.trialDays} {" "}{ph("dni od utworzenia organizacji")}{billing.trialRequiresPaymentMethod ? ph(", karta wymagana przy aktywacji") : ph(", bez karty na start")}).</p>
            )}
            {billing.access.graceEnd && (
              <p>{ph("Okres łaski po nieudanej płatności do:")}{" "}{datePl(billing.access.graceEnd)}.</p>
            )}
            {sub ? (
              <p>
                Subskrypcja: {statusLabel(sub.status)}
                {ph("· bieżący okres do")}{datePl(sub.currentPeriodEnd)}
                {sub.cancelAtPeriodEnd ? ph("· anulowanie na koniec okresu") : ""}
              </p>
            ) : (
              <p>{ph("Brak subskrypcji Stripe dla tej organizacji.")}</p>
            )}
            <p>
              {ph("Po zaległości i okresie łaski (")}{billing.graceDays} {" "}{ph("dni) dostęp jest tylko do odczytu i eksportu danych. Dane nigdy nie są kasowane za brak płatności.")}{billing.blikEnabled ? ph("Dostępna płatność BLIK.") : ""}
            </p>

            {canManage && (
              <div className="member-actions">
                {(!sub || (sub.status !== "active" && sub.status !== "trialing")) && (
                  <button
                    className="button"
                    disabled={busy || !billing.configured}
                    onClick={() => void run(() => redirectTo("/api/billing/checkout"))}
                  >
                    {t("billing.activate")}
                  </button>
                )}
                {sub && (
                  <button
                    className="button-secondary"
                    disabled={busy || !billing.configured}
                    onClick={() => void run(() => redirectTo("/api/billing/portal"))}
                  >
                    {t("billing.portal")}
                  </button>
                )}
                {sub && !sub.cancelAtPeriodEnd && sub.status !== "canceled" && (
                  <button
                    className="button-danger"
                    disabled={busy}
                    onClick={() => void run(async () => {
                      await api("/api/billing/cancel", {
                        method: "POST",
                        body: JSON.stringify({ organizationId }),
                      });
                      return ph("Anulowanie zaplanowane na koniec bieżącego okresu.");
                    })}
                  >
                    {t("billing.cancel")}
                  </button>
                )}
                {sub?.cancelAtPeriodEnd && (
                  <button
                    className="button-secondary"
                    disabled={busy}
                    onClick={() => void run(async () => {
                      await api("/api/billing/reactivate", {
                        method: "POST",
                        body: JSON.stringify({ organizationId }),
                      });
                      return ph("Anulowanie cofnięte — subskrypcja trwa dalej.");
                    })}
                  >
                    {t("billing.undoCancel")}
                  </button>
                )}
              </div>
            )}
          </section>

          <section className="settings-card" aria-labelledby="billing-invoices">
            <h2 id="billing-invoices">{t("billing.invoices")}</h2>
            {billing.invoices.length === 0 ? (
              <p className="status-empty">{t("billing.noInvoices")}</p>
            ) : (
              <ul className="member-list">
                {billing.invoices.map((invoice) => (
                  <li key={invoice.stripeInvoiceId}>
                    <div>
                      <strong>{invoice.number ?? invoice.stripeInvoiceId}</strong>
                      <span>
                        {statusLabel(invoice.status)}
                        {" · "}{datePl(invoice.issuedAt)}
                        {ph("· netto")}{zl(invoice.netMinor)}
                        {ph("· VAT")}{zl(invoice.vatMinor)}
                        {ph("· brutto")}{zl(invoice.grossMinor)}
                      </span>
                    </div>
                    <div className="member-actions">
                      {invoice.hostedInvoiceUrl && (
                        <a href={invoice.hostedInvoiceUrl} target="_blank" rel="noreferrer">
                          {t("billing.invoice")}
                        </a>
                      )}
                      {invoice.invoicePdfUrl && (
                        <a href={invoice.invoicePdfUrl} target="_blank" rel="noreferrer">
                          PDF
                        </a>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
