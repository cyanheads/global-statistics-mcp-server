/**
 * @fileoverview Reads data through `globalstats_get_data` as a client does, and checks each time that
 * `content[]` shows what `structuredContent` holds.
 * @module tests/helpers/expected-data
 */

import { expect } from 'vitest';
import { getDataTool } from '@/mcp-server/tools/definitions/get-data.tool.js';
import { type Answer, answer, noticeOf, type ToolInput } from './dataset-tool.js';
import {
  type CreditResult,
  creditPart,
  type DatasetHeading,
  type EntityResult,
  entityShown,
  headingFields,
  labeled,
  listed,
  type NoteResult,
  noteParts,
  part,
} from './expected-parts.js';
import { readParts } from './markdown-reader.js';

type Value = number | string;

/** One result of `changes[]`. */
export interface ChangeResult extends EntityResult {
  readonly change?: number;
  readonly end: { readonly time: string; readonly value: Value };
  readonly percentChange?: number;
  readonly percentChangeOmitted?: string;
  readonly start: { readonly column?: string; readonly time: string; readonly value: Value };
}

/** What `structuredContent` holds. */
export interface DataResult extends DatasetHeading {
  readonly annotations: NoteResult[];
  readonly changes?: { changeUnit?: string; column: string; results: ChangeResult[] }[];
  readonly columns: {
    readonly description?: string;
    readonly indicator?: string;
    readonly isProjection: boolean;
    readonly lastUpdated?: string;
    readonly name: string;
    readonly timespan?: string;
    readonly title: string;
    readonly type: string;
    readonly unit?: string;
  }[];
  readonly credit: CreditResult;
  readonly nextOffset?: number;
  readonly notice?: string;
  readonly retrievedAt: string;
  readonly rows: (EntityResult & {
    readonly time: string;
    readonly values: Record<string, Value>;
  })[];
  readonly sharedPeriod?: { readonly from: string; readonly to: string };
  readonly timeKind: string;
  readonly totalCount: number;
  readonly unmatched: { input: string; reason: string; suggestions: string[] }[];
  readonly withoutRows: {
    readonly entity: string;
    readonly first?: string;
    readonly last?: string;
    readonly nearestAfter?: string;
    readonly nearestBefore?: string;
  }[];
}

const cell = (value: Value | undefined): string => (value === undefined ? '' : String(value));

/** Reads data that must be there. Both surfaces are known to hold the same once it returns. */
export async function readData(input: ToolInput): Promise<DataResult> {
  const data = await answer<DataResult>(getDataTool, input);
  expectSameData(data, input.columns as string[] | undefined);
  noticeOf(data);
  return data.result;
}

/** Rows as `entity time`. */
export const rowNames = ({ rows }: Pick<DataResult, 'rows'>): string[] =>
  rows.map(({ entity, time }) => `${entity} ${time}`);

/**
 * Every value of the result is in the text, under its label, and nothing else is.
 *
 * @param asked - The columns the call named. The rows show no other, whatever `columns` lists.
 */
export function expectSameData(
  { result, text }: Answer<DataResult>,
  asked: readonly string[] = [],
): void {
  const { changes, columns, nextOffset, rows, sharedPeriod, unmatched, withoutRows } = result;
  const [body = '', trailer = ''] = text.split('\n\n\n');
  const names = columns
    .map(({ name }) => name)
    .filter((name) => asked.length === 0 || asked.includes(name));
  for (const { values } of rows) expect(names).toEqual(expect.arrayContaining(Object.keys(values)));

  expect(readParts(body)).toEqual({
    [result.title]: part({
      fields: [
        ...headingFields(result),
        ...labeled(['Time unit', result.timeKind], ['Retrieved at', result.retrievedAt]),
      ],
    }),
    Columns: part(),
    ...Object.fromEntries(
      columns.map((column) => [
        `Columns > ${column.name}`,
        part({
          fields: labeled(
            ['Title', column.title],
            ['Definition', column.description],
            ['Unit', column.unit],
            ['Type', column.type],
            ['Projection', column.isProjection],
            ['Indicator', column.indicator],
            ['Period', column.timespan],
            ['Last updated', column.lastUpdated],
          ),
        }),
      ]),
    ),
    ...noteParts(result.annotations),
    ...(unmatched.length > 0 && {
      'Named entities not found': part({
        items: unmatched.map(
          ({ input, reason, suggestions }) =>
            `"${input}" (${reason}). Similar names: ${listed(suggestions)}`,
        ),
      }),
    }),
    ...(withoutRows.length > 0 && {
      'Named entities with no value in the period': part({
        table: [
          ['Entity', 'First', 'Last', 'Nearest before', 'Nearest after'],
          ...withoutRows.map(({ entity, first, last, nearestAfter, nearestBefore }) =>
            [entity, first, last, nearestBefore, nearestAfter].map(cell),
          ),
        ],
      }),
    }),
    ...(changes && {
      'Change over the period': part({
        paragraphs: changes.length === 0 ? ['No column to measure.'] : [],
        fields: labeled([
          'Shared period',
          sharedPeriod && `from ${sharedPeriod.from} to ${sharedPeriod.to}`,
        ]),
      }),
      ...Object.fromEntries(
        changes.map(({ changeUnit, column, results }) => {
          const isElsewhere = results.some(({ start }) => start.column !== undefined);
          return [
            `Change over the period > ${column}`,
            part({
              fields: labeled(['Change unit', changeUnit]),
              paragraphs:
                results.length === 0 ? ['No named entity has a value in the period.'] : [],
              table: [
                [
                  ...['Entity', 'Code', 'Kind', 'Start', 'Start value'],
                  ...(isElsewhere ? ['Start column'] : []),
                  ...['End', 'End value', 'Change', 'Percent change', 'Percent change omitted'],
                ],
                ...results.map((one) => [
                  ...entityShown(one),
                  ...[one.start.time, one.start.value].map(cell),
                  ...(isElsewhere ? [cell(one.start.column)] : []),
                  ...[one.end.time, one.end.value].map(cell),
                  ...[one.change, one.percentChange, one.percentChangeOmitted].map(cell),
                ]),
              ].slice(0, results.length === 0 ? 0 : undefined),
            }),
          ];
        }),
      ),
    }),
    Rows: part({
      paragraphs: [
        rows.length === 0 ? 'No rows on this page.' : 'A blank cell is a missing value, not 0.',
      ],
      table:
        rows.length === 0
          ? []
          : [
              ['Entity', 'Code', 'Kind', 'Time', ...names],
              ...rows.map((row) => [
                ...entityShown(row),
                row.time,
                ...names.map((name) => cell(row.values[name])),
              ]),
            ],
    }),
    ...creditPart(result.credit),
  });
  expect(trailer).toContain(`**${result.totalCount} total**`);
  if (nextOffset === undefined) expect(trailer).not.toContain('Next offset');
  else expect(trailer).toContain(`**Next offset:** ${nextOffset}`);
}
