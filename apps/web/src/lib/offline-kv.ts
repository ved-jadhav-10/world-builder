/*
 * A small key-value store on the device (IndexedDB), for what this browser keeps so that writing
 * survives having no connection: the text last agreed with the server, offline drafts, copies set
 * aside, and the cached lists. Nothing here ever throws: a browser without IndexedDB (a private
 * window in some browsers) simply remembers nothing, and the page works as it did before.
 *
 * Every key carries the person's id (see offline-keys.ts), and `kvClear` empties the lot when
 * someone signs out or a different person signs in.
 */

const DB_NAME = 'atlas-offline';
const STORE = 'kv';

let opening: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  opening ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => {
        const db = request.result;
        // Another tab asked to delete the database (signing out): let go of it.
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

async function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise<T | undefined>((resolve) => {
    try {
      const request = work(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export const kvGet = <T>(key: string) => run<T>('readonly', (s) => s.get(key) as IDBRequest<T>);

/** True when the value was stored. */
export async function kvSet(key: string, value: unknown): Promise<boolean> {
  return (await run('readwrite', (s) => s.put(value, key))) !== undefined;
}

export const kvDelete = async (key: string): Promise<void> => {
  await run('readwrite', (s) => s.delete(key));
};

/** The keys that start with `prefix`. */
export async function kvKeys(prefix = ''): Promise<string[]> {
  const keys = (await run('readonly', (s) => s.getAllKeys())) ?? [];
  return keys.filter((key): key is string => typeof key === 'string' && key.startsWith(prefix));
}

export const kvClear = async (): Promise<void> => {
  await run('readwrite', (s) => s.clear());
};
