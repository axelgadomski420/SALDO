import { createHash, createHmac } from "node:crypto";

/**
 * AWS Signature Version 4 signing, implemented directly on node:crypto.
 *
 * Why not the official AWS SDK: SALDO needs a narrow slice of S3
 * (put/get/head/delete/list/presign) against any S3-compatible endpoint
 * (AWS, MinIO, Cloudflare R2, Hetzner…). The SDK would add dozens of
 * transitive packages to a deliberately small dependency tree for those
 * six operations; SigV4 itself is a stable, documented algorithm. The
 * signer is verified against the official AWS test vector in
 * tests/storage-backup.test.ts and against an independent fake-S3
 * protocol server that re-computes signatures server-side.
 */

export interface SigV4Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
}

export interface SigV4Request {
  readonly method: string;
  readonly url: URL;
  /** Extra headers to sign (lowercase names), e.g. x-amz-meta-sha256. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Hex SHA-256 of the payload, or "UNSIGNED-PAYLOAD" for presigning. */
  readonly payloadHash: string;
  readonly region: string;
  readonly service: string;
  readonly credentials: SigV4Credentials;
  readonly now?: Date;
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function sha256Base64(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("base64");
}

function hmac(key: Uint8Array | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/** RFC 3986 encoding as required by SigV4 (unreserved chars stay literal). */
export function uriEncode(value: string, encodeSlash = true): string {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const char = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-._~]/.test(char) || (char === "/" && !encodeSlash)) {
      out += char;
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return out;
}

/**
 * Canonical URI for S3: each path segment is encoded once, slashes stay.
 * The URL pathname arrives percent-encoded, so decode first to avoid
 * double-encoding keys that contain e.g. spaces or Polish characters.
 */
export function canonicalUri(pathname: string): string {
  if (!pathname) return "/";
  return pathname
    .split("/")
    .map((segment) => {
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        /* keep raw segment */
      }
      return uriEncode(decoded);
    })
    .join("/");
}

export function canonicalQueryString(url: URL): string {
  const pairs: [string, string][] = [];
  url.searchParams.forEach((value, name) => pairs.push([name, value]));
  return pairs
    .map(([name, value]) => [uriEncode(name), uriEncode(value)] as const)
    .sort(([aName, aValue], [bName, bValue]) =>
      aName === bName
        ? aValue < bValue
          ? -1
          : aValue > bValue
            ? 1
            : 0
        : aName < bName
          ? -1
          : 1,
    )
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

export function amzDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

export interface SignedRequest {
  readonly headers: Record<string, string>;
  readonly canonicalRequest: string;
  readonly signature: string;
  readonly signedHeaders: string;
  readonly credentialScope: string;
}

/**
 * Sign a request for header-based auth. Returns the headers to send
 * (Authorization, X-Amz-Date, X-Amz-Content-Sha256 for S3, plus the
 * caller's extra signed headers).
 */
export function signRequest(input: SigV4Request): SignedRequest {
  const now = input.now ?? new Date();
  const { amzDate: dateTime, dateStamp } = amzDate(now);
  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;

  const headers: Record<string, string> = {
    host: input.url.host,
    "x-amz-date": dateTime,
  };
  if (input.service === "s3") {
    headers["x-amz-content-sha256"] = input.payloadHash;
  }
  if (input.credentials.sessionToken) {
    headers["x-amz-security-token"] = input.credentials.sessionToken;
  }
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    headers[name.toLowerCase()] = value.trim();
  }

  const signedHeaderNames = Object.keys(headers).sort();
  const canonicalHeaders =
    signedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join("");
  const signedHeaders = signedHeaderNames.join(";");
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri(input.url.pathname),
    canonicalQueryString(input.url),
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    dateTime,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signature = computeSignature(
    input.credentials.secretAccessKey,
    dateStamp,
    input.region,
    input.service,
    stringToSign,
  );

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {
    authorization,
    "x-amz-date": dateTime,
  };
  if (input.service === "s3") {
    outHeaders["x-amz-content-sha256"] = input.payloadHash;
  }
  if (input.credentials.sessionToken) {
    outHeaders["x-amz-security-token"] = input.credentials.sessionToken;
  }
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    outHeaders[name.toLowerCase()] = value;
  }
  return {
    headers: outHeaders,
    canonicalRequest,
    signature,
    signedHeaders,
    credentialScope,
  };
}

export function computeSignature(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string,
  stringToSign: string,
): string {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  return createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");
}

/**
 * Presigned URL (query-string auth). Short TTL only — callers pass
 * minutes, never days; the URL grants read access to anyone holding it.
 */
export function presignUrl(input: {
  method: string;
  url: URL;
  region: string;
  service: string;
  credentials: SigV4Credentials;
  expiresSeconds: number;
  now?: Date;
}): string {
  const now = input.now ?? new Date();
  const { amzDate: dateTime, dateStamp } = amzDate(now);
  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const url = new URL(input.url.toString());
  url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  url.searchParams.set(
    "X-Amz-Credential",
    `${input.credentials.accessKeyId}/${credentialScope}`,
  );
  url.searchParams.set("X-Amz-Date", dateTime);
  url.searchParams.set("X-Amz-Expires", String(input.expiresSeconds));
  url.searchParams.set("X-Amz-SignedHeaders", "host");
  if (input.credentials.sessionToken) {
    url.searchParams.set("X-Amz-Security-Token", input.credentials.sessionToken);
  }
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri(url.pathname),
    canonicalQueryString(url),
    `host:${url.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    dateTime,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = computeSignature(
    input.credentials.secretAccessKey,
    dateStamp,
    input.region,
    input.service,
    stringToSign,
  );
  url.searchParams.set("X-Amz-Signature", signature);
  return url.toString();
}
