import { openDB } from 'idb';
import type { DBSchema, IDBPDatabase } from 'idb';
import type { StateStorageAdapter } from './StateStorageAdapter';

export interface IndexedDbAdapterOptions {
  /** Database name. Defaults to `ohif-viewer-state`. */
  dbName?: string;
  /** Object store name. Defaults to `state`. */
  storeName?: string;
}

interface ViewerStateDB extends DBSchema {
  state: {
    key: string;
    value: unknown;
  };
}

/**
 * IndexedDB-backed {@link StateStorageAdapter} on top of `idb@7`.
 *
 * Uses a single object store with out-of-line keys, so callers pass the key to
 * `put`/`get`/`delete` explicitly. Binary values (`Uint8Array` for segmentation
 * labelmaps) are stored directly via IndexedDB structured cloning.
 */
export class IndexedDbAdapter implements StateStorageAdapter {
  private readonly dbName: string;
  private readonly storeName: string;
  private dbPromise: Promise<IDBPDatabase<ViewerStateDB>> | null = null;

  constructor(options: IndexedDbAdapterOptions = {}) {
    this.dbName = options.dbName ?? 'ohif-viewer-state';
    this.storeName = options.storeName ?? 'state';
  }

  private get db(): Promise<IDBPDatabase<ViewerStateDB>> {
    if (!this.dbPromise) {
      const storeName = this.storeName;
      this.dbPromise = openDB<ViewerStateDB>(this.dbName, 1, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName);
          }
        },
      });
    }
    return this.dbPromise;
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    const db = await this.db;
    return (await db.get(this.storeName, key)) as T | undefined;
  }

  async set<T = unknown>(key: string, value: T): Promise<void> {
    const db = await this.db;
    await db.put(this.storeName, value, key);
  }

  async delete(key: string): Promise<void> {
    const db = await this.db;
    await db.delete(this.storeName, key);
  }

  async getKeys(prefix?: string): Promise<string[]> {
    const db = await this.db;
    const keys = (await db.getAllKeys(this.storeName)) as string[];
    return prefix ? keys.filter(key => key.startsWith(prefix)) : keys;
  }

  async clear(): Promise<void> {
    const db = await this.db;
    await db.clear(this.storeName);
  }
}
