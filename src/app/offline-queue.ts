"use client";

/**
 * Browser offline queue (IndexedDB). Only safe items live here — a
 * note, a document-draft title or a task — never financial writes or
 * data: financial operations are forbidden offline by product rule
 * and are rejected server-side with an explicit message
 * (src/domain/pwa.ts), never queued or faked. Items sync to
 * POST /api/offline/sync when connectivity returns; the server is
 * idempotent by client mutation id and reports conflicts instead of
 * overwriting, so a conflicted item stays in the queue flagged for
 * the user's decision. Until synced, the UI labels every item
 * „Oczekuje na synchronizację”.
 */

export interface QueuedItem {
  id: string;
  kind: "note" | "document-draft" | "task";
  text: string;
  createdAt: string;
  conflict?: boolean;
}

const DB_NAME = "saldo-offline";
const STORE = "queue";
export const QUEUE_CHANGED_EVENT = "saldo-offline-queue-changed";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

function announce(): void {
  window.dispatchEvent(new Event(QUEUE_CHANGED_EVENT));
}

export async function listQueue(): Promise<QueuedItem[]> {
  if (typeof indexedDB === "undefined") return [];
  const items = await withStore<QueuedItem[]>("readonly", (store) =>
    store.getAll() as IDBRequest<QueuedItem[]>,
  );
  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function enqueue(
  kind: QueuedItem["kind"],
  text: string,
): Promise<QueuedItem> {
  const item: QueuedItem = {
    id: crypto.randomUUID(),
    kind,
    text: text.trim().slice(0, 2000),
    createdAt: new Date().toISOString(),
  };
  await withStore("readwrite", (store) => store.put(item));
  announce();
  // Best-effort Background Sync; the online event is the fallback.
  try {
    const registration = await navigator.serviceWorker?.ready;
    await (
      registration as ServiceWorkerRegistration & {
        sync?: { register(tag: string): Promise<void> };
      }
    )?.sync?.register("saldo-offline-queue");
  } catch {
    /* Background Sync unsupported — online listener covers it. */
  }
  return item;
}

export async function removeFromQueue(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id));
  announce();
}

export interface SyncReport {
  synced: number;
  conflicts: number;
  remaining: number;
}

/** Push the queue to the server; keep conflicts and failures queued. */
export async function syncQueue(): Promise<SyncReport> {
  const items = (await listQueue()).filter((item) => !item.conflict);
  if (items.length === 0) {
    return { synced: 0, conflicts: 0, remaining: (await listQueue()).length };
  }
  const response = await fetch("/api/offline/sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      items: items.map(({ id, kind, text, createdAt }) => ({
        id,
        kind,
        text,
        createdAt,
      })),
    }),
  });
  if (!response.ok) {
    throw new Error(`offline sync failed: ${response.status}`);
  }
  const data = (await response.json()) as {
    results: { id: string; outcome: string }[];
  };
  let synced = 0;
  let conflicts = 0;
  for (const result of data.results) {
    if (result.outcome === "conflict") {
      conflicts += 1;
      const item = items.find((entry) => entry.id === result.id);
      if (item) {
        await withStore("readwrite", (store) =>
          store.put({ ...item, conflict: true }),
        );
      }
    } else {
      synced += 1;
      await withStore("readwrite", (store) => store.delete(result.id));
    }
  }
  announce();
  return { synced, conflicts, remaining: (await listQueue()).length };
}
