/**
 * @fileoverview Ranks through `globalstats_rank_entities` as a client does. Each time it checks that
 * `content[]` shows what `structuredContent` holds, and that nobody was dropped on the way.
 * @module tests/helpers/expected-ranking
 */

import { expect } from 'vitest';
import { rankEntitiesTool } from '@/mcp-server/tools/definitions/rank-entities.tool.js';
import { type Answer, answer, noticeOf, type ToolInput } from './dataset-tool.js';
import type { DataResult } from './expected-data.js';
import {
  creditPart,
  type DatasetHeading,
  type EntityResult,
  entityShown,
  headingFields,
  labeled,
  listed,
  noteParts,
  part,
} from './expected-parts.js';
import { readParts } from './markdown-reader.js';

interface Measured {
  readonly change?: number;
  readonly percentChange?: number;
  readonly percentChangeOmitted?: string;
  readonly start?: { readonly column?: string; readonly time: string; readonly value: number };
}

interface Nearest {
  readonly nearestAfter?: string;
  readonly nearestBefore?: string;
}

/** One of `rows`. */
export interface RowResult extends EntityResult, Measured {
  readonly rank: number;
  readonly time: string;
  readonly value: number;
}

/** One of `positions`. */
export interface PositionResult extends EntityResult, Measured, Nearest {
  readonly rank?: number;
  readonly reason?: string;
  readonly time?: string;
  readonly value?: number;
}

/** One of `leftOut.missing`. */
export interface MissingResult extends Nearest {
  readonly code?: string;
  readonly entity: string;
  readonly percentChangeOmitted?: string;
  readonly reason: string;
}

/** What `structuredContent` holds. */
export interface RankingResult
  extends DatasetHeading,
    Pick<
      DataResult,
      | 'annotations'
      | 'columns'
      | 'credit'
      | 'nextOffset'
      | 'notice'
      | 'retrievedAt'
      | 'timeKind'
      | 'unmatched'
    > {
  readonly changeFrom?: string;
  readonly changeUnit?: string;
  readonly column: string;
  readonly eligibleCount: number;
  readonly group: string;
  readonly leftOut: {
    readonly aggregatesCount: number;
    readonly missing?: MissingResult[];
    readonly notInDatasetCount?: number;
    readonly other: string[];
    readonly withoutChangeCount?: number;
    readonly withoutValueCount: number;
  };
  readonly order: string;
  readonly positions: PositionResult[];
  readonly rankBy: string;
  readonly rankedCount: number;
  readonly rows: RowResult[];
  readonly time?: string;
  readonly within?: {
    readonly code: string;
    readonly definedBy: string;
    readonly memberCount: number;
    readonly name: string;
  };
}

/** A ranking that must succeed. Both surfaces are known to hold the same once it returns. */
export async function readRanking(input: ToolInput): Promise<RankingResult> {
  const ranking = await answer<RankingResult>(rankEntitiesTool, input);
  expectSameRanking(ranking);
  expectNobodyDropped(ranking.result);
  noticeOf(ranking);
  return ranking.result;
}

/** Rows as `rank entity`. */
export const ranksOf = ({ rows }: Pick<RankingResult, 'rows'>): string[] =>
  rows.map(({ entity, rank }) => `${rank} ${entity}`);

/** Who is missing, as `entity: reason`. */
export const missingOf = ({ leftOut }: Pick<RankingResult, 'leftOut'>): string[] | undefined =>
  leftOut.missing?.map(({ entity, reason }) => `${entity}: ${reason}`);

/** The two sums that a reader can check a ranking by, and what goes with a change only. */
function expectNobodyDropped(result: RankingResult): void {
  const { changeFrom, eligibleCount, leftOut, positions, rankBy, rankedCount, rows } = result;
  const { missing, notInDatasetCount = 0, withoutChangeCount = 0, withoutValueCount } = leftOut;
  if (missing) {
    const countOf = (reason: string) => missing.filter((one) => one.reason === reason).length;
    expect(countOf('no_value')).toBe(withoutValueCount);
    expect(countOf('no_change')).toBe(withoutChangeCount);
    expect(countOf('not_in_dataset')).toBe(notInDatasetCount);
    expect(missing).toHaveLength(withoutValueCount + withoutChangeCount + notInDatasetCount);
  }
  expect(eligibleCount).toBe(
    rankedCount + withoutValueCount + (rankBy === 'value' ? 0 : withoutChangeCount),
  );
  expect('withoutChangeCount' in leftOut).toBe(changeFrom !== undefined);
  for (const { rank, reason } of positions) {
    expect(rank === undefined).toBe(reason !== undefined);
  }
  if (changeFrom === undefined) {
    for (const one of [...rows, ...positions]) {
      expect(one).not.toHaveProperty('start');
      expect(one).not.toHaveProperty('percentChangeOmitted');
    }
  }
}

const cell = (value: number | string | undefined): string =>
  value === undefined ? '' : String(value);

/** Headings and cells for what is measured in one table. Its starts can all be in one column. */
function measuredParts(rows: readonly Measured[]) {
  const isElsewhere = rows.some(({ start }) => start?.column !== undefined);
  return {
    cells: ({ change, percentChange, percentChangeOmitted, start }: Measured) => [
      ...[start?.time, start?.value].map(cell),
      ...(isElsewhere ? [cell(start?.column)] : []),
      ...[change, percentChange, percentChangeOmitted].map(cell),
    ],
    headings: [
      ...['Start time', 'Start value'],
      ...(isElsewhere ? ['Start column'] : []),
      ...['Change', 'Percent change', 'Percent change omitted'],
    ],
  };
}
const nearestHeadings = ['Nearest before', 'Nearest after'];

const nearestCells = ({ nearestAfter, nearestBefore }: Nearest) =>
  [nearestBefore, nearestAfter].map(cell);

/** Every value of the result is in the text, under its label, and nothing else is. */
export function expectSameRanking({ result, text }: Answer<RankingResult>): void {
  const { changeFrom, leftOut, nextOffset, positions, rows, unmatched, within } = result;
  const { missing } = leftOut;
  const [body = '', trailer = ''] = text.split('\n\n\n');
  const hasChange = changeFrom !== undefined;
  const ofPositions = measuredParts(positions);
  const ofRows = measuredParts(rows);

  expect(readParts(body)).toEqual({
    [result.title]: part({
      fields: [
        ...headingFields(result),
        ...labeled(['Time unit', result.timeKind], ['Retrieved at', result.retrievedAt]),
      ],
    }),
    Columns: part(),
    ...Object.fromEntries(
      result.columns.map((column) => [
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
    Ranking: part({
      fields: labeled(
        ['Column', result.column],
        ['Time', result.time],
        ['Change from', changeFrom],
        ['Ranked by', result.rankBy],
        ['Order', result.order],
        ['Group', result.group],
        ['Within', within?.name],
        ['Region code', within?.code],
        ['Region defined by', within?.definedBy],
        ['Countries in the region', within?.memberCount],
        ['Change unit', result.changeUnit],
        ['Ranked', result.rankedCount],
        ['Eligible', result.eligibleCount],
      ),
    }),
    ...(positions.length > 0 && {
      'Positions of the named entities': part({
        table: [
          [
            ...['Rank', 'No rank because', 'Entity', 'Code', 'Kind', 'Value', 'Time'],
            ...(hasChange ? ofPositions.headings : []),
            ...nearestHeadings,
          ],
          ...positions.map((position) => [
            ...[position.rank, position.reason].map(cell),
            ...entityShown(position),
            ...[position.value, position.time].map(cell),
            ...(hasChange ? ofPositions.cells(position) : []),
            ...nearestCells(position),
          ]),
        ],
      }),
    }),
    'Not in the ranking': part({
      fields: labeled(
        ['Aggregates', leftOut.aggregatesCount],
        ['Other entities', listed(leftOut.other)],
        ['Without a value', leftOut.withoutValueCount],
        ['Without a change', leftOut.withoutChangeCount],
        ['Not in the dataset', leftOut.notInDatasetCount],
      ),
    }),
    ...(missing && {
      Missing:
        missing.length === 0
          ? part({ paragraphs: ['None.'] })
          : part({
              table: [
                ['Entity', 'Code', 'Reason', 'Percent change omitted', ...nearestHeadings],
                ...missing.map((one) => [
                  ...[one.entity, one.code, one.reason, one.percentChangeOmitted].map(cell),
                  ...nearestCells(one),
                ]),
              ],
            }),
    }),
    Rows:
      rows.length === 0
        ? part({ paragraphs: ['No rows on this page.'] })
        : part({
            table: [
              [
                ...['Rank', 'Entity', 'Code', 'Kind', 'Value', 'Time'],
                ...(hasChange ? ofRows.headings : []),
              ],
              ...rows.map((row) => [
                cell(row.rank),
                ...entityShown(row),
                ...[row.value, row.time].map(cell),
                ...(hasChange ? ofRows.cells(row) : []),
              ]),
            ],
          }),
    ...creditPart(result.credit),
  });
  if (nextOffset === undefined) expect(trailer).not.toContain('Next offset');
  else expect(trailer).toContain(`**Next offset:** ${nextOffset}`);
}
