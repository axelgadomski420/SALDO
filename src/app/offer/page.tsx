"use client";

import { ph } from "@/app/i18n-client";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { formatMoney } from "@/domain/money";

interface PublicOffer {
  sellerName: string;
  sellerNip: string | null;
  sellerAddressLine1: string | null;
  sellerAddressLine2: string | null;
  offer: {
    number: string;
    version: number;
    buyerName: string;
    currency: string;
    status: string;
    validUntil: string;
    paymentTermsDays: number | null;
    paymentTerms: string | null;
    deliveryTerms: string | null;
    discountMinor: number;
    netMinor: number;
    vatMinor: number;
    grossMinor: number;
    note: string | null;
    lines: {
      ordinal: number; name: string; unit: string | null;
      quantityMilli: number; unitNetMinor: number; discountBps: number;
      vatRate: string; netMinor: number; vatMinor: number; grossMinor: number;
    }[];
  };
}

function OfferForm() {
  const token = useSearchParams().get("token") ?? "";
  const [data, setData] = useState<PublicOffer | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) {
      setError(ph("Brak tokenu oferty w linku."));
      return;
    }
    fetch("/api/public-offer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "preview", token }),
    })
      .then(async (response) => {
        const payload = (await response.json().catch(() => ({}))) as
          PublicOffer & { error?: string };
        if (!response.ok || !payload.offer) {
          throw new Error(payload.error ?? ph("Oferta jest nieprawidłowa albo wygasła."));
        }
        setData(payload);
      })
      .catch((e: Error) => setError(e.message));
  }, [token]);

  const decide = async (decision: "accepted" | "rejected") => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/public-offer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "decide", token, decision, name, email, reason }),
      });
      const payload = (await response.json().catch(() => ({}))) as
        PublicOffer & { error?: string };
      if (!response.ok || !payload.offer) {
        throw new Error(payload.error ?? ph("Nie udało się zapisać odpowiedzi."));
      }
      setData(payload);
      setNotice(
        decision === "accepted"
          ? ph("Oferta zaakceptowana. Dziękujemy — sprzedawca potwierdzi zamówienie.")
          : ph("Oferta odrzucona. Dziękujemy za odpowiedź."),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <div className="card">
        {error
          ? <div className="form-error" role="alert">{error}</div>
          : <p style={{ margin: 0 }}>{ph("Wczytywanie oferty…")}</p>}
      </div>
    );
  }
  const offer = data.offer;
  const money = (minor: number) =>
    formatMoney({ minor, currency: offer.currency as "PLN" | "EUR" | "USD" });
  const decided = offer.status === "accepted" || offer.status === "rejected";
  return (
    <div className="card">
      <h1>{ph("Oferta {0}", offer.number)}</h1>
      <p>
        <strong>{data.sellerName}</strong>
        {data.sellerNip ? ` · NIP ${data.sellerNip}` : ""}
        <br />
        {ph("Dla: {0}", offer.buyerName)}
        <br />
        {ph("Ważna do: {0}", offer.validUntil)}
        {offer.paymentTermsDays !== null
          ? ` · ${ph("Termin płatności: {0} dni", offer.paymentTermsDays)}`
          : ""}
        {offer.deliveryTerms ? <><br />{ph("Dostawa: {0}", offer.deliveryTerms)}</> : null}
      </p>
      <ul className="modules">
        {offer.lines.map((line) => (
          <li key={line.ordinal}>
            <strong>{line.name}</strong>
            <span>
              {(line.quantityMilli / 1000).toLocaleString("pl-PL")} {line.unit ?? ""}
              {" × "}{money(line.unitNetMinor)}
              {line.discountBps ? ` · ${ph("rabat {0}%", (line.discountBps / 100).toFixed(1))}` : ""}
              {" · "}{ph("netto {0}", money(line.netMinor))}
              {" · "}{ph("brutto {0}", money(line.grossMinor))}
            </span>
          </li>
        ))}
      </ul>
      <p>
        {offer.discountMinor > 0
          ? <>{ph("Rabaty: −{0}", money(offer.discountMinor))}<br /></>
          : null}
        {ph("Netto: {0}", money(offer.netMinor))} · {ph("VAT: {0}", money(offer.vatMinor))}
        <br />
        <strong>{ph("Razem brutto: {0}", money(offer.grossMinor))}</strong>
      </p>
      {offer.note ? <p>{offer.note}</p> : null}
      {notice ? <div role="status">{notice}</div> : null}
      {error ? <div className="form-error" role="alert">{error}</div> : null}
      {decided ? (
        <p>
          {offer.status === "accepted"
            ? ph("Ta oferta została zaakceptowana.")
            : ph("Ta oferta została odrzucona.")}
        </p>
      ) : offer.status === "expired" ? (
        <p>{ph("Ta oferta wygasła — poproś sprzedawcę o nową ofertę.")}</p>
      ) : (
        <div>
          <label>
            {ph("Imię i nazwisko osoby akceptującej")}
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            {ph("Adres e-mail")}
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" />
          </label>
          <label>
            {ph("Powód odrzucenia (opcjonalnie)")}
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button type="button" disabled={busy} onClick={() => void decide("accepted")}>
              {ph("Akceptuję ofertę")}
            </button>
            <button type="button" disabled={busy} onClick={() => void decide("rejected")}>
              {ph("Odrzucam ofertę")}
            </button>
          </div>
          <p style={{ color: "var(--muted)" }}>
            {ph("Akceptacja zapisuje datę, adres IP i podane dane jako dowód przyjęcia oferty.")}
          </p>
        </div>
      )}
    </div>
  );
}

export default function OfferPage() {
  return (
    <main id="main" tabIndex={-1} className="auth-shell">
      <div className="topbar"><strong>SALDO</strong></div>
      <Suspense fallback={<div className="card">{ph("Wczytywanie oferty…")}</div>}>
        <OfferForm />
      </Suspense>
    </main>
  );
}
