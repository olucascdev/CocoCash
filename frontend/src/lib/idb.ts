// Wrapper mínimo de IndexedDB (D-14). Stores:
// - outbox: VoiceOutboxItem (keyPath operationId, índice ownerId)
// - cache:  snapshots de dados por conta ({ key: `${ownerId}:${name}`, ownerId, updatedAt, data })
// - meta:   { key: "profile", value: {id,name,email} } — nunca tokens (D-13)

export const DB_NAME = "cococash";
export const DB_VERSION = 1;

export class StorageError extends Error {
  code: "quota" | "unavailable" | "failed";
  constructor(code: StorageError["code"], message: string) {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;

function toStorageError(err: unknown): StorageError {
  if (err instanceof StorageError) return err;
  const name = (err as { name?: string })?.name;
  if (name === "QuotaExceededError") {
    return new StorageError("quota", "Sem espaço no aparelho para salvar o áudio.");
  }
  return new StorageError("failed", "Não foi possível salvar no aparelho.");
}

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new StorageError("unavailable", "Armazenamento local indisponível neste navegador."));
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(toStorageError(e));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      // Migrações aditivas apenas: atualizar o app nunca apaga a outbox.
      if (!db.objectStoreNames.contains("outbox")) {
        const s = db.createObjectStore("outbox", { keyPath: "operationId" });
        s.createIndex("ownerId", "ownerId", { unique: false });
      }
      if (!db.objectStoreNames.contains("cache")) {
        const s = db.createObjectStore("cache", { keyPath: "key" });
        s.createIndex("ownerId", "ownerId", { unique: false });
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(toStorageError(req.error));
    req.onblocked = () => reject(new StorageError("unavailable", "Feche outras abas do CocoCash e tente novamente."));
  }).catch((e) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

type StoreName = "outbox" | "cache" | "meta";

/** Executa `fn` numa transação e resolve só quando ela for confirmada (durável). */
export async function withStore<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T> {
  const db = await openDB();
  return new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(store, mode, { durability: "strict" } as IDBTransactionOptions);
    } catch (e) {
      reject(toStorageError(e));
      return;
    }
    let result: T;
    let req: IDBRequest<T> | void;
    try {
      req = fn(tx.objectStore(store));
    } catch (e) {
      tx.abort();
      reject(toStorageError(e));
      return;
    }
    if (req) req.onsuccess = () => (result = (req as IDBRequest<T>).result);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(toStorageError(tx.error));
    tx.onabort = () => reject(toStorageError(tx.error));
  });
}

export function idbGet<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  return withStore<T | undefined>(store, "readonly", (s) => s.get(key) as IDBRequest<T | undefined>);
}

export function idbPut<T>(store: StoreName, value: T): Promise<void> {
  return withStore<IDBValidKey>(store, "readwrite", (s) => s.put(value)).then(() => undefined);
}

export function idbDelete(store: StoreName, key: IDBValidKey): Promise<void> {
  return withStore<undefined>(store, "readwrite", (s) => s.delete(key)).then(() => undefined);
}

export function idbGetAllByOwner<T>(store: "outbox" | "cache", ownerId: string): Promise<T[]> {
  return withStore<T[]>(store, "readonly", (s) => s.index("ownerId").getAll(ownerId) as IDBRequest<T[]>);
}

export function idbGetAll<T>(store: StoreName): Promise<T[]> {
  return withStore<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>);
}

/** Pede armazenamento persistente (best-effort). Retorna se foi concedido. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/** Somente para testes. */
export function _resetDBForTests() {
  dbPromise = null;
}
