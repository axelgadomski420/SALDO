"use client";

import { ph } from "@/app/i18n-client";
import Link from "next/link";

import { CURL, JS, PYTHON, WEBHOOK_VERIFY } from "./examples";

export default function DevelopersPage() {
  return (
    <main id="main" tabIndex={-1} className="page">
      <p><Link href="/">{ph("← Pulpit")}</Link></p>
      <h1>{ph("Dokumentacja API SALDO")}</h1>
      <p>
        {ph("Pełna specyfikacja OpenAPI 3.1:")}{" "}
        <a href="/api/openapi.json">/api/openapi.json</a>
        {" · "}
        <Link href="/settings/api">{ph("Ustawienia API")}</Link>
      </p>

      <section>
        <h2>{ph("Uwierzytelnianie")}</h2>
        <p>{ph("Każde żądanie v1 wymaga klucza API w nagłówku Authorization. Klucz tworzysz w ustawieniach API (wymagane MFA); sekret pokazuje się tylko raz, SALDO przechowuje wyłącznie jego hash.")}</p>
        <pre>{CURL}</pre>
      </section>

      <section>
        <h2>{ph("Zakresy i bezpieczeństwo")}</h2>
        <p>{ph("Każdy endpoint wymaga zakresu (scope). Obszary wrażliwe — kadry i płace, billing, autonomia, prywatność — są niedostępne dla kluczy API w wersji v1. Limit: 600 zapytań na minutę na klucz; opcjonalna lista dozwolonych IP i data wygaśnięcia.")}</p>
        <ul>
          <li><code>documents:read/write</code>, <code>invoices:read/write</code></li>
          <li><code>twin:read</code>, <code>reports:read</code>, <code>accounting:read</code></li>
          <li><code>agents:read</code>, <code>integrations:read</code></li>
        </ul>
      </section>

      <section>
        <h2>{ph("Paginacja, ETag i idempotencja")}</h2>
        <p>{ph("Listy używają paginacji kursorowej (limit i cursor, odpowiedź zawiera nextCursor). Odczyty zwracają ETag; If-None-Match daje 304. Zapisy przyjmują Idempotency-Key: powtórka z tą samą treścią zwraca pierwszą odpowiedź, inna treść daje 409.")}</p>
      </section>

      <section>
        <h2>{ph("Przykłady")}</h2>
        <h3>{ph("JavaScript")}</h3>
        <pre>{JS}</pre>
        <h3>{ph("Python")}</h3>
        <pre>{PYTHON}</pre>
      </section>

      <section>
        <h2>{ph("Webhooki")}</h2>
        <p>{ph("Zdarzenia document.created, invoice.accepted, finding.created, briefing.ready i payment.package_ready są wysyłane POST-em z podpisem saldo-signature (HMAC-SHA256 z timestamp.body). Nieudane dostawy są ponawiane z backoffem, potem trafiają do dead-letter; log dostaw jest w ustawieniach API.")}</p>
        <pre>{WEBHOOK_VERIFY}</pre>
      </section>

      <section>
        <h2>{ph("Wersjonowanie")}</h2>
        <p>{ph("v1 jest stabilne. Zmiany łamiące trafią do /api/v2 z co najmniej 6-miesięcznym okresem równoległego działania v1 i nagłówkami Deprecation/Sunset przed usunięciem.")}</p>
      </section>
    </main>
  );
}
