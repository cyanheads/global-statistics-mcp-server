/**
 * @fileoverview What `content[]` has to show for the fields that several dataset tools return, for
 * comparing with `readParts()`.
 * @module tests/helpers/expected-parts
 */

import type { ReadPart } from './markdown-reader.js';

/** A field's label and its value, which may be absent. */
type Labeled = readonly [label: string, value: boolean | number | string | undefined];

/** The parts of a result every dataset tool has. */
export interface DatasetHeading {
  readonly dataset: string;
  readonly note?: string;
  readonly redirectedFrom?: string;
  readonly subtitle?: string;
  readonly title: string;
  readonly url: string;
}

/** A note on comparability in `structuredContent`. */
export interface NoteResult {
  readonly columns: string[];
  readonly entities?: string[];
  readonly from?: string;
  readonly text: string;
  readonly to?: string;
}

/** The credit in `structuredContent`. */
export interface CreditResult {
  readonly citations: { readonly columns: string[]; readonly text: string }[];
  readonly license: string;
  readonly publisher: string;
  readonly url: string;
}

/** A part with nothing in it but what is given. */
export const part = (content: Partial<ReadPart> = {}): ReadPart => ({
  fields: [],
  items: [],
  paragraphs: [],
  quotes: [],
  table: [],
  ...content,
});

/** The fields that have a value. */
export const labeled = (...fields: Labeled[]): (readonly [string, string])[] =>
  fields.flatMap(([label, value]) => (value === undefined ? [] : [[label, String(value)]]));

/** Names in a row, or `none`. */
export const listed = (names: readonly string[] | undefined): string | undefined =>
  names && (names.join(', ') || 'none');

export const headingFields = (heading: DatasetHeading) =>
  labeled(
    ['Dataset', heading.dataset],
    ['Moved from', heading.redirectedFrom],
    ['Subtitle', heading.subtitle],
    ['Note', heading.note],
    ['URL', heading.url],
  );

export const noteParts = (notes: readonly NoteResult[]): Record<string, ReadPart> =>
  notes.length === 0
    ? {}
    : {
        'Notes on comparability': part(),
        ...Object.fromEntries(
          notes.map(({ columns, entities, from, text, to }, index) => [
            `Notes on comparability > Note ${index + 1}`,
            part({
              fields: labeled(
                ['Text', text],
                ['Columns', listed(columns)],
                ['Entities', listed(entities)],
                ['From', from],
                ['To', to],
              ),
            }),
          ]),
        ),
      };

export const creditPart = ({ citations, license, publisher, url }: CreditResult) => ({
  Credit: part({
    fields: labeled(
      ['Publisher', publisher],
      ['License', license],
      ['Link', url],
      ...citations.flatMap(({ columns, text }): Labeled[] => [
        ['Citation', text],
        ['For columns', listed(columns)],
      ]),
    ),
  }),
});
