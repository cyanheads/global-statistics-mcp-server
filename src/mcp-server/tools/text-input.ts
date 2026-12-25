/**
 * @fileoverview The text inputs of the tools that search and read Our World in Data, each with the
 * most characters it can have. The lengths quoted here are the longest found in the upstream's data.
 * @module mcp-server/tools/text-input
 */

import { z } from '@cyanheads/mcp-ts-core';

/** Text of at most `maxLength` characters. A longer one is refused without any further check. */
function textUpTo(maxLength: number) {
  return z
    .string()
    .max(maxLength, { abort: true, error: `Expected at most ${maxLength} characters` });
}

/**
 * A `dataset` value: 130 characters with every dimension of its view. A chart URL that also selects
 * every country by name has about 3,400.
 */
export const datasetText = textUpTo(4000);

/** The name of a column: 161 characters. */
export const columnText = textUpTo(500);

/** The name or code of a country, region or other entity: 63 characters. */
export const placeText = textUpTo(200);

/** Words to search for. The titles they are matched with have up to 102 characters. */
export const searchText = textUpTo(500);

/** Whether search text carries a letter, number, currency symbol, or percent/permille sign. */
const HAS_SEARCH_WORD = /[\p{L}\p{N}\p{Sc}%‰]/u;

/**
 * Chart search words: at most 500 characters and not punctuation alone. Uses `.refine()` rather
 * than `.regex(/.../u)` so the generated JSON Schema carries no Unicode property escape in
 * `pattern`.
 */
export const chartSearchText = searchText.refine(
  (text) => HAS_SEARCH_WORD.test(text),
  'Expected some words to look for',
);

/** The name of an Our World in Data topic: 45 characters. */
export const topicText = textUpTo(200);
