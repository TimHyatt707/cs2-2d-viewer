// Small IndexedDB store: parsed replays (so a demo is parsed once) and the demo folder handle.
const DB = "cs2v";
const VERSION = 1;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("replays")) db.createObjectStore("replays", { keyPath: "key" });
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export interface CachedReplay {
  key: string;
  name: string;
  map: string;
  scoreLine: string;
  rounds: number;
  savedAt: number;
  /** Gzipped replay file. */
  data: ArrayBuffer;
}

export type ReplaySummary = Omit<CachedReplay, "data">;

export const demoKey = (f: { name: string; size: number; lastModified: number }) => `${f.name}:${f.size}:${f.lastModified}`;

const MAX_CACHED = 25;

export async function saveReplay(entry: CachedReplay) {
  try {
    await tx("replays", "readwrite", (s) => s.put(entry));
    const all = await listReplays();
    for (const old of all.slice(MAX_CACHED)) await tx("replays", "readwrite", (s) => s.delete(old.key));
  } catch (e) {
    console.warn("Couldn't cache replay", e);
  }
}

export async function loadReplay(key: string): Promise<CachedReplay | undefined> {
  try {
    return await tx<CachedReplay | undefined>("replays", "readonly", (s) => s.get(key));
  } catch {
    return undefined;
  }
}

export async function deleteReplay(key: string) {
  await tx("replays", "readwrite", (s) => s.delete(key));
}

export async function listReplays(): Promise<ReplaySummary[]> {
  try {
    const all = await tx<CachedReplay[]>("replays", "readonly", (s) => s.getAll());
    return all.map(({ data: _data, ...rest }) => rest).sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export async function getKV<T>(key: string): Promise<T | undefined> {
  try {
    return await tx<T | undefined>("kv", "readonly", (s) => s.get(key));
  } catch {
    return undefined;
  }
}

export async function setKV(key: string, value: unknown) {
  await tx("kv", "readwrite", (s) => s.put(value, key));
}
