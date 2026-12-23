/**
 * @fileoverview The output of globalstats_rank_entities: its schema, how a ranking fills it, and how
 * it reads in `content[]`.
 * @module mcp-server/tools/rank-entities-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type MarkdownBuilder, markdown } from '@cyanheads/mcp-ts-core/utils';
import type { TableEntity } from '@/services/owid/data-table.js';
import {
  findOutsiders,
  measureStanding,
  nearestTimes,
  type RankedColumn,
  type Ranking,
  type RankingRequest,
  type Standing,
  whyUnranked,
} from '@/services/owid/ranking.js';
import {
  CHANGE_HEADINGS,
  changeCells,
  changeFields,
  changeUnitField,
  startColumnField,
  startParts,
  valueCell,
} from './change-fields.js';
import {
  dataFields,
  describeEntity,
  ENTITY_HEADINGS,
  entityCells,
  entityFields,
  renderCredit,
  renderDataContext,
} from './dataset-fields.js';
import { code, codeList, escapeOneLine, labeled } from './markdown-fields.js';

/** What a ranking has measured for an entity. Each part is missing where the dataset has none. */
const measuredFields = {
  start: z
    .object({
      time: z.string().describe('Time of the start value, as the dataset writes it.'),
      value: z.number().describe('The start value.'),
      column: startColumnField,
    })
    .optional()
    .describe(
      'Value at changeFrom, which the change is measured from. Absent when change_from is not set or there is no value then.',
    ),
  ...changeFields,
};

const nearestFields = {
  nearestBefore: z
    .string()
    .optional()
    .describe(
      'Last time with a value before the one that is missing: time, or changeFrom when only the start is missing.',
    ),
  nearestAfter: z
    .string()
    .optional()
    .describe('First time with a value after the one that is missing.'),
};

/** What globalstats_rank_entities returns, notices and paging aside. */
export const rankEntitiesOutput = z.object({
  ...dataFields,
  column: z.string().describe('Name of the column ranked.'),
  time: z
    .string()
    .optional()
    .describe(
      'Time ranked at. Absent when none was asked for and nothing in the group ever has a value.',
    ),
  changeFrom: z
    .string()
    .optional()
    .describe('Time that change is measured from. Given when change_from is.'),
  rankBy: z.enum(['value', 'change', 'percent_change']).describe('What decides the order.'),
  order: z.enum(['highest', 'lowest']).describe('Which end has rank 1.'),
  group: z
    .enum(['countries', 'aggregates', 'all'])
    .describe(
      'What was ranked. all when countries were asked for and the dataset is not about countries.',
    ),
  within: z
    .object({
      name: z.string().describe('Name of the region.'),
      code: z.string().describe('Code of the region.'),
      definedBy: z.string().describe('Who defined it. Regions with similar names can differ.'),
      memberCount: z
        .number()
        .describe('Current countries and territories in it, in the dataset or not.'),
    })
    .optional()
    .describe('The region whose countries were ranked. Its current members apply to every time.'),
  changeUnit: changeUnitField,
  rankedCount: z.number().describe('Entities with a rank, on all pages.'),
  eligibleCount: z
    .number()
    .describe(
      'Entities of the group in the dataset: the ranked ones, and those with no value or change to rank by. A former state counts only when it is ranked.',
    ),
  rows: z
    .array(
      z
        .object({
          rank: z
            .number()
            .describe('Place in the ranking. Equal values share one, and the next is skipped.'),
          ...entityFields,
          value: z.number().describe('Value ranked, or that the change runs to.'),
          time: z
            .string()
            .describe('Time of the value. Older than the time ranked at only with max_age_years.'),
          ...measuredFields,
        })
        .describe('One ranked entity.'),
    )
    .describe('This page of the ranking, in order, and by name where a rank is shared.'),
  positions: z
    .array(
      z
        .object({
          rank: z
            .number()
            .optional()
            .describe('Place in the whole ranking. Absent when it has none.'),
          reason: z
            .enum(['no_value', 'no_change', 'not_in_group'])
            .optional()
            .describe(
              'Why there is no rank: no value at the time (no_value), nothing to rank by when ranking by change (no_change), or not one of the entities ranked (not_in_group).',
            ),
          ...entityFields,
          value: z.number().optional().describe('Value at the time ranked.'),
          time: z.string().optional().describe('Time of the value.'),
          ...measuredFields,
          ...nearestFields,
        })
        .describe('Where one named entity stands.'),
    )
    .describe(
      'Each entity named in entities that the dataset has, on this page or not, in that order.',
    ),
  leftOut: z
    .object({
      aggregatesCount: z
        .number()
        .describe(
          'Groups of countries with values in the column that were not ranked, such as World, continents and income groups.',
        ),
      other: z
        .array(z.string().describe('An entity name.'))
        .describe(
          'Entities with values in the column that are neither countries nor known groups of countries and were not ranked. With within, only those in the region.',
        ),
      withoutValueCount: z.number().describe('Entities of the group with no value at the time.'),
      withoutChangeCount: z
        .number()
        .optional()
        .describe(
          'Entities of the group with a value but no change, or no percent change when that is ranked. By value they are ranked all the same. Given with change_from.',
        ),
      notInDatasetCount: z
        .number()
        .optional()
        .describe(
          'Current countries and territories, of the region if there is one, that the dataset never mentions. Given when countries are ranked.',
        ),
      missing: z
        .array(
          z
            .object({
              entity: z.string().describe('Name of the entity.'),
              code: entityFields.code,
              reason: z
                .enum(['no_value', 'no_change', 'not_in_dataset'])
                .describe(
                  'no_value: none at the time. no_change: a value, but no change or percent change to rank or show. not_in_dataset: the dataset never mentions it.',
                ),
              percentChangeOmitted: changeFields.percentChangeOmitted,
              ...nearestFields,
            })
            .describe('An entity with no value or no change.'),
        )
        .optional()
        .describe(
          'Everything the three counts count, by reason and then name. Given when include_missing is true.',
        ),
    })
    .describe('What the ranking does not cover. Former states with no value are not counted.'),
});

type Output = z.infer<typeof rankEntitiesOutput>;
type Row = Output['rows'][number];
type Position = Output['positions'][number];
type LeftOut = Output['leftOut'];
type Missing = NonNullable<LeftOut['missing']>[number];

/** One item of `rows`. */
export function describeRankedRow(
  { table }: RankedColumn,
  { rank, value, ...standing }: Ranking['ranked'][number],
): Row {
  return {
    rank,
    ...describeEntity(table.entities[standing.entity] as TableEntity),
    value: value.value,
    time: value.time,
    ...describeMeasured(standing),
  };
}

/** One item of `positions`, for any entity of the dataset. */
export function describePosition(
  ranked: RankedColumn,
  request: RankingRequest,
  { ranked: standings }: Ranking,
  entity: number,
): Position {
  const place = standings.find((standing) => standing.entity === entity);
  const standing = place ?? measureStanding(ranked, entity, request);
  return {
    ...(place ? { rank: place.rank } : { reason: whyUnranked(standing, request.group) }),
    ...describeEntity(ranked.table.entities[entity] as TableEntity),
    ...(standing.value && { value: standing.value.value, time: standing.value.time }),
    ...describeMeasured(standing),
    ...(!place && nearestTimes(ranked, standing, request)),
  };
}

/** Fills `leftOut`. Whatever the inputs, `missing` has as many items as its three counts together. */
export function describeLeftOutEntities(
  ranked: RankedColumn,
  request: RankingRequest,
  { withoutChange, withoutValue }: Ranking,
  includeMissing: boolean,
): LeftOut {
  const { entities } = ranked.table;
  const { notInDataset } = request.group;
  const { aggregates, others } = findOutsiders(ranked, request.group);
  const describeMissing =
    (reason: Missing['reason']) =>
    (standing: Standing): Missing => {
      const { code: entityCode, name } = entities[standing.entity] as TableEntity;
      return {
        entity: name,
        ...(entityCode !== undefined && { code: entityCode }),
        reason,
        ...(standing.change?.percentChangeOmitted && {
          percentChangeOmitted: standing.change.percentChangeOmitted,
        }),
        ...nearestTimes(ranked, standing, request),
      };
    };
  return {
    aggregatesCount: aggregates.length,
    other: others.map((index) => (entities[index] as TableEntity).name),
    withoutValueCount: withoutValue.length,
    ...(withoutChange && { withoutChangeCount: withoutChange.length }),
    ...(notInDataset && { notInDatasetCount: notInDataset.length }),
    ...(includeMissing && {
      missing: [
        ...withoutValue.map(describeMissing('no_value')),
        ...(withoutChange ?? []).map(describeMissing('no_change')),
        ...(notInDataset ?? []).map(
          (region): Missing => ({
            entity: region.name,
            code: region.code,
            reason: 'not_in_dataset',
          }),
        ),
      ],
    }),
  };
}

function describeMeasured({ change, start }: Pick<Standing, 'change' | 'start'>) {
  if (!start) return { ...change };
  const { timeIndex: _, ...shown } = start;
  return { start: shown, ...change };
}

/** The whole output as Markdown. What explains the ranking comes first, since it can be long. */
export function renderRankEntities(result: Output): string {
  const text = markdown();
  renderDataContext(text, result);
  renderSetup(text, result);
  renderPositions(text, result);
  renderLeftOut(text, result.leftOut);
  renderRows(text, result);
  renderCredit(text, result.credit);
  return text.build();
}

function renderSetup(text: MarkdownBuilder, result: Output): void {
  const { within } = result;
  text
    .h3('Ranking')
    .list(
      [
        labeled('Column', result.column, code),
        labeled('Time', result.time),
        labeled('Change from', result.changeFrom),
        labeled('Ranked by', result.rankBy, code),
        labeled('Order', result.order),
        labeled('Group', result.group),
        labeled('Within', within?.name),
        labeled('Region code', within?.code, code),
        labeled('Region defined by', within?.definedBy, code),
        labeled('Countries in the region', within?.memberCount),
        labeled('Change unit', result.changeUnit),
        labeled('Ranked', result.rankedCount),
        labeled('Eligible', result.eligibleCount),
      ].flat(),
    );
}

const NEAREST_HEADINGS: readonly string[] = ['Nearest before', 'Nearest after'];

type Measured = Pick<Row, 'start' | keyof typeof changeFields>;

/** The headings and cells for what one table has measured, which is nothing without `changeFrom`. */
function measuredParts(
  rows: readonly Measured[],
  changeFrom: string | undefined,
): {
  readonly cells: (row: Measured) => string[];
  readonly headings: readonly string[];
} {
  if (changeFrom === undefined) return { cells: () => [], headings: [] };
  const starts = startParts(rows, 'Start time');
  return {
    cells: (row) => [...starts.cells(row.start), ...changeCells(row)],
    headings: [...starts.headings, ...CHANGE_HEADINGS],
  };
}

function nearestCells({ nearestAfter, nearestBefore }: Pick<Position, keyof typeof nearestFields>) {
  return [nearestBefore, nearestAfter].map(valueCell);
}

function renderPositions(text: MarkdownBuilder, { changeFrom, positions }: Output): void {
  if (positions.length === 0) return;
  const measured = measuredParts(positions, changeFrom);
  text.h3('Positions of the named entities').table(
    [
      'Rank',
      'No rank because',
      ...ENTITY_HEADINGS,
      'Value',
      'Time',
      ...measured.headings,
      ...NEAREST_HEADINGS,
    ],
    positions.map((position) => [
      valueCell(position.rank),
      valueCell(position.reason),
      ...entityCells(position),
      valueCell(position.value),
      valueCell(position.time),
      ...measured.cells(position),
      ...nearestCells(position),
    ]),
  );
}

function renderLeftOut(text: MarkdownBuilder, leftOut: LeftOut): void {
  const { missing } = leftOut;
  text
    .h3('Not in the ranking')
    .list(
      [
        labeled('Aggregates', leftOut.aggregatesCount),
        labeled('Other entities', leftOut.other, codeList),
        labeled('Without a value', leftOut.withoutValueCount),
        labeled('Without a change', leftOut.withoutChangeCount),
        labeled('Not in the dataset', leftOut.notInDatasetCount),
      ].flat(),
    );
  if (!missing) return;
  text.h3('Missing');
  if (missing.length === 0) {
    text.paragraph('None.');
    return;
  }
  text.table(
    ['Entity', 'Code', 'Reason', 'Percent change omitted', ...NEAREST_HEADINGS],
    missing.map((item) => [
      escapeOneLine(item.entity),
      valueCell(item.code),
      valueCell(item.reason),
      valueCell(item.percentChangeOmitted),
      ...nearestCells(item),
    ]),
  );
}

function renderRows(text: MarkdownBuilder, { changeFrom, rows }: Output): void {
  text.h3('Rows');
  if (rows.length === 0) {
    text.paragraph('No rows on this page.');
    return;
  }
  const measured = measuredParts(rows, changeFrom);
  text.table(
    ['Rank', ...ENTITY_HEADINGS, 'Value', 'Time', ...measured.headings],
    rows.map((row) => [
      valueCell(row.rank),
      ...entityCells(row),
      valueCell(row.value),
      valueCell(row.time),
      ...measured.cells(row),
    ]),
  );
}
