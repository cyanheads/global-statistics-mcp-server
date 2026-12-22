/**
 * @fileoverview Tests for the cache's two bounds, bytes and age, and for what it gives up first.
 * @module tests/services/owid/byte-lru-cache.test
 */

import fc from 'fast-check';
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

/** The keys still held, in the order asked. */
const held = (cache: ByteLruCache<string>, keys: string): string =>
  [...keys].filter((key) => cache.get(key) !== undefined).join('');

describe('bytes', () => {
  it('gives up the least recently stored first', () => {
    const cache = cacheOf(100);
    for (const key of 'abc') cache.set(key, key, 40);
    expect(cache.usedBytes).toBe(80);
    expect(held(cache, 'abc')).toBe('bc');
  });

  it('counts a read as a use', () => {
    const cache = cacheOf(100);
    cache.set('a', 'a', 40);
    cache.set('b', 'b', 40);
    expect(cache.get('a')).toBe('a');
    cache.set('c', 'c', 40);
    expect(held(cache, 'abc')).toBe('ac');
  });

  it('gives up as many as it takes and no more', () => {
    const cache = cacheOf(100);
    for (const key of 'abcd') cache.set(key, key, 25);
    cache.set('e', 'e', 50);
    expect(held(cache, 'abcde')).toBe('cde');
    expect(cache.usedBytes).toBe(100);
  });

  it('holds one entry as large as the whole cache', () => {
    const cache = cacheOf(100);
    cache.set('a', 'a', 100);
    expect(cache.get('a')).toBe('a');
  });

  it('does not empty itself for an entry that can never fit', () => {
    const cache = cacheOf(100);
    cache.set('a', 'a', 60);
    cache.set('b', 'b', 101);
    expect(held(cache, 'ab')).toBe('a');
    expect(cache.usedBytes).toBe(60);
  });

  it('drops the old value when its replacement can never fit', () => {
    const cache = cacheOf(100);
    cache.set('a', 'old', 60);
    cache.set('a', 'new', 101);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.usedBytes).toBe(0);
  });

  it('counts a replaced entry once', () => {
    const cache = cacheOf(100);
    cache.set('a', 'old', 60);
    cache.set('b', 'b', 40);
    cache.set('a', 'new', 50);
    expect(cache.usedBytes).toBe(90);
    expect(cache.get('a')).toBe('new');
    expect(cache.get('b')).toBe('b');
  });

  it('frees what is deleted, and ignores a key it does not have', () => {
    const cache = cacheOf(100);
    cache.set('a', 'a', 60);
    cache.delete('a');
    cache.delete('a');
    expect(cache.usedBytes).toBe(0);
    expect(cache.get('a')).toBeUndefined();
  });

  it.each(['__proto__', 'constructor'])('holds nothing under %s at first', (key) => {
    expect(cacheOf(1).get(key)).toBeUndefined();
  });
});

describe('age', () => {
  it('serves an entry until its hour is up', () => {
    const cache = cacheOf(100);
    cache.set('a', 'a', 10);
    vi.advanceTimersByTime(HOUR_MS - 1);
    expect(cache.get('a')).toBe('a');
    vi.advanceTimersByTime(1);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.usedBytes).toBe(0);
  });

  it('does not extend the hour when an entry is read', () => {
    const cache = cacheOf(100);
    cache.set('a', 'a', 10);
    vi.advanceTimersByTime(HOUR_MS / 2);
    cache.get('a');
    vi.advanceTimersByTime(HOUR_MS / 2);
    expect(cache.get('a')).toBeUndefined();
  });

  it('starts a new hour when an entry is stored again', () => {
    const cache = cacheOf(100);
    cache.set('a', 'old', 10);
    vi.advanceTimersByTime(HOUR_MS / 2);
    cache.set('a', 'new', 10);
    vi.advanceTimersByTime(HOUR_MS / 2);
    expect(cache.get('a')).toBe('new');
  });

  it('gives up expired entries before live ones that were used longer ago', () => {
    const cache = cacheOf(100);
    cache.set('old', 'old', 50);
    vi.advanceTimersByTime(HOUR_MS / 2);
    cache.set('live', 'live', 50);
    cache.get('old');
    vi.advanceTimersByTime(HOUR_MS / 2);
    // `old` was used last but is now past its hour, so `live` stays.
    cache.set('new', 'new', 50);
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
    [new Map([['a', { b: 'cd' }]]), 8 + (8 + (8 + (8 + 4)))],
  ])('sizes %j as %i bytes', (value, bytes) => {
    expect(approximateByteSize(value)).toBe(bytes);
  });
});

describe('any sequence of uses', () => {
  const MAX_BYTES = 50;
  const keys = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f');
  const steps = fc.array(
    fc.oneof(
      fc.record({ key: keys, size: fc.integer({ min: 0, max: 60 }), step: fc.constant('set') }),
      fc.record({ key: keys, step: fc.constant('get') }),
      fc.record({ key: keys, step: fc.constant('delete') }),
      fc.record({ ms: fc.integer({ min: 0, max: 600 }), step: fc.constant('wait') }),
    ),
    { maxLength: 80 },
  );

  it('never holds more than its bound, and never serves a stale or replaced value', () => {
    fc.assert(
      fc.property(steps, (sequence) => {
        const cache = new ByteLruCache<{ id: number }>({ maxBytes: MAX_BYTES, ttlMs: 1000 });
        const stored = new Map<string, { at: number; id: number; size: number }>();
        for (const [id, action] of sequence.entries()) {
          if ('ms' in action) {
            vi.advanceTimersByTime(action.ms);
          } else if ('size' in action) {
            cache.set(action.key, { id }, action.size);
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
