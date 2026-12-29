/**
 * @fileoverview Tests for the cache's two bounds, bytes and age, and for what it gives up first.
 * @module tests/services/owid/byte-lru-cache.test
 */

import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approximateByteSize, ByteLruCache } from '@/services/owid/byte-lru-cache.js';

const HOUR_MS = 3_600_000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const cacheOf = (maxBytes: number, ttlMs = HOUR_MS) =>
  new ByteLruCache<string>({ maxBytes, ttlMs });

/** Stores an entry that counts for this many bytes in all, the text of its key included. */
function put<V extends {}>(cache: ByteLruCache<V>, key: string, value: V, totalBytes: number) {
  cache.set(key, value, totalBytes - 2 * key.length);
}

/** The keys still held, in the order asked. */
const held = (cache: ByteLruCache<string>, keys: string): string =>
  [...keys].filter((key) => cache.get(key) !== undefined).join('');

describe('bytes', () => {
  it('gives up the least recently stored first', () => {
    const cache = cacheOf(100);
    for (const key of 'abc') put(cache, key, key, 40);
    expect(cache.usedBytes).toBe(80);
    expect(held(cache, 'abc')).toBe('bc');
  });

  it('counts a read as a use', () => {
    const cache = cacheOf(100);
    put(cache, 'a', 'a', 40);
    put(cache, 'b', 'b', 40);
    expect(cache.get('a')).toBe('a');
    put(cache, 'c', 'c', 40);
    expect(held(cache, 'abc')).toBe('ac');
  });

  it('gives up as many as it takes and no more', () => {
    const cache = cacheOf(100);
    for (const key of 'abcd') put(cache, key, key, 25);
    put(cache, 'e', 'e', 50);
    expect(held(cache, 'abcde')).toBe('cde');
    expect(cache.usedBytes).toBe(100);
  });

  it('holds one entry as large as the whole cache', () => {
    const cache = cacheOf(100);
    put(cache, 'a', 'a', 100);
    expect(cache.get('a')).toBe('a');
  });

  it('does not empty itself for an entry that can never fit', () => {
    const cache = cacheOf(100);
    put(cache, 'a', 'a', 60);
    put(cache, 'b', 'b', 101);
    expect(held(cache, 'ab')).toBe('a');
    expect(cache.usedBytes).toBe(60);
  });

  it('drops the old value when its replacement can never fit', () => {
    const cache = cacheOf(100);
    put(cache, 'a', 'old', 60);
    put(cache, 'a', 'new', 101);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.usedBytes).toBe(0);
  });

  it('counts a replaced entry once', () => {
    const cache = cacheOf(100);
    put(cache, 'a', 'old', 60);
    put(cache, 'b', 'b', 40);
    put(cache, 'a', 'new', 50);
    expect(cache.usedBytes).toBe(90);
    expect(cache.get('a')).toBe('new');
    expect(cache.get('b')).toBe('b');
  });

  it('frees what is deleted, and ignores a key it does not have', () => {
    const cache = cacheOf(100);
    put(cache, 'a', 'a', 60);
    cache.delete('a');
    cache.delete('a');
    expect(cache.usedBytes).toBe(0);
    expect(cache.get('a')).toBeUndefined();
  });

  it.each(['__proto__', 'constructor'])('holds nothing under %s at first', (key) => {
    expect(cacheOf(1).get(key)).toBeUndefined();
  });

  it('counts the text of each key, at two bytes a character', () => {
    const cache = cacheOf(1000);
    cache.set('k'.repeat(100), 'a', 40);
    expect(cache.usedBytes).toBe(240);
    cache.set('k'.repeat(100), 'b', 50);
    expect(cache.usedBytes).toBe(250);
    cache.delete('k'.repeat(100));
    expect(cache.usedBytes).toBe(0);
  });

  it('gives up entries to make room for a long key', () => {
    const cache = cacheOf(1000);
    cache.set('a', 'a', 398);
    cache.set('b', 'b', 398);
    cache.set('k'.repeat(100), 'c', 200);
    expect(held(cache, 'ab')).toBe('b');
    expect(cache.usedBytes).toBe(800);
  });

  it('does not store an entry that only its key makes too large', () => {
    const cache = cacheOf(200);
    cache.set('k'.repeat(100), 'a', 0);
    expect(cache.get('k'.repeat(100))).toBe('a');
    cache.set('k'.repeat(100), 'b', 1);
    expect(cache.get('k'.repeat(100))).toBeUndefined();
    expect(cache.usedBytes).toBe(0);
  });
});

describe('age', () => {
  it('serves an entry until its hour is up', () => {
    const cache = cacheOf(100);
    put(cache, 'a', 'a', 10);
    vi.advanceTimersByTime(HOUR_MS - 1);
    expect(cache.get('a')).toBe('a');
    vi.advanceTimersByTime(1);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.usedBytes).toBe(0);
  });

  it('does not extend the hour when an entry is read', () => {
    const cache = cacheOf(100);
    put(cache, 'a', 'a', 10);
    vi.advanceTimersByTime(HOUR_MS / 2);
    cache.get('a');
    vi.advanceTimersByTime(HOUR_MS / 2);
    expect(cache.get('a')).toBeUndefined();
  });

  it('starts a new hour when an entry is stored again', () => {
    const cache = cacheOf(100);
    put(cache, 'a', 'old', 10);
    vi.advanceTimersByTime(HOUR_MS / 2);
    put(cache, 'a', 'new', 10);
    vi.advanceTimersByTime(HOUR_MS / 2);
    expect(cache.get('a')).toBe('new');
  });

  it('gives up expired entries before live ones that were used longer ago', () => {
    const cache = cacheOf(100);
    put(cache, 'old', 'old', 50);
    vi.advanceTimersByTime(HOUR_MS / 2);
    put(cache, 'live', 'live', 50);
    cache.get('old');
    vi.advanceTimersByTime(HOUR_MS / 2);
    // `old` was used last but is now past its hour, so `live` stays.
    put(cache, 'new', 'new', 50);
    expect(cache.get('live')).toBe('live');
    expect(cache.get('new')).toBe('new');
  });
});

describe('approximateByteSize', () => {
  it.each([
    ['France', 12],
    ['', 0],
    [1, 8],
    [null, 8],
    [undefined, 8],
    [{}, 8],
    // Eight for the holder, and for each item eight more and its own size.
    [{ name: 'France', year: 2000 }, 8 + (8 + 12) + (8 + 8)],
    [['ab', 'cd'], 8 + (8 + 4) + (8 + 4)],
    // An entry of a map holds two, its key and its value.
    [new Map([['a', { b: 'cd' }]]), 8 + (8 + 2) + (8 + (8 + (8 + 4)))],
    [new Map([['k'.repeat(1000), 1]]), 8 + (8 + 2000) + (8 + 8)],
    [{ view: new Map([['ab', ['c']]]) }, 8 + (8 + (8 + (8 + 4) + (8 + (8 + (8 + 2)))))],
    [new Map(), 8],
  ])('sizes %j as %i bytes', (value, bytes) => {
    expect(approximateByteSize(value)).toBe(bytes);
  });
});

describe('any sequence of uses', () => {
  const MAX_BYTES = 50;
  const keys = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f');
  const steps = fc.array(
    fc.oneof(
      fc.record({ key: keys, size: fc.integer({ min: 2, max: 60 }), step: fc.constant('set') }),
      fc.record({ key: keys, step: fc.constant('get') }),
      fc.record({ key: keys, step: fc.constant('delete') }),
      fc.record({ ms: fc.integer({ min: 0, max: 600 }), step: fc.constant('wait') }),
    ),
    { maxLength: 80 },
  );

  it('never holds more than its bound, and never serves a stale or replaced value', async () => {
    await fc.assert(
      fc.property(steps, (sequence) => {
        const cache = new ByteLruCache<{ id: number }>({ maxBytes: MAX_BYTES, ttlMs: 1000 });
        const stored = new Map<string, { at: number; id: number; size: number }>();
        for (const [id, action] of sequence.entries()) {
          if ('ms' in action) {
            vi.advanceTimersByTime(action.ms);
          } else if ('size' in action) {
            put(cache, action.key, { id }, action.size);
            stored.set(action.key, { at: Date.now(), id, size: action.size });
            const fits = action.size <= MAX_BYTES;
            expect(cache.get(action.key)).toEqual(fits ? { id } : undefined);
          } else if (action.step === 'delete') {
            cache.delete(action.key);
            stored.delete(action.key);
            expect(cache.get(action.key)).toBeUndefined();
          } else {
            const value = cache.get(action.key);
            const last = stored.get(action.key);
            if (value) {
              expect(value.id).toBe(last?.id);
              expect(Date.now() - (last?.at ?? 0)).toBeLessThan(1000);
            }
          }
          expect(cache.usedBytes).toBeLessThanOrEqual(MAX_BYTES);
          expect(cache.usedBytes).toBeGreaterThanOrEqual(0);
        }
        // What it says it uses is what it can still serve, once reads have dropped the expired.
        const sizes = [...stored].map(([key, { size }]) => (cache.get(key) ? size : 0));
        expect(cache.usedBytes).toBe(sizes.reduce((sum, size) => sum + size, 0));
      }),
    );
  });
});
