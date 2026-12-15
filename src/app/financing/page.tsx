"use client";

import { ph } from "@/app/i18n-client";
import HelpLink from "@/app/HelpLink";
import { useCallback, useEffect, useState } from "react";
import { formatMoney, money } from "@/domain/money";

interface Organization { id: string; legalName: string; kind: string }
interface Receivable {
  invoiceId: string; number: string; buyerName: string;
  grossMinor: number; openMinor: number; dueDate: string;
  daysToDue: number; overdueDays: number;
}
interface TariffSource { name: string; url: string; verifiedAt: string }
interface FactoringOffer {
  providerId: string; providerName: string; productName: string;
  status: string; statusNote: string | null;
  advanceMinor: number | null; advanceAssumedFull: boolean; costMinor: number | null;
  payoutMinor: number | null; declaredPayout: string;
  costBreakdown: { label: string; minor: number }[];
  conditions: { label: string; severity: string; met: boolean }[];
  redirectUrl: string; source: TariffSource;
}
interface LoanOffer {
  providerId: string; providerName: string; productName: string;
  status: string; statusNote: string | null;
  totalCostMinor: number | null; totalRepaymentMinor: number | null;
  schedule: { month: number; principalMinor: number; feeMinor: number; paymentMinor: number; balanceAfterMinor: number }[];
  redirectUrl: string; source: TariffSource;
}
interface InsuranceProduct {
  id: string; name: string; scope: string;
  relevantProfiles: string[];
  providers: { name: string; url: string }[];
}
interface Overview {
  receivables: Receivable[];
  suggestion: { suggested: boolean; reason: string | null };
  insuranceProducts: InsuranceProduct[];
  insuranceComparisonPortal: { name: string; url: string };
  legalNote: string;
  insuranceLegalNote: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

const zl = (minor: number) => formatMoney(money(minor, "PLN"));

export default function FinancingPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [orgKind, setOrgKind] = useState("");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const [invoiceId, setInvoiceId] = useState("");
  const [manualAmount, setManualAmount] = useState("");
  const [manualDays, setManualDays] = useState("30");
  const [firstInvoice, setFirstInvoice] = useState(false);
  const [factoringOffers, setFactoringOffers] = useState<FactoringOffer[]>([]);

  const [loanAmount, setLoanAmount] = useState("");
  const [loanMonths, setLoanMonths] = useState("6");
  const [loanOffers, setLoanOffers] = useState<LoanOffer[]>([]);

  const [costProvider, setCostProvider] = useState("");
  const [costKind, setCostKind] = useState("factoring");
  const [costAmount, setCostAmount] = useState("");
  const [costDate, setCostDate] = useState("");

  const load = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await fetchJson<Overview>(`/api/financing?organizationId=${orgId}`);
    setOverview(data);
  }, []);

  useEffect(() => {
    fetch("/api/organizations")
      .then((r) => r.json())
      .then(async (data: { organizations?: Organization[] }) => {
        const orgs = data.organizations ?? [];
        setOrganizations(orgs);
        const first = orgs[0];
        if (first) {
          setOrganizationId(first.id);
          setOrgKind(first.kind);
          await load(first.id);
        }
      })
      .catch((e: Error) => setError(e.message));
  }, [load]);

  const post = useCallback(
    async (payload: Record<string, unknown>) => {
      return fetchJson<Record<string, unknown>>("/api/financing", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId, ...payload }),
      });
    },
    [organizationId],
  );

  const runFactoring = async () => {
    setBusy(true);
    setError("");
    try {
      const payload: Record<string, unknown> = { action: "calculate-factoring", firstInvoice };
      if (invoiceId) {
        payload.invoiceId = invoiceId;
      } else {
        payload.grossMinor = Math.round(Number(manualAmount.replace(",", ".")) * 100);
        payload.termDays = Number(manualDays);
      }
      const data = await post(payload);
      setFactoringOffers((data.offers as FactoringOffer[]) ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runLoan = async () => {
    setBusy(true);
    setError("");
    try {
      const data = await post({
        action: "calculate-loan",
        amountMinor: Math.round(Number(loanAmount.replace(",", ".")) * 100),
        months: Number(loanMonths),
      });
      setLoanOffers((data.offers as LoanOffer[]) ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const goToProvider = async (
    providerId: string,
    productKind: string,
    url: string,
  ) => {
    try {
      await post({ action: "redirect-click", providerId, productKind });
    } catch {
      // Zapis kliknięcia nie blokuje przejścia do dostawcy.
    }
    window.open(url, "_blank", "noopener");
  };

  const recordCost = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await post({
        action: "record-cost",
        providerLabel: costProvider,
        productKind: costKind,
        amountMinor: Math.round(Number(costAmount.replace(",", ".")) * 100),
        costDate,
      });
      setNotice(ph("Zapisano propozycję dekretacji kosztu — zatwierdź ją w księgowości."));
      setCostAmount("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const statusLabel = (status: string): string => {
    switch (status) {
      case "computed": return ph("Policzone z taryfy");
      case "estimate_minimum": return ph("Szacunek przy stawce minimalnej");
      case "to_confirm": return ph("Do potwierdzenia u dostawcy");
      case "individual": return ph("Koszt ustalany indywidualnie");
      default: return ph("Niedostępne dla tych danych");
    }
  };

  return (
    <main id="main" tabIndex={-1} className="shell page-stack">
      <h1>{ph("Finansowanie: faktoring, pożyczka, ubezpieczenia")}</h1>
      <HelpLink taskId="financing-calculator" />
      <p>{ph("Kalkulator liczy z opublikowanych taryf dostawców i odsyła na ich strony. SALDO nie zawiera umów finansowania i nie składa wniosków w Twoim imieniu.")}</p>
      <p><small>{overview?.legalNote}</small></p>

      <label className="field">
        <span>{ph("Organizacja")}</span>
        <select
          value={organizationId}
          onChange={async (e) => {
            const id = e.target.value;
            setOrganizationId(id);
            setOrgKind(organizations.find((o) => o.id === id)?.kind ?? "");
            setFactoringOffers([]);
            setLoanOffers([]);
            await load(id);
          }}
        >
          {organizations.map((o) => (
            <option key={o.id} value={o.id}>{o.legalName}</option>
          ))}
        </select>
      </label>

      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-ok" role="status">{notice}</p>}

      {overview?.suggestion.suggested && (
        <section aria-label={ph("Sugestia faktoringu")}>
          <h2>{ph("Sugestia faktoringu")}</h2>
          <p>{overview.suggestion.reason}</p>
          <p><small>{ph("To sugestia regułowa z Twoich należności, nie decyzja ani rekomendacja finansowa.")}</small></p>
        </section>
      )}

      <section aria-label={ph("Kalkulator faktoringu")}>
        <h2>{ph("Kalkulator faktoringu")}</h2>
        <label className="field">
          <span>{ph("Faktura z należności")}</span>
          <select value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)}>
            <option value="">{ph("— kwota ręczna —")}</option>
            {(overview?.receivables ?? []).map((r) => (
              <option key={r.invoiceId} value={r.invoiceId}>
                {r.number} · {r.buyerName} · {zl(r.openMinor)} · {ph("termin")} {r.dueDate}
              </option>
            ))}
          </select>
        </label>
        {!invoiceId && (
          <>
            <label className="field">
              <span>{ph("Kwota faktury (zł)")}</span>
              <input inputMode="decimal" value={manualAmount} onChange={(e) => setManualAmount(e.target.value)} />
            </label>
            <label className="field">
              <span>{ph("Termin płatności (dni)")}</span>
              <input inputMode="numeric" value={manualDays} onChange={(e) => setManualDays(e.target.value)} />
            </label>
          </>
        )}
        <label className="checkbox-field">
          <input type="checkbox" checked={firstInvoice} onChange={(e) => setFirstInvoice(e.target.checked)} />
          {ph("To moja pierwsza faktura u dostawcy")}
        </label>
        <button className="button" type="button" disabled={busy || !organizationId} onClick={runFactoring}>
          {ph("Policz faktoring")}
        </button>

        {factoringOffers.map((offer) => (
          <article className="offer-card" key={offer.providerId}>
            <h3>{offer.productName}</h3>
            <p>{statusLabel(offer.status)}{offer.statusNote ? ` — ${offer.statusNote}` : ""}</p>
            {offer.costMinor !== null && (
              <>
                <p className="offer-cost"><span className="offer-cost-label">{ph("Koszt całkowity")}</span> <strong className="money">{zl(offer.costMinor)}</strong></p>
                <ul>
                  {offer.costBreakdown.map((part) => (
                    <li key={part.label}>{part.label}: {zl(part.minor)}</li>
                  ))}
                </ul>
                <p>{ph("Zaliczka")}: {offer.advanceMinor !== null ? zl(offer.advanceMinor) : "—"}
                  {offer.advanceAssumedFull ? ` (${ph("dostawca nie publikuje % zaliczki — przyjęto do 100%")})` : ""}</p>
                <p>{ph("Do wypłaty po koszcie")}: {offer.payoutMinor !== null ? zl(offer.payoutMinor) : "—"}</p>
              </>
            )}
            <p>{ph("Deklarowany termin wypłaty")}: {offer.declaredPayout}</p>
            {offer.conditions.length > 0 && (
              <ul>
                {offer.conditions.map((c) => (
                  <li key={c.label}>{c.met ? "✓" : "✗"} {c.label}</li>
                ))}
              </ul>
            )}
            <p><small>{ph("Źródło taryfy")}: {offer.source.name} ({ph("weryfikacja")} {offer.source.verifiedAt})</small></p>
            <button className="button-secondary button-sm" type="button" onClick={() => goToProvider(offer.providerId, "factoring", offer.redirectUrl)}>
              {ph("Przejdź do dostawcy")} ↗
            </button>
          </article>
        ))}
      </section>

      <section aria-label={ph("Kalkulator pożyczki")}>
        <h2>{ph("Kalkulator pożyczki")}</h2>
        <label className="field">
          <span>{ph("Kwota pożyczki (zł)")}</span>
          <input inputMode="decimal" value={loanAmount} onChange={(e) => setLoanAmount(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Okres (miesiące)")}</span>
          <input inputMode="numeric" value={loanMonths} onChange={(e) => setLoanMonths(e.target.value)} />
        </label>
        <button className="button" type="button" disabled={busy || !organizationId} onClick={runLoan}>
          {ph("Policz pożyczkę")}
        </button>
        {loanOffers.map((offer) => (
          <article className="offer-card" key={offer.providerId}>
            <h3>{offer.productName}</h3>
            <p>{statusLabel(offer.status)}{offer.statusNote ? ` — ${offer.statusNote}` : ""}</p>
            {offer.totalCostMinor !== null && (
              <>
                <p className="offer-cost"><span className="offer-cost-label">{ph("Koszt całkowity")}</span> <strong className="money">{zl(offer.totalCostMinor)}</strong><span>{ph("razem do spłaty")}: {offer.totalRepaymentMinor !== null ? zl(offer.totalRepaymentMinor) : "—"}</span></p>
                <table>
                  <thead>
                    <tr><th>{ph("Miesiąc")}</th><th>{ph("Kapitał")}</th><th>{ph("Koszt")}</th><th>{ph("Rata")}</th><th>{ph("Saldo po racie")}</th></tr>
                  </thead>
                  <tbody>
                    {offer.schedule.map((row) => (
                      <tr key={row.month}>
                        <td>{row.month}</td><td>{zl(row.principalMinor)}</td><td>{zl(row.feeMinor)}</td><td>{zl(row.paymentMinor)}</td><td>{zl(row.balanceAfterMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            <p><small>{ph("Źródło taryfy")}: {offer.source.name} ({ph("weryfikacja")} {offer.source.verifiedAt})</small></p>
            <button className="button-secondary button-sm" type="button" onClick={() => goToProvider(offer.providerId, "loan", offer.redirectUrl)}>
              {ph("Przejdź do dostawcy")} ↗
            </button>
          </article>
        ))}
      </section>

      <section aria-label={ph("Ubezpieczenia — porównanie zakresów")}>
        <h2>{ph("Ubezpieczenia — porównanie zakresów")}</h2>
        <p><small>{overview?.insuranceLegalNote}</small></p>
        {(overview?.insuranceProducts ?? [])
          .filter((p) => orgKind === "" || p.relevantProfiles.includes(orgKind))
          .map((product) => (
            <article className="offer-card" key={product.id}>
              <h3>{product.name}</h3>
              <p>{product.scope}</p>
              <p>{ph("Składka")}: {ph("wycena u dostawcy")}</p>
              <ul>
                {product.providers.map((provider) => (
                  <li key={provider.name}>
                    {provider.name}{" "}
                    <button className="button-secondary button-sm" type="button" onClick={() => goToProvider(provider.name, "insurance", provider.url)}>
                      {ph("Przejdź do dostawcy")} ↗
                    </button>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        {overview && (
          <p>
            {overview.insuranceComparisonPortal.name}:{" "}
            <button className="button-secondary button-sm" type="button" onClick={() => goToProvider(overview.insuranceComparisonPortal.name, "insurance", overview.insuranceComparisonPortal.url)}>
              {ph("Przejdź do dostawcy")} ↗
            </button>
          </p>
        )}
      </section>

      <section aria-label={ph("Zarejestruj poniesiony koszt finansowania")}>
        <h2>{ph("Zarejestruj poniesiony koszt finansowania")}</h2>
        <p>{ph("Po faktycznym skorzystaniu z finansowania wpisz koszt z dokumentu dostawcy — powstanie propozycja dekretacji Wn 751 / Ma 130 do zatwierdzenia w księgowości.")}</p>
        <label className="field">
          <span>{ph("Dostawca")}</span>
          <input value={costProvider} onChange={(e) => setCostProvider(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Rodzaj")}</span>
          <select value={costKind} onChange={(e) => setCostKind(e.target.value)}>
            <option value="factoring">{ph("Faktoring")}</option>
            <option value="loan">{ph("Pożyczka")}</option>
          </select>
        </label>
        <label className="field">
          <span>{ph("Kwota kosztu (zł)")}</span>
          <input inputMode="decimal" value={costAmount} onChange={(e) => setCostAmount(e.target.value)} />
        </label>
        <label className="field">
          <span>{ph("Data kosztu")}</span>
          <input type="date" value={costDate} onChange={(e) => setCostDate(e.target.value)} />
        </label>
        <button className="button" type="button" disabled={busy || !organizationId} onClick={recordCost}>
          {ph("Zapisz propozycję dekretacji")}
        </button>
      </section>
    </main>
  );
}
