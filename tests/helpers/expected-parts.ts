/**
 * @fileoverview What `content[]` has to show for the fields that several dataset tools return, for
 * comparing with `readParts()`.
 * @module tests/helpers/expected-parts
 */

import { expect } from 'vitest';
import type { ReadPart } from './markdown-reader.js';

/** A field's label and its value, which may be absent. */
type Labeled = readonly [label: string, value: boolean | number | string | undefined];

/** What `structuredContent` says an entity is. */
export interface KindResult {
  readonly isFormer?: boolean;
  readonly kind: string;
}

/** The entity of a row, a change or a position in `structuredContent`. */
export interface EntityResult extends KindResult {
  readonly code?: string;
  readonly entity: string;
}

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

/** How a kind reads. The mark of a former state is `true` or not there at all. */
export const kindShown = (one: KindResult): string => {
  if ('isFormer' in one) expect(one.isFormer).toBe(true);
  return one.isFormer ? `${one.kind} (former)` : one.kind;
};

/** An entity's cells in a table. */
export const entityShown = (one: EntityResult): string[] => [
  one.entity,
  one.code ?? '',
  kindShown(one),
];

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
