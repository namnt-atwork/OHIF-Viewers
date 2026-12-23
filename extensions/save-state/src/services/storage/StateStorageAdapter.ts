/**
 * Persistence backend contract for viewer state records.
 *
 * One record per key (storage schema/keying is defined in the plan §5).
 * Implementations must support storing arbitrary structured-cloneable values
 * (plain objects, arrays, and binary `Uint8Array`/`ArrayBuffer`/`Blob` for
 * segmentation labelmaps) — IndexedDB satisfies this; localStorage would not.
 */
export interface StateStorageAdapter {
  /** Read the record stored under `key`, or `undefined` when absent. */
  get<T = unknown>(key: string): Promise<T | undefined>;
  /** Upsert `value` under `key`. */
  set<T = unknown>(key: string, value: T): Promise<void>;
  /** Remove the record stored under `key`. */
  delete(key: string): Promise<void>;
  /** List keys, optionally filtered to those starting with `prefix`. */
  getKeys(prefix?: string): Promise<string[]>;
  /** Remove every record in the adapter. */
  clear(): Promise<void>;
}
