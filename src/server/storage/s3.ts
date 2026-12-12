import {
  presignUrl,
  sha256Base64,
  sha256Hex,
  signRequest,
  uriEncode,
  type SigV4Credentials,
} from "./sigv4.ts";

/**
 * Minimal S3-compatible object storage client (AWS S3, MinIO,
 * Cloudflare R2, Hetzner Object Storage…) over SigV4-signed HTTPS.
 * Only the operations SALDO needs: put/get/head/delete/list/presign.
 * Secrets come from the environment only — never from code or the DB.
 */

export interface S3Config {
  readonly bucket: string;
  readonly region: string;
  readonly credentials: SigV4Credentials;
  /** Custom endpoint, e.g. https://fsn1.your-objectstorage.com or MinIO. */
  readonly endpoint?: string;
  /** Path-style addressing (endpoint/bucket/key) — MinIO and most non-AWS. */
  readonly forcePathStyle: boolean;
  /** Optional key prefix inside the bucket, e.g. "saldo-prod". */
  readonly prefix?: string;
  readonly timeoutMs?: number;
}

export class S3Error extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
  get notFound(): boolean {
    return this.status === 404 || this.code === "NoSuchKey";
  }
}

export class StorageConfigError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
  }
}

export interface S3ObjectHead {
  readonly sizeBytes: number;
  readonly etag: string | null;
  readonly sha256: string | null;
  readonly lastModified: string | null;
}

export interface S3ListedObject {
  readonly key: string;
  readonly sizeBytes: number;
  readonly lastModified: string | null;
}

/**
 * Read S3 configuration from the environment. `prefix` selects the env
 * namespace ("S3" for documents, "BACKUP_S3" for backups); backup
 * settings fall back to the document ones so a single bucket with two
 * prefixes also works. Missing required values are a loud configuration
 * error — never a silent fallback to local disk.
 */
export function s3ConfigFromEnv(
  env: NodeJS.ProcessEnv,
  namespace: "S3" | "BACKUP_S3" = "S3",
): S3Config {
  const get = (name: string): string | undefined => {
    const own = env[`${namespace}_${name}`]?.trim();
    if (own) return own;
    if (namespace !== "S3") {
      const fallback = env[`S3_${name}`]?.trim();
      if (fallback) return fallback;
    }
    return undefined;
  };
  const bucket = get("BUCKET");
  const accessKeyId = get("ACCESS_KEY_ID");
  const secretAccessKey = get("SECRET_ACCESS_KEY");
  const missing = [
    !bucket && `${namespace}_BUCKET`,
    !accessKeyId && `${namespace}_ACCESS_KEY_ID`,
    !secretAccessKey && `${namespace}_SECRET_ACCESS_KEY`,
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new StorageConfigError(
      `Magazyn S3 nie jest skonfigurowany: brakuje zmiennych ${missing.join(", ")}. ` +
        "Uzupełnij konfigurację albo świadomie wybierz STORAGE_BACKEND=local (tylko dev/staging).",
    );
  }
  const endpoint = get("ENDPOINT");
  const pathStyleRaw = get("FORCE_PATH_STYLE");
  return {
    bucket: bucket as string,
    region: get("REGION") ?? "eu-central-1",
    credentials: {
      accessKeyId: accessKeyId as string,
      secretAccessKey: secretAccessKey as string,
      sessionToken: get("SESSION_TOKEN"),
    },
    endpoint,
    // Non-AWS endpoints almost always need path style; AWS virtual-hosted
    // is the default there. Explicit env always wins.
    forcePathStyle:
      pathStyleRaw !== undefined
        ? pathStyleRaw === "true"
        : endpoint !== undefined,
    prefix: get("PREFIX")?.replace(/^\/+|\/+$/g, "") || undefined,
  };
}

function xmlUnescape(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlTag(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? xmlUnescape(match[1]) : null;
}

export class S3Client {
  private readonly config: S3Config;
  private readonly fetchImpl: typeof fetch;

  constructor(config: S3Config, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  get bucket(): string {
    return this.config.bucket;
  }

  private fullKey(key: string): string {
    const clean = key.replace(/^\/+/, "");
    return this.config.prefix ? `${this.config.prefix}/${clean}` : clean;
  }

  private stripPrefix(key: string): string {
    if (this.config.prefix && key.startsWith(`${this.config.prefix}/`)) {
      return key.slice(this.config.prefix.length + 1);
    }
    return key;
  }

  private objectUrl(key: string): URL {
    const encodedKey = this.fullKey(key)
      .split("/")
      .map((segment) => uriEncode(segment))
      .join("/");
    if (this.config.forcePathStyle) {
      const base = (this.config.endpoint ?? `https://s3.${this.config.region}.amazonaws.com`).replace(/\/+$/, "");
      return new URL(`${base}/${uriEncode(this.config.bucket)}/${encodedKey}`);
    }
    if (this.config.endpoint) {
      const endpoint = new URL(this.config.endpoint);
      endpoint.hostname = `${this.config.bucket}.${endpoint.hostname}`;
      endpoint.pathname = `/${encodedKey}`;
      return endpoint;
    }
    return new URL(
      `https://${this.config.bucket}.s3.${this.config.region}.amazonaws.com/${encodedKey}`,
    );
  }

  private bucketUrl(): URL {
    if (this.config.forcePathStyle) {
      const base = (this.config.endpoint ?? `https://s3.${this.config.region}.amazonaws.com`).replace(/\/+$/, "");
      return new URL(`${base}/${uriEncode(this.config.bucket)}`);
    }
    if (this.config.endpoint) {
      const endpoint = new URL(this.config.endpoint);
      endpoint.hostname = `${this.config.bucket}.${endpoint.hostname}`;
      endpoint.pathname = "/";
      return endpoint;
    }
    return new URL(
      `https://${this.config.bucket}.s3.${this.config.region}.amazonaws.com/`,
    );
  }

  private async request(
    method: string,
    url: URL,
    options: {
      body?: Uint8Array;
      headers?: Record<string, string>;
      payloadHash?: string;
    } = {},
  ): Promise<Response> {
    const payloadHash =
      options.payloadHash ?? sha256Hex(options.body ?? new Uint8Array());
    let lastError: unknown;
    // Idempotent operations only (put of identical content-addressed
    // bytes, get/head/delete/list) — a bounded retry on 5xx/network is
    // safe and never duplicates an effect.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const signed = signRequest({
        method,
        url,
        headers: options.headers,
        payloadHash,
        region: this.config.region,
        service: "s3",
        credentials: this.config.credentials,
      });
      try {
        const response = await this.fetchImpl(url, {
          method,
          headers: {
            ...signed.headers,
            ...(options.body
              ? { "content-length": String(options.body.byteLength) }
              : {}),
          },
          body: options.body ? Buffer.from(options.body) : undefined,
          signal: AbortSignal.timeout(this.config.timeoutMs ?? 30_000),
        });
        if (response.status >= 500 && attempt < 2) {
          await response.arrayBuffer().catch(() => undefined);
          await new Promise((resolve) =>
            setTimeout(resolve, 250 * 2 ** attempt),
          );
          continue;
        }
        return response;
      } catch (error) {
        lastError = error;
        if (attempt < 2) {
          await new Promise((resolve) =>
            setTimeout(resolve, 250 * 2 ** attempt),
          );
          continue;
        }
      }
    }
    throw new S3Error(
      502,
      "NetworkError",
      `Magazyn S3 niedostępny (${method} ${url.host}): ${lastError instanceof Error ? lastError.message : "błąd sieci"}`,
    );
  }

  private async throwForStatus(
    response: Response,
    operation: string,
  ): Promise<never> {
    const text = await response.text().catch(() => "");
    const code = xmlTag(text, "Code") ?? `HTTP${response.status}`;
    const message = xmlTag(text, "Message") ?? text.slice(0, 200);
    throw new S3Error(
      response.status,
      code,
      `S3 ${operation} nie powiodło się (${code}): ${message}`,
    );
  }

  async put(
    key: string,
    bytes: Uint8Array,
    options: { contentType?: string } = {},
  ): Promise<{ sha256: string }> {
    const sha256 = sha256Hex(bytes);
    const response = await this.request("PUT", this.objectUrl(key), {
      body: bytes,
      headers: {
        "content-type": options.contentType ?? "application/octet-stream",
        // Server-side integrity: S3 rejects the upload when the bytes do
        // not match this checksum; the hex copy in metadata lets readers
        // verify again after download.
        "x-amz-checksum-sha256": sha256Base64(bytes),
        "x-amz-meta-sha256": sha256,
      },
    });
    if (!response.ok) await this.throwForStatus(response, "PUT");
    await response.arrayBuffer().catch(() => undefined);
    return { sha256 };
  }

  async get(key: string): Promise<Buffer> {
    const response = await this.request("GET", this.objectUrl(key));
    if (!response.ok) await this.throwForStatus(response, "GET");
    const bytes = Buffer.from(await response.arrayBuffer());
    const expectedHex = response.headers.get("x-amz-meta-sha256");
    const expectedBase64 = response.headers.get("x-amz-checksum-sha256");
    const actualHex = sha256Hex(bytes);
    if (expectedHex && expectedHex.toLowerCase() !== actualHex) {
      throw new S3Error(
        502,
        "ChecksumMismatch",
        `Integralność obiektu S3 naruszona dla klucza ${key}: oczekiwano sha256 ${expectedHex}, otrzymano ${actualHex}. Obiekt nie został użyty.`,
      );
    }
    if (
      !expectedHex &&
      expectedBase64 &&
      expectedBase64 !== sha256Base64(bytes)
    ) {
      throw new S3Error(
        502,
        "ChecksumMismatch",
        `Integralność obiektu S3 naruszona dla klucza ${key} (checksum nagłówkowy). Obiekt nie został użyty.`,
      );
    }
    return bytes;
  }

  async head(key: string): Promise<S3ObjectHead | null> {
    const response = await this.request("HEAD", this.objectUrl(key));
    if (response.status === 404) return null;
    if (!response.ok) await this.throwForStatus(response, "HEAD");
    return {
      sizeBytes: Number(response.headers.get("content-length") ?? 0),
      etag: response.headers.get("etag"),
      sha256: response.headers.get("x-amz-meta-sha256"),
      lastModified: response.headers.get("last-modified"),
    };
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null;
  }

  async delete(key: string): Promise<void> {
    const response = await this.request("DELETE", this.objectUrl(key));
    if (!response.ok && response.status !== 404) {
      await this.throwForStatus(response, "DELETE");
    }
    await response.arrayBuffer().catch(() => undefined);
  }

  async list(prefix = ""): Promise<S3ListedObject[]> {
    const objects: S3ListedObject[] = [];
    let continuationToken: string | undefined;
    do {
      const url = this.bucketUrl();
      url.searchParams.set("list-type", "2");
      const fullPrefix = this.fullKey(prefix);
      if (fullPrefix) url.searchParams.set("prefix", fullPrefix);
      if (continuationToken) {
        url.searchParams.set("continuation-token", continuationToken);
      }
      const response = await this.request("GET", url);
      if (!response.ok) await this.throwForStatus(response, "LIST");
      const xml = await response.text();
      for (const block of xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? []) {
        const key = xmlTag(block, "Key");
        if (!key) continue;
        objects.push({
          key: this.stripPrefix(key),
          sizeBytes: Number(xmlTag(block, "Size") ?? 0),
          lastModified: xmlTag(block, "LastModified"),
        });
      }
      const truncated = xmlTag(xml, "IsTruncated") === "true";
      continuationToken = truncated
        ? (xmlTag(xml, "NextContinuationToken") ?? undefined)
        : undefined;
    } while (continuationToken);
    return objects;
  }

  /**
   * Short-lived presigned GET URL. Only for handing a single object to a
   * browser/download for minutes — never a permanent link. TTL is
   * clamped to 15 minutes so a caller cannot mint a durable URL.
   */
  presignedGetUrl(key: string, ttlSeconds = 300): string {
    const ttl = Math.min(900, Math.max(30, Math.floor(ttlSeconds)));
    return presignUrl({
      method: "GET",
      url: this.objectUrl(key),
      region: this.config.region,
      service: "s3",
      credentials: this.config.credentials,
      expiresSeconds: ttl,
    });
  }
}
