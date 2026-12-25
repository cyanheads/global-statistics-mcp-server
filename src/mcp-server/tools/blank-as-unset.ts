/**
 * @fileoverview Reads a blank optional string as unset, and drops blank items from optional string
 * lists, which is what a form client means by them.
 * @module mcp-server/tools/blank-as-unset
 */

import { z } from '@cyanheads/mcp-ts-core';

const isBlankString = (value: string): boolean => value.trim() === '';

/**
 * Maps a blank string to `undefined` before `schema` sees it, leaving the advertised JSON Schema as
 * `schema` alone gives it. Put `.describe()` on the result: one on `schema` is not advertised.
 */
export function blankAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (value) => (typeof value === 'string' && isBlankString(value) ? undefined : value),
    schema,
  );
}

/**
 * Drops blank string items from an optional array before `schema` sees it, mapping an empty or
 * all-blank array to `undefined`. Non-string items stay so `schema` reports them. Put `.describe()`
 * on the result: one on `schema` is not advertised.
 */
export function omitBlankItems<T extends z.ZodType>(
  schema: T,
  isBlank: (value: string) => boolean = isBlankString,
) {
  return z.preprocess((value) => {
    if (!Array.isArray(value)) return value;
    const kept = value.filter((item) => typeof item !== 'string' || !isBlank(item));
    return kept.length === 0 ? undefined : kept;
  }, schema);
}
