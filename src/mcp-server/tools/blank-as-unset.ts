/**
 * @fileoverview Reads a blank optional string as unset, which is what a form client means by one.
 * @module mcp-server/tools/blank-as-unset
 */

import { z } from '@cyanheads/mcp-ts-core';

/**
 * Maps a blank string to `undefined` before `schema` sees it, leaving the advertised JSON Schema as
 * `schema` alone gives it. Put `.describe()` on the result: one on `schema` is not advertised.
 */
export function blankAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    schema,
  );
}
