import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  S3Client,
  StorageConfigError,
  s3ConfigFromEnv,
  type S3ListedObject,
  type S3ObjectHead,
} from "../storage/s3.ts";

/**
 * Document storage behind an interface. Two adapters:
 *  - local filesystem (development, single-node staging),
 *  - S3-compatible object storage (production; P0-4).
 * Selected by STORAGE_BACKEND=local|s3. Choosing s3 without complete
 * configuration is a loud startup error — never a silent fallback to
 * local disk, which would lose documents on the next redeploy.
 * Keys are tenant-scoped and content-addressed (see storageKeyFor) and
 * traversal-proof on both adapters.
 */
export interface DocumentStorage {
  /** Store bytes under key. Returns false when the key already existed. */
  put(key: string, bytes: Uint8Array): Promise<boolean>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  head(key: string): Promise<S3ObjectHead | null>;
  list(prefix?: string): Promise<S3ListedObject[]>;
  /**
   * Short-lived presigned GET URL (S3 only). For handing one document
   * to a browser for minutes; never a permanent link.
   */
  presignedGetUrl(key: string, ttlSeconds?: number): string;
}

export function assertSafeStorageKey(key: string): void {
  if (
    !key ||
    key.startsWith("/") ||
    key.includes("\\") ||
    key.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new Error(`Unsafe storage key: ${key}`);
  }
}

export class LocalDocumentStorage implements DocumentStorage {
  private readonly root: string;

  constructor(root?: string) {
    this.root = path.resolve(
      root ?? process.env.DOCUMENT_STORAGE_DIR ?? ".data/documents",
    );
  }

  /** Resolve a storage key inside the root; traversal outside is rejected. */
  private resolveKey(key: string): string {
    assertSafeStorageKey(key);
    const resolved = path.resolve(this.root, key);
    if (!resolved.startsWith(this.root + path.sep)) {
      throw new Error(`Storage key escapes the storage root: ${key}`);
    }
    return resolved;
  }

  async put(key: string, bytes: Uint8Array): Promise<boolean> {
    const target = this.resolveKey(key);
    if (await this.exists(key)) return false;
    await mkdir(path.dirname(target), { recursive: true });
    // Atomic write: a crash never leaves a truncated document under the
    // final key; readers see either nothing or the complete file.
    const temporary = `${target}.tmp-${randomUUID()}`;
    try {
      await writeFile(temporary, bytes, { flag: "wx" });
      await rename(temporary, target);
      return true;
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.resolveKey(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolveKey(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await stat(this.resolveKey(key))).isFile();
    } catch {
      return false;
    }
  }

  async head(key: string): Promise<S3ObjectHead | null> {
    try {
      const info = await stat(this.resolveKey(key));
      if (!info.isFile()) return null;
      return {
        sizeBytes: info.size,
        etag: null,
        sha256: null,
        lastModified: info.mtime.toISOString(),
      };
    } catch {
      return null;
    }
  }

  async list(prefix = ""): Promise<S3ListedObject[]> {
    const base = prefix ? this.resolveKey(prefix.replace(/\/$/, "")) : this.root;
    const objects: S3ListedObject[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile() && !entry.name.includes(".tmp-")) {
          const info = await stat(full);
          objects.push({
            key: path.relative(this.root, full).split(path.sep).join("/"),
            sizeBytes: info.size,
            lastModified: info.mtime.toISOString(),
          });
        }
      }
    };
    await walk(base);
    return objects
      .filter((object) => object.key.startsWith(prefix))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  presignedGetUrl(): string {
    throw new StorageConfigError(
      "Presigned URL jest dostępny tylko dla magazynu S3 (STORAGE_BACKEND=s3); magazyn lokalny serwuje dokumenty wyłącznie przez API aplikacji.",
    );
  }
}

export class S3DocumentStorage implements DocumentStorage {
  private readonly client: S3Client;

  constructor(client: S3Client) {
    this.client = client;
  }

  async put(key: string, bytes: Uint8Array): Promise<boolean> {
    assertSafeStorageKey(key);
    // Content-addressed keys: an existing object under this key holds
    // the same bytes by construction, so "already existed" is exact.
    if (await this.client.exists(key)) return false;
    await this.client.put(key, bytes);
    return true;
  }

  async get(key: string): Promise<Buffer> {
    assertSafeStorageKey(key);
    // S3Client verifies the stored SHA-256 checksum on every read.
    return this.client.get(key);
  }

  async delete(key: string): Promise<void> {
    assertSafeStorageKey(key);
    await this.client.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    assertSafeStorageKey(key);
    return this.client.exists(key);
  }

  async head(key: string): Promise<S3ObjectHead | null> {
    assertSafeStorageKey(key);
    return this.client.head(key);
  }

  async list(prefix = ""): Promise<S3ListedObject[]> {
    return this.client.list(prefix);
  }

  presignedGetUrl(key: string, ttlSeconds?: number): string {
    assertSafeStorageKey(key);
    return this.client.presignedGetUrl(key, ttlSeconds);
  }
}

export type StorageBackend = "local" | "s3";

export function storageBackendFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): StorageBackend {
  const raw = (env.STORAGE_BACKEND ?? "local").trim().toLowerCase();
  if (raw === "local" || raw === "s3") return raw;
  throw new StorageConfigError(
    `STORAGE_BACKEND ma nieznaną wartość „${raw}” (dozwolone: local, s3).`,
  );
}

export function createDocumentStorage(
  env: NodeJS.ProcessEnv = process.env,
): DocumentStorage {
  if (storageBackendFromEnv(env) === "s3") {
    // Throws StorageConfigError with the missing variables when the S3
    // configuration is incomplete — by design, no silent local fallback.
    return new S3DocumentStorage(new S3Client(s3ConfigFromEnv(env, "S3")));
  }
  return new LocalDocumentStorage(env.DOCUMENT_STORAGE_DIR);
}

let storage: DocumentStorage | undefined;

export function getDocumentStorage(): DocumentStorage {
  storage ??= createDocumentStorage();
  return storage;
}
