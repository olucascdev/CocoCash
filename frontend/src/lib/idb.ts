// Wrapper mínimo de IndexedDB (D-14). Stores:
// - outbox: VoiceOutboxItem (keyPath operationId, índice ownerId)
// - cache:  snapshots de dados por conta ({ key: `${ownerId}:${name}`, ownerId, updatedAt, data })
// - meta:   { key: "profile", value: {id,name,email} } — nunca tokens (D-13)
// - diag:   etapas da fila por operation_id (v2, TASK-048) — sem áudio, texto, valor ou token
// Toda operação tem prazo (IDB_TIMEOUT_MS): em vez de pendurar, falha com StorageError.

export const DB_NAME = "cococash";
export const DB_VERSION = 2;
export const IDB_TIMEOUT_MS = 10_000;

export class StorageError extends Error {
  code: "quota" | "unavailable" | "failed" | "timeout";
  constructor(code: StorageError["code"], message: string) {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;
let idbTimeoutMs = IDB_TIMEOUT_MS;

function storageTimeout(): StorageError {
  return new StorageError("timeout", "O armazenamento do aparelho não respondeu a tempo.");
}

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
      if (!db.objectStoreNames.contains("diag")) {
        const s = db.createObjectStore("diag", { keyPath: "id", autoIncrement: true });
        s.createIndex("operationId", "operationId", { unique: false });
      }
    };
    const timer = setTimeout(() => {
      reject(storageTimeout());
      // se abrir depois, fecha: a próxima chamada tenta de novo do zero
      req.onsuccess = () => req.result.close();
    }, idbTimeoutMs);
    req.onsuccess = () => {
      clearTimeout(timer);
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      clearTimeout(timer);
      reject(toStorageError(req.error));
    };
    req.onblocked = () => {
      clearTimeout(timer);
      reject(new StorageError("unavailable", "Feche outras abas do CocoCash e tente novamente."));
    };
  }).catch((e) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

export type StoreName = "outbox" | "cache" | "meta" | "diag";

/**
 * Executa `fn` numa transação e resolve só quando ela for confirmada (durável).
 * Com prazo: se a transação não concluir em IDB_TIMEOUT_MS, aborta e falha.
 */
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
    const timer = setTimeout(() => {
      try {
        tx.abort();
      } catch {
        /* já terminou */
      }
      reject(storageTimeout());
    }, idbTimeoutMs);
    let result: T;
    let req: IDBRequest<T> | void;
    try {
      req = fn(tx.objectStore(store));
    } catch (e) {
      clearTimeout(timer);
      try {
        tx.abort();
      } catch {
        /* ignore */
      }
      reject(toStorageError(e));
      return;
    }
    if (req) req.onsuccess = () => (result = (req as IDBRequest<T>).result);
    tx.oncomplete = () => {
      clearTimeout(timer);
      resolve(result);
    };
    tx.onerror = () => {
      clearTimeout(timer);
      reject(toStorageError(tx.error));
    };
    tx.onabort = () => {
      clearTimeout(timer);
      reject(toStorageError(tx.error));
    };
  });
}

/**
 * Lê, transforma e grava na MESMA transação (sem janela para outra escrita no meio,
 * ex.: descarte removendo o item enquanto o envio atualiza o estado). Se o registro
 * não existir, nada é gravado e o resultado é undefined.
 */
export async function idbUpdate<T>(
  store: StoreName,
  key: IDBValidKey,
  patch: (cur: T) => T,
): Promise<T | undefined> {
  let next: T | undefined;
  await withStore<undefined>(store, "readwrite", (s) => {
    const r = s.get(key) as IDBRequest<T | undefined>;
    r.onsuccess = () => {
      if (r.result === undefined) return;
      next = patch(r.result);
      s.put(next);
    };
  });
  return next;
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

/**
 * Apaga `key` só se `pred(atual)` for verdadeiro, na MESMA transação (decisão e
 * remoção atômicas, serializadas com escritas de outras abas).
 */
export async function idbDeleteIf<T>(
  store: StoreName,
  key: IDBValidKey,
  pred: (cur: T) => boolean,
): Promise<"deleted" | "missing" | "kept"> {
  let out: "deleted" | "missing" | "kept" = "missing";
  await withStore<undefined>(store, "readwrite", (s) => {
    const r = s.get(key) as IDBRequest<T | undefined>;
    r.onsuccess = () => {
      if (r.result === undefined) return;
      if (pred(r.result)) {
        s.delete(key);
        out = "deleted";
      } else out = "kept";
    };
  });
  return out;
}

export function idbAdd<T>(store: StoreName, value: T): Promise<void> {
  return withStore<IDBValidKey>(store, "readwrite", (s) => s.add(value)).then(() => undefined);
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
export function _resetDBForTests(opts: { timeoutMs?: number } = {}) {
  dbPromise = null;
  idbTimeoutMs = opts.timeoutMs ?? IDB_TIMEOUT_MS;
}
