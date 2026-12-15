"use client";

import { ph } from "@/app/i18n-client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

/**
 * Akceptacja transferu własności organizacji (PROGRAM PRODUKCYJNY,
 * migracja 0059). Adresat rozstrzyga własnym, zalogowanym kontem —
 * adres konta musi zgadzać się z adresem transferu (egzekwuje
 * serwis). Bez zalogowania strona prowadzi do logowania i wraca.
 */
interface AddressedTransfer {
  id: string; organizationId: string; organizationName: string;
  toEmail: string; status: string; expiresAt: string | null;
}

function AcceptTransferForm() {
  const token = useSearchParams().get("token") ?? "";
  const [addressed, setAddressed] = useState<AddressedTransfer[] | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/organizations/transfer")
      .then(async (response) => {
        if (response.status === 401) {
          setNeedsLogin(true);
          return;
        }
        const data = (await response.json().catch(() => ({}))) as {
          transfers?: AddressedTransfer[];
        };
        setAddressed(data.transfers ?? []);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  async function decide(decision: "accept" | "reject", transferId?: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/organizations/transfer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          transferId ? { transferId, decision } : { token, decision },
        ),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        status?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? ph("Nie udało się rozstrzygnąć transferu."));
      }
      setNotice(
        data.status === "accepted"
          ? ph("Transfer przyjęty. Jesteś teraz właścicielem organizacji.")
          : ph("Transfer odrzucony. Własność organizacji bez zmian."),
      );
      window.setTimeout(() => { window.location.href = "/home"; }, 900);
    } catch (e) {
      setError(e instanceof Error ? e.message : ph("Nie udało się rozstrzygnąć transferu."));
    } finally {
      setBusy(false);
    }
  }

  const pending = (addressed ?? []).filter((t) => t.status === "pending");

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <span className="wordmark">SALDO</span>
      </header>
      <section className="panel">
        <h1>{ph("Przekazanie własności organizacji")}</h1>
        <p>
          {ph("Właściciel organizacji wskazał Twoje konto jako przejmujące własność. Akceptacja jest dobrowolna i wymaga Twojej decyzji na zalogowanym koncie o tym samym adresie e-mail. Po akceptacji dotychczasowy właściciel zostaje administratorem, a organizacja ma dokładnie jednego właściciela: Ciebie.")}
        </p>
        {error ? <p role="alert">{error}</p> : null}
        {notice ? <p role="status">{notice}</p> : null}
        {needsLogin ? (
          <p>
            <a className="btn" href="/login">
              {ph("Zaloguj się, aby rozstrzygnąć transfer")}
            </a>
            {ph(" Po zalogowaniu wróć do tego linku.")}
          </p>
        ) : token ? (
          <p>
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => void decide("accept")}
            >
              {ph("Przyjmij własność")}
            </button>{" "}
            <button
              className="button-secondary"
              type="button"
              disabled={busy}
              onClick={() => void decide("reject")}
            >
              {ph("Odrzuć transfer")}
            </button>
          </p>
        ) : addressed === null ? (
          <p>{ph("Wczytywanie…")}</p>
        ) : pending.length === 0 ? (
          <p>{ph("Brak oczekujących transferów własności adresowanych do Twojego konta.")}</p>
        ) : (
          <ul className="list-rows">
            {pending.map((transfer) => (
              <li key={transfer.id}>
                <span className="row-main">
                  <strong>{transfer.organizationName}</strong>
                  <br />
                  <small className="row-meta">
                    {ph("Wygasa")}: {transfer.expiresAt?.slice(0, 10) ?? "—"}
                  </small>
                </span>
                <span className="row-actions">
                  <button
                    className="button button-sm"
                    type="button"
                    disabled={busy}
                    onClick={() => void decide("accept", transfer.id)}
                  >
                    {ph("Przyjmij własność")}
                  </button>
                  <button
                    className="button-secondary button-sm"
                    type="button"
                    disabled={busy}
                    onClick={() => void decide("reject", transfer.id)}
                  >
                    {ph("Odrzuć transfer")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

export default function AcceptTransferPage() {
  return (
    <Suspense>
      <AcceptTransferForm />
    </Suspense>
  );
}
