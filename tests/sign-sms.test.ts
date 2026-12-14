import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import {
  SMS_VARIANT_TO_API,
  SIGNATURE_LEVEL_TO_API,
  autosignlyConfigFromEnv,
  justsendConfigFromEnv,
  mapAutosignlyStatus,
  normalizeMsisdn,
  parseAutosignlyWebhook,
  parseJustsendPostback,
  signatureCostMinor,
  signatureVerificationMethod,
  smsCostMinor,
  smsEncoding,
  smsSegments,
  smsTemplate,
  verifyAutosignlyWebhook,
} from "../src/domain/sign-sms.ts";
import {
  AutosignlyClient,
  AutosignlyError,
} from "../src/server/integrations/autosignly.ts";
import {
  JustsendClient,
  JustsendError,
} from "../src/server/integrations/justsend.ts";

/* ------------------------------ webhook HMAC ------------------------------ */

const WEBHOOK_KEY = "test-webhook-key";
const NOW = 1_800_000_000;

function sign(rawBody: string, timestamp: number, key = WEBHOOK_KEY): string {
  const hex = createHmac("sha256", key)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  return `v1=${hex}`;
}

test("webhook AutoSignly: poprawny podpis przechodzi", () => {
  const body = JSON.stringify({ eventType: "DOCUMENT_SIGNED" });
  assert.equal(
    verifyAutosignlyWebhook(body, String(NOW), sign(body, NOW), WEBHOOK_KEY, NOW),
    true,
  );
});

test("webhook AutoSignly: zły podpis, zły klucz i brak nagłówków odrzucane", () => {
  const body = "{}";
  assert.equal(
    verifyAutosignlyWebhook(body, String(NOW), sign(body, NOW, "inny"), WEBHOOK_KEY, NOW),
    false,
  );
  assert.equal(
    verifyAutosignlyWebhook(body, String(NOW), `v1=${"0".repeat(64)}`, WEBHOOK_KEY, NOW),
    false,
  );
  assert.equal(verifyAutosignlyWebhook(body, null, sign(body, NOW), WEBHOOK_KEY, NOW), false);
  assert.equal(verifyAutosignlyWebhook(body, String(NOW), null, WEBHOOK_KEY, NOW), false);
  assert.equal(verifyAutosignlyWebhook(body, String(NOW), sign(body, NOW), null, NOW), false);
  assert.equal(verifyAutosignlyWebhook(body, "abc", sign(body, NOW), WEBHOOK_KEY, NOW), false);
});

test("webhook AutoSignly: tolerancja 300 s, przeterminowany odrzucany", () => {
  const body = "{}";
  const old = NOW - 301;
  assert.equal(
    verifyAutosignlyWebhook(body, String(old), sign(body, old), WEBHOOK_KEY, NOW),
    false,
  );
  const edge = NOW - 300;
  assert.equal(
    verifyAutosignlyWebhook(body, String(edge), sign(body, edge), WEBHOOK_KEY, NOW),
    true,
  );
  const future = NOW + 301;
  assert.equal(
    verifyAutosignlyWebhook(body, String(future), sign(body, future), WEBHOOK_KEY, NOW),
    false,
  );
});

test("webhook AutoSignly: rotacja klucza — kilka wartości v1 po przecinku", () => {
  const body = "{}";
  const header = `${sign(body, NOW, "stary-klucz")}, ${sign(body, NOW)}`;
  assert.equal(
    verifyAutosignlyWebhook(body, String(NOW), header, WEBHOOK_KEY, NOW),
    true,
  );
  const headerBad = `${sign(body, NOW, "a")},${sign(body, NOW, "b")}`;
  assert.equal(
    verifyAutosignlyWebhook(body, String(NOW), headerBad, WEBHOOK_KEY, NOW),
    false,
  );
});

/* --------------------------- parsery webhooków --------------------------- */

test("parseAutosignlyWebhook: znane zdarzenia i pola", () => {
  const event = parseAutosignlyWebhook({
    eventId: "evt-1",
    eventType: "DOCUMENT_CANCELLED",
    documentId: 42,
    signerId: "sig-1",
    email: "anna@example.pl",
    cancellationReason: "błędna kwota",
    cancelledAt: "2026-12-14T10:00:00Z",
    companyApiId: "comp-1",
  });
  assert.equal(event?.eventType, "DOCUMENT_CANCELLED");
  assert.equal(event?.documentId, "42");
  assert.equal(event?.signerId, "sig-1");
  assert.equal(event?.cancellationReason, "błędna kwota");
  assert.equal(event?.restoredAt, null);
  for (const eventType of [
    "DOCUMENT_SIGNED",
    "DOCUMENT_ALL_SIGNATURES_DONE",
    "DOCUMENT_RESTORED",
  ]) {
    assert.equal(parseAutosignlyWebhook({ eventType })?.eventType, eventType);
  }
});

test("parseAutosignlyWebhook: nieznany eventType = null", () => {
  assert.equal(parseAutosignlyWebhook({ eventType: "DOCUMENT_VIEWED" }), null);
  assert.equal(parseAutosignlyWebhook({}), null);
  assert.equal(parseAutosignlyWebhook(null), null);
  assert.equal(parseAutosignlyWebhook("tekst"), null);
});

test("parseJustsendPostback: delivery_status", () => {
  const delivered = parseJustsendPostback({
    type: "delivery_status",
    uuid: "msg-1",
    msisdn: "600100200",
    deliveryStatus: "MESSAGE_DELIVERED",
    deliveryTime: 1_800_000_000,
    operator: "Orange",
  });
  assert.equal(delivered?.kind, "delivery_status");
  assert.equal(delivered?.providerMessageId, "msg-1");
  assert.equal(delivered?.msisdn, "48600100200");
  assert.equal(delivered?.status, "delivered");
  assert.equal(delivered?.deliveryTimeMs, 1_800_000_000_000);
  assert.equal(delivered?.operator, "Orange");

  const cases: Array<[string, string]> = [
    ["MESSAGE_UNDELIVERED", "undelivered"],
    ["MESSAGE_EXPIRED", "expired"],
    ["MESSAGE_REJECTED", "rejected"],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(
      parseJustsendPostback({ deliveryStatus: raw, id: 7 })?.status,
      expected,
    );
    assert.equal(parseJustsendPostback({ deliveryStatus: raw, id: 7 })?.providerMessageId, "7");
  }
});

test("parseJustsendPostback: send_status i incoming", () => {
  const sent = parseJustsendPostback({
    type: "send_status",
    id: "bulk-1",
    msisdn: "+48 600 100 200",
    bulkStatus: "SENT",
  });
  assert.equal(sent?.kind, "send_status");
  assert.equal(sent?.status, "sent");
  assert.equal(sent?.msisdn, "48600100200");

  const failed = parseJustsendPostback({ bulkStatus: "FAILED", uuid: "u1" });
  assert.equal(failed?.status, "failed");

  const incoming = parseJustsendPostback({
    type: "incoming",
    msisdn: "48600100200",
    message: "TAK",
    prefix: "SALDO",
  });
  assert.equal(incoming?.kind, "incoming");
  assert.equal(incoming?.status, "incoming");
  assert.equal(incoming?.message, "TAK");
  assert.equal(incoming?.prefix, "SALDO");
  assert.equal(incoming?.providerMessageId, null);
});

test("parseJustsendPostback: nierozpoznawalny payload = null", () => {
  assert.equal(parseJustsendPostback({}), null);
  assert.equal(parseJustsendPostback(null), null);
  assert.equal(parseJustsendPostback({ foo: "bar" }), null);
});

/* --------------------------- mapowanie statusów --------------------------- */

test("mapAutosignlyStatus: pełne mapowanie i nieznany", () => {
  assert.equal(mapAutosignlyStatus("GENERATED"), "prepared");
  assert.equal(mapAutosignlyStatus("SIGNERS_ASSIGNED"), "prepared");
  assert.equal(mapAutosignlyStatus("WAITING_FOR_SIGNATURE"), "sent");
  assert.equal(mapAutosignlyStatus("SIGNING_IN_PROGRESS"), "in_progress");
  assert.equal(mapAutosignlyStatus("AWAITING_FINAL_USB_SIGN"), "in_progress");
  assert.equal(mapAutosignlyStatus("NEED_RETRY_USB_FINALIZE"), "in_progress");
  assert.equal(mapAutosignlyStatus("SIGNED"), "signed");
  assert.equal(mapAutosignlyStatus("CANCELLED"), "cancelled");
  assert.equal(mapAutosignlyStatus("CANCELLED_REMOVABLE"), "cancelled");
  assert.equal(mapAutosignlyStatus("USB_SIGN_FAILED"), "error");
  assert.equal(mapAutosignlyStatus("NEED_RETRY_SIGNING"), "needs_attention");
  assert.equal(mapAutosignlyStatus("COS_NOWEGO"), "unknown");
  assert.equal(mapAutosignlyStatus(null), "unknown");
  assert.equal(mapAutosignlyStatus(undefined), "unknown");
});

/* ------------------------- segmenty i koszty SMS ------------------------- */

test("smsSegments: GSM-7 160/153", () => {
  assert.equal(smsEncoding("Hello SALDO!"), "GSM7");
  assert.equal(smsSegments(""), 0);
  assert.equal(smsSegments("a".repeat(160)), 1);
  assert.equal(smsSegments("a".repeat(161)), 2);
  assert.equal(smsSegments("a".repeat(306)), 2);
  assert.equal(smsSegments("a".repeat(307)), 3);
  // Znak rozszerzony (€) zajmuje 2 septety.
  assert.equal(smsSegments(`${"a".repeat(159)}€`), 2);
  assert.equal(smsSegments(`${"a".repeat(158)}€`), 1);
});

test("smsSegments: polskie znaki wymuszają Unicode 70/67", () => {
  assert.equal(smsEncoding("Zażółć gęślą jaźń"), "UNICODE");
  assert.equal(smsSegments("ą".repeat(70)), 1);
  assert.equal(smsSegments("ą".repeat(71)), 2);
  assert.equal(smsSegments("ą".repeat(134)), 2);
  assert.equal(smsSegments("ą".repeat(135)), 3);
  // Jeden polski znak w długim tekście zmienia kodowanie całości.
  assert.equal(smsSegments(`${"a".repeat(100)}ł`), 2);
});

test("smsCostMinor: warianty BASIC/UNIQUE/DYNAMIC 7/8/9 gr", () => {
  assert.equal(smsCostMinor("BASIC", "a".repeat(160)), 7);
  assert.equal(smsCostMinor("UNIQUE", "a".repeat(161)), 16);
  assert.equal(smsCostMinor("DYNAMIC", "ą".repeat(71)), 18);
  assert.equal(SMS_VARIANT_TO_API.BASIC, "ECO");
  assert.equal(SMS_VARIANT_TO_API.UNIQUE, "FULL");
  assert.equal(SMS_VARIANT_TO_API.DYNAMIC, "PRO");
});

/* --------------------------- cennik podpisów --------------------------- */

test("signatureCostMinor: progi SES/SES_SMS/QES", () => {
  assert.equal(signatureCostMinor("SES", 1), 30);
  assert.equal(signatureCostMinor("SES", 100), 30);
  assert.equal(signatureCostMinor("SES", 101), 25);
  assert.equal(signatureCostMinor("SES_SMS", 100), 70);
  assert.equal(signatureCostMinor("SES_SMS", 101), 65);
  assert.equal(signatureCostMinor("SES_SMS", 300), 65);
  assert.equal(signatureCostMinor("SES_SMS", 301), 60);
  assert.equal(signatureCostMinor("QES", 100), 199);
  assert.equal(signatureCostMinor("QES", 101), 149);
  assert.equal(signatureCostMinor("QES", 301), 99);
});

test("signatureCostMinor: SMS weryfikacyjny od 18 gr tylko dla SES_SMS", () => {
  assert.equal(signatureCostMinor("SES_SMS", 1, true), 88);
  assert.equal(signatureCostMinor("SES_SMS", 1, 2), 106);
  assert.equal(signatureCostMinor("SES", 1, true), 30);
  assert.throws(() => signatureCostMinor("SES", -1), RangeError);
});

test("mapowanie poziomów na API: SES_SMS to AES+SMS, nie eIDAS AES", () => {
  assert.equal(SIGNATURE_LEVEL_TO_API.SES, "SES");
  assert.equal(SIGNATURE_LEVEL_TO_API.SES_SMS, "AES");
  assert.equal(SIGNATURE_LEVEL_TO_API.QES, "QES");
  assert.equal(signatureVerificationMethod("SES_SMS"), "SMS");
  assert.equal(signatureVerificationMethod("SES"), null);
  assert.equal(signatureVerificationMethod("QES"), null);
});

/* --------------------------------- MSISDN --------------------------------- */

test("normalizeMsisdn: formaty polskie i odrzucenia", () => {
  assert.equal(normalizeMsisdn("600100200"), "48600100200");
  assert.equal(normalizeMsisdn("+48 600 100 200"), "48600100200");
  assert.equal(normalizeMsisdn("0048600100200"), "48600100200");
  assert.equal(normalizeMsisdn("48-600-100-200"), "48600100200");
  assert.equal(normalizeMsisdn("(600) 100 200"), "48600100200");
  assert.equal(normalizeMsisdn("+49 600100200"), null);
  assert.equal(normalizeMsisdn("60010020"), null);
  assert.equal(normalizeMsisdn("0600100200"), null);
  assert.equal(normalizeMsisdn("telefon"), null);
  assert.equal(normalizeMsisdn(""), null);
  assert.equal(normalizeMsisdn(null), null);
});

/* ------------------------------ szablony SMS ------------------------------ */

test("smsTemplate: PL/EN, segmenty i jawne przycięcie", () => {
  const deadline = smsTemplate("deadline", "pl", {
    title: "VAT-7",
    date: "2026-12-25",
    days: 3,
  });
  assert.match(deadline.content, /VAT-7/);
  assert.match(deadline.content, /2026-12-25/);
  assert.equal(deadline.encoding, "GSM7");
  assert.equal(deadline.segments, 1);
  assert.equal(deadline.truncated, false);

  const critical = smsTemplate("critical", "en", { title: "Payment blocked" });
  assert.match(critical.content, /URGENT/);

  const signing = smsTemplate("signing", "pl-PL", {
    documentName: "Umowa",
    url: "https://example.pl/s/1",
  });
  assert.match(signing.content, /https:\/\/example\.pl\/s\/1/);

  const long = smsTemplate("critical", "pl", { title: "x".repeat(500) });
  assert.equal(long.truncated, true);
  assert.ok(long.segments <= long.maxSegments);
  assert.ok(long.content.endsWith("..."));

  // Polskie znaki ze zmiennych wymuszają Unicode i limit 2×67.
  const unicode = smsTemplate("deadline", "pl", { title: "ą".repeat(200) });
  assert.equal(unicode.encoding, "UNICODE");
  assert.ok(unicode.segments <= 2);
  assert.equal(unicode.truncated, true);
});

/* ------------------------------- konfiguracja ------------------------------- */

test("autosignlyConfigFromEnv: configured / not_configured z brakami", () => {
  const ok = autosignlyConfigFromEnv({
    AUTOSIGNLY_API_KEY: "k",
    AUTOSIGNLY_API_SECRET: "s",
    AUTOSIGNLY_WEBHOOK_KEY: "w",
  });
  assert.equal(ok.status, "configured");
  assert.deepEqual(ok.missing, []);
  if (ok.status === "configured") assert.equal(ok.apiKey, "k");

  const missing = autosignlyConfigFromEnv({ AUTOSIGNLY_API_KEY: "k" });
  assert.equal(missing.status, "not_configured");
  assert.deepEqual(missing.missing, [
    "AUTOSIGNLY_API_SECRET",
    "AUTOSIGNLY_WEBHOOK_KEY",
  ]);

  const blank = autosignlyConfigFromEnv({
    AUTOSIGNLY_API_KEY: "  ",
    AUTOSIGNLY_API_SECRET: "s",
    AUTOSIGNLY_WEBHOOK_KEY: "w",
  });
  assert.equal(blank.status, "not_configured");
});

test("justsendConfigFromEnv: domyślny DYNAMIC, sekret webhooka opcjonalny", () => {
  const ok = justsendConfigFromEnv({
    JUSTSEND_APP_KEY: "k",
    JUSTSEND_SENDER: "SALDO",
  });
  assert.equal(ok.status, "configured");
  assert.equal(ok.variant, "DYNAMIC");
  assert.equal(ok.webhookSecret, null);

  const basic = justsendConfigFromEnv({
    JUSTSEND_APP_KEY: "k",
    JUSTSEND_SENDER: "SALDO",
    JUSTSEND_VARIANT: "basic",
    JUSTSEND_WEBHOOK_SECRET: "sekret",
  });
  assert.equal(basic.status, "configured");
  assert.equal(basic.variant, "BASIC");
  assert.equal(basic.webhookSecret, "sekret");

  const missing = justsendConfigFromEnv({});
  assert.equal(missing.status, "not_configured");
  assert.deepEqual(missing.missing, ["JUSTSEND_APP_KEY", "JUSTSEND_SENDER"]);

  const invalid = justsendConfigFromEnv({
    JUSTSEND_APP_KEY: "k",
    JUSTSEND_SENDER: "SALDO",
    JUSTSEND_VARIANT: "TURBO",
  });
  assert.equal(invalid.status, "not_configured");
  assert.deepEqual(invalid.missing, ["JUSTSEND_VARIANT"]);
});

/* ------------------------------ mock fetch ------------------------------ */

interface CapturedCall {
  url: string;
  init: RequestInit;
}

function mockFetch(
  handler: (call: CapturedCall) => Response | Promise<Response>,
): { fetchFn: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchFn = (async (url: unknown, init: RequestInit = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchFn, calls };
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/* ----------------------------- klient AutoSignly ----------------------------- */

test("AutosignlyClient.credentials: nagłówki X-API-KEY/SECRET i URL", async () => {
  const { fetchFn, calls } = mockFetch(() =>
    jsonResponse({ companyApiId: "comp-1", plan: "pro" }),
  );
  const client = new AutosignlyClient(
    { apiKey: "key-1", apiSecret: "secret-1" },
    fetchFn,
  );
  const credentials = await client.credentials();
  assert.equal(credentials.companyApiId, "comp-1");
  assert.equal(
    calls[0]?.url,
    "https://app.autosignly.eu/api/publics/v1/credentials",
  );
  const headers = calls[0]?.init.headers as Record<string, string>;
  assert.equal(headers["X-API-KEY"], "key-1");
  assert.equal(headers["X-API-SECRET"], "secret-1");
});

test("AutosignlyClient.uploadAndSign: multipart file+request, SES_SMS=AES+SMS", async () => {
  const { fetchFn, calls } = mockFetch(() =>
    jsonResponse({ documentId: "doc-1", status: "WAITING_FOR_SIGNATURE" }),
  );
  const client = new AutosignlyClient(
    { apiKey: "k", apiSecret: "s" },
    fetchFn,
  );
  const result = await client.uploadAndSign({
    pdf: Buffer.from("%PDF-1.7 test"),
    documentName: "Umowa",
    level: "SES_SMS",
    idempotencyKey: "idem-1",
    signers: [
      {
        firstName: "Anna",
        lastName: "Kowalska",
        email: "anna@example.pl",
        phoneNumber: "+48600100200",
      },
    ],
  });
  assert.equal(result.documentId, "doc-1");
  assert.equal(result.status, "sent");
  assert.equal(
    calls[0]?.url,
    "https://app.autosignly.eu/api/publics/v1/documents/signings",
  );
  const headers = calls[0]?.init.headers as Record<string, string>;
  assert.equal(headers["Idempotency-Key"], "idem-1");
  const form = calls[0]?.init.body as FormData;
  assert.ok(form instanceof FormData);
  const file = form.get("file") as File;
  assert.equal(file.name, "Umowa.pdf");
  assert.equal(file.type, "application/pdf");
  const request = JSON.parse(form.get("request") as string) as Record<
    string,
    unknown
  >;
  assert.equal(request.documentName, "Umowa");
  assert.equal(request.signatureType, "AES");
  assert.equal(request.verificationMethod, "SMS");
  const signers = request.signers as Array<Record<string, unknown>>;
  assert.equal(signers[0]?.email, "anna@example.pl");
  assert.equal(signers[0]?.phoneNumber, "+48600100200");
  assert.equal(signers[0]?.country, "PL");
  assert.equal(signers[0]?.order, 1);
});

test("AutosignlyClient.uploadAndSign: walidacja i brak documentId = błąd", async () => {
  const { fetchFn } = mockFetch(() => jsonResponse({ status: "GENERATED" }));
  const client = new AutosignlyClient({ apiKey: "k", apiSecret: "s" }, fetchFn);
  await assert.rejects(
    client.uploadAndSign({
      pdf: Buffer.from("%PDF"),
      documentName: "Umowa",
      level: "SES_SMS",
      signers: [{ firstName: "A", lastName: "B", email: "a@b.pl" }],
    }),
    (error: unknown) =>
      error instanceof AutosignlyError && error.code === "autosignly_validation",
  );
  await assert.rejects(
    client.uploadAndSign({
      pdf: Buffer.from("%PDF"),
      documentName: "Umowa",
      level: "SES",
      signers: [{ firstName: "A", lastName: "B", email: "a@b.pl" }],
    }),
    (error: unknown) =>
      error instanceof AutosignlyError &&
      error.code === "autosignly_missing_document_id",
  );
});

test("AutosignlyClient: błąd HTTP bez sekretów w komunikacie", async () => {
  const { fetchFn } = mockFetch(() =>
    jsonResponse({ code: "UNAUTHORIZED", message: "bad key secret-1" }, 401),
  );
  const client = new AutosignlyClient(
    { apiKey: "key-1", apiSecret: "secret-1" },
    fetchFn,
  );
  await assert.rejects(client.credentials(), (error: unknown) => {
    assert.ok(error instanceof AutosignlyError);
    assert.equal(error.status, 401);
    assert.ok(!error.message.includes("secret-1"));
    assert.ok(!error.message.includes("key-1"));
    return true;
  });
});

test("AutosignlyClient.getDocument/downloadDocument: fileUrl tylko https", async () => {
  const { fetchFn, calls } = mockFetch((call) => {
    if (call.url.endsWith("/documents/doc-1")) {
      return jsonResponse({
        id: "doc-1",
        status: "SIGNED",
        fileUrl: "https://storage.example.pl/doc-1.pdf",
      });
    }
    return new Response(Buffer.from("%PDF-signed"), { status: 200 });
  });
  const client = new AutosignlyClient({ apiKey: "k", apiSecret: "s" }, fetchFn);
  const document = await client.getDocument("doc-1");
  assert.equal(document.status, "signed");
  assert.equal(document.fileUrl, "https://storage.example.pl/doc-1.pdf");
  const bytes = await client.downloadDocument("doc-1");
  assert.equal(bytes.toString(), "%PDF-signed");
  // Sekret API nie wędruje na obcy host storage.
  const downloadHeaders = calls.at(-1)?.init.headers as Record<string, string>;
  assert.equal(downloadHeaders["X-API-SECRET"], undefined);

  const httpClient = new AutosignlyClient(
    { apiKey: "k", apiSecret: "s" },
    mockFetch(() =>
      jsonResponse({ id: "d", status: "SIGNED", fileUrl: "http://x.pl/d.pdf" }),
    ).fetchFn,
  );
  await assert.rejects(
    httpClient.downloadDocument("d"),
    (error: unknown) =>
      error instanceof AutosignlyError &&
      error.code === "autosignly_invalid_file_url",
  );
});

/* ------------------------------ klient JustSend ------------------------------ */

test("JustsendClient.sendSms: App-Key, bulkVariant PRO, normalizacja numeru", async () => {
  const { fetchFn, calls } = mockFetch(() => jsonResponse({ uuid: "msg-9" }));
  const client = new JustsendClient(
    { appKey: "app-key", sender: "SALDO" },
    fetchFn,
  );
  const result = await client.sendSms({
    msisdn: "600 100 200",
    content: "SALDO: termin jutro.",
  });
  assert.equal(result.providerMessageId, "msg-9");
  assert.equal(calls[0]?.url, "https://justsend.io/api/sender/singlemessage/send");
  const headers = calls[0]?.init.headers as Record<string, string>;
  assert.equal(headers["App-Key"], "app-key");
  const body = JSON.parse(calls[0]?.init.body as string) as Record<string, unknown>;
  assert.deepEqual(body, {
    sender: "SALDO",
    msisdn: "48600100200",
    bulkVariant: "PRO",
    content: "SALDO: termin jutro.",
  });
});

test("JustsendClient.sendSms: wariant BASIC=ECO, id liczbowe", async () => {
  const { fetchFn, calls } = mockFetch(() => jsonResponse({ id: 123 }));
  const client = new JustsendClient(
    { appKey: "k", sender: "SALDO", variant: "BASIC" },
    fetchFn,
  );
  const result = await client.sendSms({ msisdn: "+48600100200", content: "x" });
  assert.equal(result.providerMessageId, "123");
  const body = JSON.parse(calls[0]?.init.body as string) as Record<string, unknown>;
  assert.equal(body.bulkVariant, "ECO");
});

test("JustsendClient.sendSms: brak id w odpowiedzi = błąd jawny", async () => {
  const { fetchFn } = mockFetch(() => jsonResponse({ status: "ok" }));
  const client = new JustsendClient({ appKey: "k", sender: "SALDO" }, fetchFn);
  await assert.rejects(
    client.sendSms({ msisdn: "600100200", content: "x" }),
    (error: unknown) =>
      error instanceof JustsendError &&
      error.code === "justsend_missing_message_id",
  );
});

test("JustsendClient.sendSms: walidacja numeru/treści/nadawcy przed wysyłką", async () => {
  const { fetchFn, calls } = mockFetch(() => jsonResponse({ id: "1" }));
  const client = new JustsendClient({ appKey: "k" }, fetchFn);
  await assert.rejects(
    client.sendSms({ msisdn: "123", content: "x", sender: "SALDO" }),
    JustsendError,
  );
  await assert.rejects(
    client.sendSms({ msisdn: "600100200", content: "  ", sender: "SALDO" }),
    JustsendError,
  );
  await assert.rejects(
    client.sendSms({ msisdn: "600100200", content: "x" }),
    JustsendError,
  );
  assert.equal(calls.length, 0);
});

test("JustsendClient: getMessage, health i błąd HTTP bez klucza", async () => {
  const { fetchFn, calls } = mockFetch((call) => {
    if (call.url.endsWith("/health")) return jsonResponse({ status: "ok" });
    return jsonResponse({ id: "msg-1", deliveryStatus: "MESSAGE_DELIVERED" });
  });
  const client = new JustsendClient({ appKey: "k", sender: "SALDO" }, fetchFn);
  const message = await client.getMessage("msg-1");
  assert.equal(message.providerMessageId, "msg-1");
  assert.equal(
    calls[0]?.url,
    "https://justsend.io/api/sender/singlemessage/msg-1",
  );
  const health = await client.health();
  assert.equal(health.ok, true);
  assert.equal(calls[1]?.url, "https://justsend.io/api/health");

  const failing = new JustsendClient(
    { appKey: "sekretny-klucz", sender: "SALDO" },
    mockFetch(() =>
      jsonResponse({ message: "bad app key sekretny-klucz" }, 403),
    ).fetchFn,
  );
  await assert.rejects(
    failing.sendSms({ msisdn: "600100200", content: "x" }),
    (error: unknown) => {
      assert.ok(error instanceof JustsendError);
      assert.equal(error.status, 403);
      assert.ok(!error.message.includes("sekretny-klucz"));
      return true;
    },
  );
  const down = new JustsendClient(
    { appKey: "k" },
    mockFetch(() => jsonResponse({}, 503)).fetchFn,
  );
  assert.equal((await down.health()).ok, false);
});
