import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIpAddress, isPrivateIp } from "../../domain/publicApi.ts";

/**
 * SSRF-safe outbound HTTPS (audit SEC-04).
 *
 * The previous guards resolved the host, checked the answers and then
 * called fetch(), which resolved AGAIN — a DNS-rebinding TOCTOU — and
 * the e-commerce guard treated a DNS failure as "no private answers"
 * (fail-open). This client instead:
 *   1. resolves the host once and FAILS CLOSED on error/empty/private;
 *   2. pins the TCP connection to a validated address via the lookup
 *      option, while TLS SNI/certificate validation still use the
 *      original hostname;
 *   3. never follows redirects (a 3xx is returned to the caller,
 *      which treats it as an error);
 *   4. enforces a timeout and a response-size cap.
 */

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type LookupFn = (
  host: string,
) => Promise<ResolvedAddress[]>;

const defaultLookup: LookupFn = async (host) =>
  lookup(host, { all: true, verbatim: true });

export class SafeFetchError extends Error {
  readonly code = "ssrf_blocked";
  constructor(message: string) {
    super(message);
    this.name = "SafeFetchError";
  }
}

/**
 * Resolve a host to public addresses only. Throws on DNS failure,
 * empty answers or any private answer (mixed public+private answers
 * are refused entirely — that is the rebinding shape).
 */
export async function resolvePublicAddresses(
  host: string,
  options: { allowLoopbackTest?: boolean; lookupFn?: LookupFn } = {},
): Promise<ResolvedAddress[]> {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized === "metadata.google.internal"
  ) {
    throw new SafeFetchError(
      "Adres wskazuje na host wewnętrzny (blokada SSRF).",
    );
  }
  if (options.allowLoopbackTest && normalized === "127.0.0.1") {
    return [{ address: "127.0.0.1", family: 4 }];
  }
  if (isIpAddress(normalized)) {
    if (isPrivateIp(normalized)) {
      throw new SafeFetchError(
        "Adres wskazuje na prywatny adres IP (blokada SSRF).",
      );
    }
    return [
      { address: normalized, family: normalized.includes(":") ? 6 : 4 },
    ];
  }
  let answers: ResolvedAddress[];
  try {
    answers = await (options.lookupFn ?? defaultLookup)(normalized);
  } catch {
    // Fail closed: an unresolvable host is never fetched.
    throw new SafeFetchError(
      "Nie udało się rozwiązać adresu hosta (blokada SSRF).",
    );
  }
  if (answers.length === 0) {
    throw new SafeFetchError(
      "Host nie rozwiązał się na żaden adres (blokada SSRF).",
    );
  }
  for (const answer of answers) {
    if (isPrivateIp(answer.address)) {
      throw new SafeFetchError(
        "Host rozwiązuje się na prywatny adres IP (blokada SSRF).",
      );
    }
  }
  return answers;
}

export interface SafeFetchResponse {
  status: number;
  ok: boolean;
  text: string;
  json(): unknown;
}

export interface SafeFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Explicit e2e opt-in for a loopback capture server. */
  allowLoopbackTest?: boolean;
  lookupFn?: LookupFn;
}

export async function safeFetchHttps(
  url: URL,
  init: SafeFetchInit = {},
): Promise<SafeFetchResponse> {
  const loopbackTest =
    init.allowLoopbackTest === true && url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(loopbackTest && url.protocol === "http:")) {
    throw new SafeFetchError("Adres wychodzący musi używać HTTPS.");
  }
  if (url.username || url.password) {
    throw new SafeFetchError("Adres wychodzący nie może zawierać danych logowania.");
  }
  const addresses = await resolvePublicAddresses(url.hostname, {
    allowLoopbackTest: init.allowLoopbackTest,
    lookupFn: init.lookupFn,
  });
  const pinned = addresses[0];
  const timeoutMs = init.timeoutMs ?? 10_000;
  const maxBytes = init.maxResponseBytes ?? 5 * 1024 * 1024;
  const body = init.body ?? "";
  return new Promise<SafeFetchResponse>((resolve, reject) => {
    const req = (loopbackTest && url.protocol === "http:" ? httpRequest : httpsRequest)(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : url.protocol === "http:" ? 80 : 443,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? "GET",
        headers: {
          ...init.headers,
          ...(body
            ? { "content-length": String(Buffer.byteLength(body)) }
            : {}),
        },
        servername: isIpAddress(url.hostname) ? undefined : url.hostname,
        // Pin the connection to the validated address: the socket
        // layer never re-resolves, so rebinding cannot swap in a
        // private address between check and connect.
        lookup: (_host, _opts, callback) => {
          callback(null, pinned.address, pinned.family);
        },
        timeout: timeoutMs,
        rejectUnauthorized: !init.allowLoopbackTest,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > maxBytes) {
            req.destroy(
              new SafeFetchError("Odpowiedź zewnętrzna przekracza limit rozmiaru."),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const status = res.statusCode ?? 0;
          resolve({
            status,
            ok: status >= 200 && status < 300,
            text,
            json: () => JSON.parse(text) as unknown,
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Przekroczono czas oczekiwania (${timeoutMs} ms).`));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
