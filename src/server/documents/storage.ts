import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Document storage behind an interface. The local filesystem adapter serves
 * development and single-node deployments; production will use an
 * S3-compatible object storage adapter behind this same interface, without
 * changing intake, deduplication or Evidence ID logic.
 */
export interface DocumentStorage {
  /** Store bytes under key. Returns false when the key already existed. */
  put(key: string, bytes: Uint8Array): Promise<boolean>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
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
    if (
      !key ||
      key.startsWith("/") ||
      key.includes("\\") ||
      key.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      throw new Error(`Unsafe storage key: ${key}`);
    }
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
}

let storage: DocumentStorage | undefined;

export function getDocumentStorage(): DocumentStorage {
  storage ??= new LocalDocumentStorage();
  return storage;
}
