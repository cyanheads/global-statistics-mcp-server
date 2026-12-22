/**
 * @fileoverview An in-memory cache bounded by bytes and age, least recently used out first.
 * @module services/owid/byte-lru-cache
 */

/** How long anything read from the upstream is kept. */
export const CACHE_TTL_MS = 60 * 60 * 1000;

interface CacheEntry<V> {
  readonly expiresAt: number;
  readonly sizeBytes: number;
  readonly value: V;
}

/** The two bounds of a {@link ByteLruCache}. */
export interface ByteLruCacheOptions {
  readonly maxBytes: number;
  /** Counted from when an entry was stored. Reading it doesn't extend it. */
  readonly ttlMs: number;
}

/** Holds values up to a total size: what callers declare for each value, and the text of its key. */
export class ByteLruCache<V extends {}> {
  /** Oldest use first: a `Map` keeps insertion order, and a read moves its entry to the end. */
  readonly #entries = new Map<string, CacheEntry<V>>();
  readonly #maxBytes: number;
  readonly #ttlMs: number;
  #usedBytes = 0;

  constructor({ maxBytes, ttlMs }: ByteLruCacheOptions) {
    this.#maxBytes = maxBytes;
    this.#ttlMs = ttlMs;
  }

  /** The size of everything held, expired entries not yet dropped included. */
  get usedBytes(): number {
    return this.#usedBytes;
  }

  /** The value stored under `key`, now the most recently used, or undefined when absent or expired. */
  get(key: string): V | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return;
    this.delete(key);
    if (entry.expiresAt <= Date.now()) return;
    this.#insert(key, entry);
    return entry.value;
  }

  /**
   * Stores a value, dropping expired entries and then the least recently used until it fits. One
   * larger than the whole cache is not stored, since it would empty the cache for a single entry.
   *
   * @param valueBytes - The size of the value alone. The key's is added to it.
   */
  set(key: string, value: V, valueBytes: number): void {
    this.delete(key);
    const sizeBytes = approximateByteSize(key) + valueBytes;
    if (sizeBytes > this.#maxBytes) return;
    const now = Date.now();
    for (const [storedKey, { expiresAt }] of this.#entries) {
      if (expiresAt <= now) this.delete(storedKey);
    }
    for (const oldestKey of this.#entries.keys()) {
      if (this.#usedBytes + sizeBytes <= this.#maxBytes) break;
      this.delete(oldestKey);
    }
    this.#insert(key, { expiresAt: now + this.#ttlMs, sizeBytes, value });
  }

  /** Drops the entry under `key`, if there is one. */
  delete(key: string): void {
    const entry = this.#entries.get(key);
    if (entry === undefined) return;
    this.#entries.delete(key);
    this.#usedBytes -= entry.sizeBytes;
  }

  #insert(key: string, entry: CacheEntry<V>): void {
    this.#entries.set(key, entry);
    this.#usedBytes += entry.sizeBytes;
  }
}

/**
 * About what a parsed record costs in memory, for {@link ByteLruCache.set}: two bytes per character
 * of text and eight for every other value or reference. The keys of a `Map` are data and count like
 * its values. Those of an object are field names, which all records of one shape share.
 */
export function approximateByteSize(value: unknown): number {
  if (typeof value === 'string') return 2 * value.length;
  if (typeof value !== 'object' || value === null) return 8;
  const parts: unknown[] = value instanceof Map ? [...value].flat() : Object.values(value);
  let bytes = 8;
  for (const part of parts) bytes += 8 + approximateByteSize(part);
  return bytes;
}
