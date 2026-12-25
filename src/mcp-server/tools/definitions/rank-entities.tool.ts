/**
 * @fileoverview Ranks countries by one column of a dataset, or by how it changed, and says who has
 * no rank.
 * @module mcp-server/tools/definitions/rank-entities.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { toolSwitches } from '@/config/server-config.js';
import { crossesBreak, type EntitySpan, scopeAnnotations } from '@/services/owid/annotations.js';
import {
  annotationsOn,
  changeUnitOf,
  originalTimeColumn,
  percentChangeBarrier,
  sameUnit,
  startColumns,
} from '@/services/owid/change.js';
import { creditFor } from '@/services/owid/credit.js';
import type { NumberColumn, TableColumn, TableEntity } from '@/services/owid/data-table.js';
import {
  DATASET_RECOVERY,
  datasetUnreadable,
  invalidTime,
  unknownColumn,
} from '@/services/owid/dataset-errors.js';
import { getDatasetService, type LoadedDataset } from '@/services/owid/dataset-service.js';
import { resolveEntities } from '@/services/owid/entity-resolver.js';
import { openCall } from '@/services/owid/owid-client.js';
import { countBegun, exampleTime, type Period } from '@/services/owid/periods.js';
import {
  type AskedTime,
  atOwnTimes,
  chooseGroup,
  chooseTime,
  hasAnyValue,
  measureStanding,
  type RankedColumn,
  type Ranking,
  type RankingGroup,
  type RankingRequest,
  rankEntities,
  readAskedTime,
  type Standing,
} from '@/services/owid/ranking.js';
import {
  changeFromRequired,
  columnNotNumeric,
  columnRequired,
  RANKING_RECOVERY,
  unknownRegion,
} from '@/services/owid/ranking-errors.js';
import { lookUpPlace, type Region } from '@/services/owid/regions.js';
import { valueTimes } from '@/services/owid/row-selection.js';
import { blankAsUnset } from '../blank-as-unset.js';
import { countInput, placeListInput } from '../count-input.js';
import {
  describeBreaks,
  describeFutureTime,
  describePaging,
  describeSeasons,
} from '../data-notices.js';
import { datasetInput, describeData } from '../dataset-fields.js';
import { type NoticeInput, noticeTrailer, renderChartNotice, setNotice } from '../notice.js';
import {
  describeLeftOutEntities,
  describePosition,
  describeRankedRow,
  rankEntitiesOutput,
  renderRankEntities,
} from '../rank-entities-output.js';
import {
  describeBelowZero,
  describeEmptyTime,
  describeFormerStates,
  describeGroupChange,
  describeLeftOut,
  describeNeverValued,
  describeOwnTimes,
  describeTimeChoice,
  describeUnrankable,
  type RankingWords,
} from '../ranking-notices.js';
import { columnText, placeText } from '../text-input.js';
import { timeInput } from '../time-input.js';

const TOOL = 'globalstats_rank_entities';

const { clampLimits } = toolSwitches();

const limitInput = countInput(
  {
    cap: 5000,
    default: 20,
    description: 'Ranked entities to return; 300 holds every country.',
    field: 'limit',
    tool: TOOL,
  },
  clampLimits,
);

const entitiesInput = placeListInput(
  {
    cap: 100,
    description: 'Entities whose place to report, wherever in the ranking they fall.',
    field: 'entities',
    itemDescription: 'A country, region or other entity: its English name, ISO code or OWID_ code.',
    tool: TOOL,
  },
  clampLimits,
);

export const rankEntitiesTool = tool(TOOL, {
  title: 'Rank countries',
  description:
    'Rank every country by its value at one time, or by its change since an earlier one, and report where named entities stand. Can also name the countries that have no value. World, continents and income groups are left out unless asked for. Limit to a region such as Africa or the European Union with within. To read values over several times, use globalstats_get_data.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    dataset: datasetInput,
    column: blankAsUnset(columnText.optional()).describe(
      'Name of the column to rank by. Needed when the dataset has several numeric columns of observations; the error then lists them. Name a projection to rank it.',
    ),
    time: timeInput(
      'Time to rank at, such as 2023, 2019-01, 2014-Q2, 2009-W40 or 2020-01-09. Years before 1 CE are negative. A time finer than the data is refused. A longer one, such as a year for daily data, stands for the latest time in it at which at least half of the ranked entities have a value. Omit for the latest such time in the dataset.',
    ),
    change_from: timeInput(
      "Earlier time to measure change from, written like time. Adds each entity's value then and its change since. A year for monthly data stands for the month of time in that year when at least half of the ranked entities have a value then, and otherwise for the latest month in which half do. When column is a projection with no value then, the start is read from the observed column with the same title and unit, so population in 2050 can be compared with 2000.",
    ),
    rank_by: z
      .enum(['value', 'change', 'percent_change'])
      .default('value')
      .describe(
        'What to order by. change and percent_change need change_from. Use change for percentages, for temperatures in °C or °F and for scores that go below 0, none of which have a percent_change. Use it too for balances that can be negative, such as net migration, where percent_change leaves out every entity that starts below 0 or close to it.',
      ),
    max_age_years: z
      .number()
      .int()
      .min(0)
      .max(100)
      .default(0)
      .describe(
        'How many years older than time, or than change_from, a value may be. Above 0, an entity with no value at that time is ranked by its latest one within this many years, shown with its own time. For data from occasional surveys, such as poverty.',
      ),
    order: z
      .enum(['highest', 'lowest'])
      .default('highest')
      .describe('Which end comes first. By change, lowest puts the largest falls first.'),
    group: z
      .enum(['countries', 'aggregates', 'all'])
      .default('countries')
      .describe(
        'What to rank: countries and territories (former states such as the USSR too), aggregates (World, continents, income groups and other regions), or all entities together. Not used with within, which ranks countries.',
      ),
    within: blankAsUnset(placeText.optional()).describe(
      'A region whose countries to rank, by name or code: Africa, European Union (27), High-income countries, Africa (WHO). Its current members are used for every time. For a group that is not a listed region, such as the G7, name its members in entities instead.',
    ),
    entities: entitiesInput.schema,
    include_missing: z
      .boolean()
      .default(false)
      .describe(
        'Name the countries that have no value or no change, including those the dataset does not cover at all.',
      ),
    limit: limitInput.schema,
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Ranked entities to skip. If retrievedAt differs from the page before, the data was reloaded in between: start again at 0.',
      ),
  }),
  output: rankEntitiesOutput,
  enrichment: {
    nextOffset: z
      .number()
      .optional()
      .describe('Value of offset for the next page. Absent on the last one.'),
    notice: z.string().optional().describe('What to know about this result, or what to try next.'),
  },
  enrichmentTrailer: {
    nextOffset: { label: 'Next offset' },
    notice: noticeTrailer,
  },
  errors: [
    {
      reason: 'invalid_dataset',
      code: JsonRpcErrorCode.ValidationError,
      when: 'dataset is not a chart slug, a chart URL or an indicator ID.',
      recovery: DATASET_RECOVERY.invalid_dataset,
      thrownBy: 'service',
    },
    {
      reason: 'dataset_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No chart has this slug, or no indicator has this ID.',
      recovery: DATASET_RECOVERY.dataset_not_found,
      thrownBy: 'service',
    },
    {
      reason: 'view_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The chart holds several datasets and a dimension is unset.',
      recovery: DATASET_RECOVERY.view_required,
      thrownBy: 'service',
    },
    {
      reason: 'unknown_view',
      code: JsonRpcErrorCode.NotFound,
      when: 'The chart does not publish this dimension, choice or combination.',
      recovery: DATASET_RECOVERY.unknown_view,
      thrownBy: 'service',
    },
    {
      reason: 'not_redistributable',
      code: JsonRpcErrorCode.Forbidden,
      when: 'The producer does not let Our World in Data re-share the values.',
      recovery: DATASET_RECOVERY.not_redistributable,
      thrownBy: 'service',
    },
    {
      reason: 'dataset_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The download is larger than the server reads for one dataset.',
      recovery: DATASET_RECOVERY.dataset_too_large,
      thrownBy: 'service',
    },
    {
      reason: 'unknown_column',
      code: JsonRpcErrorCode.ValidationError,
      when: 'column is not a column of the dataset.',
      recovery: DATASET_RECOVERY.unknown_column,
      thrownBy: 'service',
    },
    {
      reason: 'column_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The dataset has several numeric columns and none was chosen.',
      recovery: RANKING_RECOVERY.column_required,
      thrownBy: 'service',
    },
    {
      reason: 'column_not_numeric',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The column holds text, or the dataset has no numeric column.',
      recovery: RANKING_RECOVERY.column_not_numeric,
      thrownBy: 'service',
    },
    {
      reason: 'invalid_time',
      code: JsonRpcErrorCode.ValidationError,
      when: 'time or change_from is an impossible date or finer than the dataset, or change_from is not before time.',
      recovery: DATASET_RECOVERY.invalid_time,
      thrownBy: 'service',
    },
    {
      reason: 'change_from_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'rank_by is change or percent_change and change_from is not set.',
      recovery: RANKING_RECOVERY.change_from_required,
      thrownBy: 'service',
    },
    {
      reason: 'unknown_region',
      code: JsonRpcErrorCode.NotFound,
      when: 'within names no region that has member countries.',
      recovery: RANKING_RECOVERY.unknown_region,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Our World in Data is limiting requests.',
      recovery: DATASET_RECOVERY.rate_limited,
      retryable: true,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { max_age_years: maxAgeYears, order, rank_by: rankBy } = input;
    if (rankBy !== 'value' && input.change_from === undefined) throw changeFromRequired(rankBy);
    const region = input.within === undefined ? undefined : findRegionGroup(input.within);
    const served = limitInput.clamp(input.limit, ctx);
    const servedEntities = entitiesInput.clamp(input.entities, ctx);

    const load = await getDatasetService().load(input.dataset, openCall(ctx));
    const { dataset, table: rowTable } = load.dataset;
    const source = chooseColumn(load.dataset, input.column);
    const ranked = atOwnTimes(rowTable, source);
    if (!ranked) {
      const problem = 'The times that the values of this column are from make no sense.';
      throw datasetUnreadable(dataset, problem, { column: source.name });
    }
    const { column, table } = ranked;

    const group = chooseGroup(table, input.group, region);
    const asked = readAsked(ranked, input);
    const time = chooseTime(ranked, group, { asked: asked.time, maxAgeYears });
    if (time && asked.changeFrom && asked.changeFrom.day >= time.day) {
      const notEarlier = { changeFrom: asked.changeFrom.label, time: time.label } as const;
      throw invalidTime({ kind: 'not_earlier', ...notEarlier }, exampleTime(ranked.table.timeAxis));
    }
    const changeFrom =
      asked.changeFrom &&
      chooseTime(ranked, group, {
        asked: asked.changeFrom,
        before: time,
        columns: startColumns(ranked),
        maxAgeYears,
      });
    const request: RankingRequest = { changeFrom, group, order, rankBy, time };
    const ranking = rankEntities(ranked, request);

    const total = ranking.ranked.length;
    const page = ranking.ranked.slice(input.offset, input.offset + served.count);
    const pageEnd = input.offset + page.length;
    const nextOffset = page.length > 0 && pageEnd < total ? pageEnd : undefined;
    const { matches, misses } = resolveEntities(servedEntities.places ?? [], table.entities);
    const named = matches.map(({ entityIndex }) => entityIndex);
    const namedStandings = named.map((entity) => measureStanding(ranked, entity, request));
    // Every page has the columns and the credit of the whole ranking, whoever is on it.
    const isStartedElsewhere = [
      ...ranking.ranked,
      ...(ranking.withoutChange ?? []),
      ...namedStandings,
    ].some(({ start }) => start?.column !== undefined);
    const read: readonly [NumberColumn, ...NumberColumn[]] =
      isStartedElsewhere && ranked.observed ? [column, ranked.observed] : [column];

    if (nextOffset !== undefined) ctx.enrich({ nextOffset });
    const words: RankingWords = { group, maxAgeYears };
    const barrier =
      rankBy === 'percent_change'
        ? // The observed column can be what leaves nobody with a percentage.
          (percentChangeBarrier([column]) ?? (total === 0 ? percentChangeBarrier(read) : undefined))
        : undefined;
    const rankedEntities = ranking.ranked.map(
      ({ entity }) => table.entities[entity] as TableEntity,
    );
    const shown = [...page, ...namedStandings];
    const measured = [...ranking.ranked, ...namedStandings].filter(hasChange);
    setNotice(ctx, [
      served.notice,
      servedEntities.notice,
      ...load.notices.map(renderChartNotice),
      describeGroupChange(
        group.changedBecause,
        rankedEntities.some(({ kind }) => kind === 'country'),
      ),
      table === rowTable ? undefined : describeOwnTimes(column.name, table.timeAxis.kind),
      describeTimeChoice('time', time, words, periodOf(asked.time)),
      describeUnmarkedProjections(ranked, request, ranking, load.dataset.retrievedAt),
      describeTimeChoice('change_from', changeFrom, words, periodOf(asked.changeFrom)),
      ...describeGaps(ranked, request, words, table === rowTable ? rowTable.columns : []),
      barrier && describeUnrankable(barrier),
      rankBy === 'percent_change'
        ? describeBelowZero(ranking.withoutChange ?? [], words)
        : undefined,
      describeFormerStates(rankedEntities),
      describeSeasons(
        measured.map(({ start, value }) => ({ end: value.time, start: start.time })),
        {
          canStartAt: (label) => canHalfStartAt(ranked, measured, label),
          input: 'change_from',
          kind: table.timeAxis.kind,
        },
      ),
      describeBreaks(
        shown.flatMap((standing) => {
          const span = spanOf(ranked, standing);
          const notes = standing.start ? annotationsOn(ranked, standing.start) : [];
          return span?.isChange && crossesBreak(notes, span) ? [span.entity] : [];
        }),
      ),
      input.include_missing
        ? undefined
        : describeLeftOut(
            {
              // None of them can have one, and naming them all would not help.
              withoutChange: barrier ? undefined : ranking.withoutChange?.length,
              withoutValue: ranking.withoutValue.length,
            },
            {
              changeFrom: changeFrom?.label,
              isPercentChange: rankBy === 'percent_change',
              time: time?.label,
            },
            words,
          ),
      describePaging({ canStage: false, nextOffset, offset: input.offset, total }),
    ]);

    const changeUnit = changeFrom && changeUnitOf(column);
    return {
      ...describeData(load, {
        annotations: scopeAnnotations(
          read,
          shown.flatMap((standing) => spanOf(ranked, standing) ?? []),
        ),
        columns: read,
        credit: creditFor(load.dataset.url, read),
        unmatched: misses,
      }),
      timeKind: table.timeAxis.kind,
      column: column.name,
      ...(time && { time: time.label }),
      ...(changeFrom && { changeFrom: changeFrom.label }),
      rankBy,
      order,
      group: group.name,
      ...(group.within && { within: describeWithin(group.within) }),
      ...(changeUnit && { changeUnit }),
      rankedCount: total,
      eligibleCount: ranking.eligibleCount,
      rows: page.map((standing) => describeRankedRow(ranked, standing)),
      positions: named.map((entity) => describePosition(ranked, request, ranking, entity)),
      leftOut: describeLeftOutEntities(ranked, request, ranking, input.include_missing),
    };
  },

  format: (result) => [{ type: 'text', text: renderRankEntities(result) }],
});

/**
 * Speaks up when values ranked are for a time that had not begun when they were read. With older
 * values let in, those at a time still to come can all be from before it.
 */
function describeUnmarkedProjections(
  ranked: RankedColumn,
  { changeFrom, group, time }: RankingRequest,
  ranking: Ranking,
  retrievedAt: string,
): string | undefined {
  const { column, table } = ranked;
  if (!time || column.role !== 'observation') return;
  const begun = countBegun(table.timeAxis, retrievedAt);
  if (!ranking.ranked.some(({ value }) => value.timeIndex >= begun)) return;
  const { anchorDay: day, label } = table.timeAxis.periods[begun] as Period;
  const earlier = chooseTime(ranked, group, { before: { day, label }, maxAgeYears: 0 });
  // A change has to start before the time ranked at.
  const isUsable = earlier && (!changeFrom || changeFrom.day < earlier.day);
  return describeFutureTime(time.label, isUsable ? earlier.label : undefined);
}

/** A standing with a change, and so with both of its values. */
type ChangedStanding = Standing & Required<Pick<Standing, 'change' | 'start' | 'value'>>;

function hasChange(standing: Standing): standing is ChangedStanding {
  return standing.change !== undefined;
}

/** Whether at least half of some entities have a value to start a change at, at a time. */
function canHalfStartAt(
  ranked: RankedColumn,
  standings: readonly Standing[],
  label: string,
): boolean {
  const { table } = ranked;
  const time = table.timeAxis.periods.findIndex((period) => period.label === label);
  if (time < 0) return false;
  const able = standings.filter(({ entity }) =>
    startColumns(ranked).some((column) =>
      hasAnyValue({ column, table }, entity, { end: time + 1, start: time }),
    ),
  );
  return able.length * 2 >= standings.length;
}

/** The region a caller names, which must have countries to rank. */
function findRegionGroup(input: string): Region {
  const region = lookUpPlace(input);
  if (!region || region.members.length === 0) throw unknownRegion(input);
  return region;
}

/** The named column, or the only one there is to rank. Projections are only ranked by name. */
function chooseColumn({ dataset, table }: LoadedDataset, name: string | undefined): NumberColumn {
  const numeric = table.columns.filter(isNumeric);
  if (name !== undefined) {
    const column = table.columns.find((candidate) => candidate.name === name);
    if (!column) {
      const known = table.columns.map((candidate) => candidate.name);
      throw unknownColumn(dataset, [name], known);
    }
    if (!isNumeric(column)) throw columnNotNumeric(dataset, name, numeric);
    return column;
  }
  const observed = numeric.filter(({ role }) => role === 'observation');
  const [column, ...others] = observed.length > 0 ? observed : numeric;
  if (!column) throw columnNotNumeric(dataset, undefined, numeric);
  if (others.length > 0) throw columnRequired(dataset, numeric);
  return column;
}

function isNumeric(column: TableColumn): column is NumberColumn {
  return column.valueType === 'number';
}

function readAsked(
  ranked: RankedColumn,
  input: { readonly change_from?: string | undefined; readonly time?: string | undefined },
): { readonly changeFrom?: AskedTime | undefined; readonly time?: AskedTime | undefined } {
  const read = (text: string | undefined): AskedTime | undefined => {
    if (text === undefined) return;
    const result = readAskedTime(text, ranked.table.timeAxis);
    if (!result.ok) throw invalidTime(result.problem, exampleTime(ranked.table.timeAxis));
    return result.asked;
  };
  return { changeFrom: read(input.change_from), time: read(input.time) };
}

/** A longer period than the dataset's own, which left a time in it to pick. */
function periodOf(asked: AskedTime | undefined): string | undefined {
  return asked && !asked.isExact ? asked.label : undefined;
}

/**
 * Explains the times at which nobody in the group has a value.
 *
 * @param columns - Where to look for one that has values then, such as a projection.
 */
function describeGaps(
  ranked: RankedColumn,
  { changeFrom, group, time }: RankingRequest,
  words: RankingWords,
  columns: readonly TableColumn[],
): readonly NoticeInput[] {
  const { column, table } = ranked;
  const { entities } = group;
  const isEmptyAt = (
    { span }: NonNullable<RankingRequest['time']>,
    candidates: readonly NumberColumn[],
  ): boolean =>
    !candidates.some((candidate) =>
      entities.some((entity) => hasAnyValue({ column: candidate, table }, entity, span)),
    );

  if (!valueTimes(table, { columns: [column], entities, times: { end: 0, start: 0 } })) {
    return [describeNeverValued(words)];
  }
  const describe = (input: 'change_from' | 'time', at: RankingRequest['time']) => {
    const counted = input === 'change_from' ? startColumns(ranked) : [column];
    if (!at || !isEmptyAt(at, counted)) return;
    const times = valueTimes(table, { columns: counted, entities, times: at.span });
    if (!times) return;
    const countedNames = new Set(counted.map(({ name }) => name));
    const others = columns
      .filter(isNumeric)
      // A pinned column has values on rows of times that they aren't from.
      .filter((other) => !originalTimeColumn(other, columns))
      .filter((other) => !countedNames.has(other.name))
      .filter((other) => input === 'time' || sameUnit(other, column))
      .filter((other) => !isEmptyAt(at, [other]))
      .map(({ name }) => name);
    return describeEmptyTime(input, at.label, times, words, others);
  };
  return [describe('time', time), describe('change_from', changeFrom)];
}

function describeWithin({ memberCount, region }: NonNullable<RankingGroup['within']>) {
  const { code, definedBy, name } = region;
  return { name, code, definedBy, memberCount };
}

/** The times a result shows for an entity: its value, and its start when change is measured. */
function spanOf(
  { table }: RankedColumn,
  { entity, start, value }: Standing,
): EntitySpan | undefined {
  const { periods } = table.timeAxis;
  const first = start ?? value;
  const last = value ?? start;
  if (!first || !last) return;
  return {
    entity: (table.entities[entity] as TableEntity).name,
    first: periods[first.timeIndex] as Period,
    isChange: first !== last,
    last: periods[last.timeIndex] as Period,
  };
}
