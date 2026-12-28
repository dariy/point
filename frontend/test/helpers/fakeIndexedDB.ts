/**
 * An in-memory stand-in for the `indexedDB` global, for the offline store and
 * the sync engine.
 *
 * Node has no IndexedDB. This fake holds only what those modules use:
 * `open()` with `onupgradeneeded`, `objectStoreNames.contains`,
 * `createObjectStore` with a key path (a string or an array of strings),
 * transactions over one or more stores, and `get`, `getAll`, `put`, `delete`
 * and `clear` on a store.
 *
 * A transaction completes the way a real one does: after its last request
 * finished and no new request came in the same turn. So code that awaits a
 * `get` inside a transaction and then calls `put` keeps the transaction open.
 *
 * `fail` makes the next request of a kind fail, to reach the error paths.
 */

type Row = Record<string, unknown>;

interface FakeRequest<T = unknown> {
  result?: T;
  error?: Error | null;
  onsuccess?: (() => void) | null;
  onerror?: (() => void) | null;
  onupgradeneeded?: (() => void) | null;
}

interface FakeStore {
  keyPath: string | string[];
  rows: Map<string, Row>;
}

export interface FakeIndexedDB {
  /** The stores, by name. A test reads them back or seeds them. */
  stores: Map<string, FakeStore>;
  /** Times `open()` ran the upgrade callback. */
  upgrades: number;
  /** Create a store (if missing) and put `rows` in it. */
  seed(name: string, keyPath: string | string[], rows: object[]): void;
  /** The rows of a store, in insert order. */
  rows(name: string): Row[];
  /** Make the next `open`, request or transaction commit fail. */
  fail: { open: boolean; request: boolean; commit: boolean };
  restore(): void;
}

const keyOf = (keyPath: string | string[], value: unknown) =>
  JSON.stringify(Array.isArray(keyPath) ? keyPath.map(k => (value as Row)[k]) : (value as Row)[keyPath]);

export function installFakeIndexedDB(): FakeIndexedDB {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const stores = new Map<string, FakeStore>();
  let version = 0;

  const fake: FakeIndexedDB = {
    stores,
    upgrades: 0,
    fail: { open: false, request: false, commit: false },
    seed(name, keyPath, rows) {
      if (!stores.has(name)) stores.set(name, { keyPath, rows: new Map() });
      const s = stores.get(name) as FakeStore;
      for (const r of rows) s.rows.set(keyOf(s.keyPath, r), structuredClone(r) as Row);
      version = Math.max(version, 1);
    },
    rows(name) {
      return [...(stores.get(name)?.rows.values() ?? [])];
    },
    restore() {
      if (saved) Object.defineProperty(globalThis, 'indexedDB', saved);
      else Reflect.deleteProperty(globalThis, 'indexedDB');
    },
  };

  function transaction(names: string | string[]) {
    const list = Array.isArray(names) ? names : [names];
    for (const n of list) if (!stores.has(n)) throw new Error(`NotFoundError: no store ${n}`);
    let pending = 0;
    let done = false;
    const tx: {
      error: Error | null;
      oncomplete: (() => void) | null;
      onerror: (() => void) | null;
      objectStore: (n: string) => unknown;
    } = { error: null, oncomplete: null, onerror: null, objectStore };

    const check = () => setImmediate(() => {
      if (done || pending > 0) return;
      done = true;
      if (fake.fail.commit) {
        fake.fail.commit = false;
        tx.error = new Error('commit failed');
        tx.onerror?.();
      } else tx.oncomplete?.();
    });

    function request<T>(run: () => T): FakeRequest<T> {
      pending++;
      const req: FakeRequest<T> = {};
      setImmediate(() => {
        if (fake.fail.request) {
          fake.fail.request = false;
          req.error = new Error('request failed');
          req.onerror?.();
        } else {
          req.result = run();
          req.onsuccess?.();
        }
        pending--;
        check();
      });
      return req;
    }

    function objectStore(name: string) {
      if (!list.includes(name)) throw new Error(`NotFoundError: ${name} not in transaction`);
      const s = stores.get(name) as FakeStore;
      return {
        get: (key: unknown) => request(() => structuredClone(s.rows.get(JSON.stringify(key)))),
        getAll: () => request(() => [...s.rows.values()].map(r => structuredClone(r))),
        put: (value: Row) => request(() => { s.rows.set(keyOf(s.keyPath, value), structuredClone(value)); }),
        delete: (key: unknown) => request(() => { s.rows.delete(JSON.stringify(key)); }),
        clear: () => request(() => { s.rows.clear(); }),
      };
    }

    check();
    return tx;
  }

  const db = {
    objectStoreNames: { contains: (n: string) => stores.has(n) },
    createObjectStore(name: string, { keyPath }: { keyPath: string | string[] }) {
      stores.set(name, { keyPath, rows: new Map() });
    },
    transaction,
  };

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true, writable: true,
    value: {
      open(_name: string, v = 1) {
        const req: FakeRequest = {};
        setImmediate(() => {
          if (fake.fail.open) {
            fake.fail.open = false;
            req.error = new Error('open failed');
            req.onerror?.();
            return;
          }
          req.result = db;
          if (v > version) {
            version = v;
            fake.upgrades++;
            req.onupgradeneeded?.();
          }
          req.onsuccess?.();
        });
        return req;
      },
    },
  });
  return fake;
}
