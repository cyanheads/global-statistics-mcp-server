/**
 * @fileoverview The sentences a result with values can need: what is on other pages, why it is
 * empty, and what a reader could take for more than it is. Most return `undefined` when there is
 * nothing to say.
 * @module mcp-server/tools/data-notices
 */

import type { StagedTable } from '@/services/canvas/canvas-bridge.js';
import type {
  ColumnChanges,
  NoSharedTime,
  PeriodComparison,
  Series,
} from '@/services/owid/change.js';
import { atSamePartOfYear, partOfYear, type TimeKind } from '@/services/owid/periods.js';
import type { LeftOutColumn, ValueTimes } from '@/services/owid/row-selection.js';
import { joinNotices, literal, literalList, type Notice, notice } from './notice.js';

/** Where a page lies among the rows that match, and how to read the rest. */
export function describePaging(page: {
  /** The rows could be staged, and this call didn't ask for it. */
  readonly canStage: boolean;
  readonly nextOffset?: number | undefined;
  readonly offset: number;
  readonly total: number;
}): string | undefined {
  const { canStage, nextOffset, offset, total } = page;
  if (total > 0 && offset >= total) {
    const rows = total === 1 ? '1 row matches' : `${total} rows match`;
    return `${rows}, and offset ${offset} is past the last one. Offsets count from 0.`;
  }
  if (nextOffset === undefined) return;
  const alternative = canStage ? ', or set stage to query all of them with SQL' : '';
  return `${total} rows match. Continue with offset ${nextOffset}${alternative}.`;
}

/** What to do with the table a call staged, or why it has none. */
export function describeStaging(table: StagedTable | undefined): Notice {
  if (!table) return notice`No row matched, so no table was staged.`;
  const rows = table.rowCount === 1 ? 'The 1 row is' : `All ${table.rowCount} rows are`;
  return notice`${rows} in table ${literal(table.name)}. Call globalstats_dataframe_describe for its columns, then globalstats_dataframe_query.`;
}

/** Why no row matched. */
export type NoRows =
  /** Only labels were chosen. `columns` names the ones with values. */
  | { readonly columns: readonly string[]; readonly kind: 'only_labels' }
  /** Entities were named. `isElsewhere` when one of them has a value at another time. */
  | { readonly isElsewhere: boolean; readonly kind: 'named_entities' }
  /** `times` is absent when no entity ever has a value. */
  | { readonly kind: 'period'; readonly times: ValueTimes | undefined };

/** Explains an empty selection, with what to change. */
export function describeNoRows(reason: NoRows): Notice {
  switch (reason.kind) {
    case 'only_labels':
      return notice`The chosen columns only label the rows, and a row needs a value. Add one of these to columns: ${literalList(reason.columns)}.`;
    case 'named_entities':
      return notice`${
        reason.isElsewhere
          ? 'None of the named entities has a value in this period. withoutRows gives the times that have one.'
          : 'None of the named entities has a value in the chosen columns at any time.'
      }`;
    case 'period': {
      if (!reason.times) return notice`The chosen columns have no values at any time.`;
      const { first, last, nearestAfter, nearestBefore } = reason.times;
      const nearest =
        nearestBefore === undefined || nearestAfter === undefined
          ? ''
          : ` The nearest times with values are ${nearestBefore} and ${nearestAfter}.`;
      return notice`No entity has a value in this period. Values run from ${first} to ${last}.${nearest}`;
    }
  }
}

/** A column whose values can be from another time than their row, and the one that says which. */
export interface PinnedColumn {
  readonly name: string;
  readonly originalTime: string;
}

/** @param shown - Names of the columns in the result. */
export function describePinned(
  pinned: readonly PinnedColumn[],
  shown: readonly string[],
): Notice | undefined {
  if (pinned.length === 0) return;
  const names = literalList(pinned.map(({ name }) => name));
  const hidden = pinned
    .map(({ originalTime }) => originalTime)
    .filter((name) => !shown.includes(name));
  const base = notice`Values in ${names} can be from another time than their row and repeat across rows, so no change is given for them.`;
  if (hidden.length === 0) return base;
  const advice = notice`To see the time each is from, add to columns: ${literalList(hidden)}.`;
  return notice`${base} ${advice}`;
}

/** @param projections - Names of the projection columns whose change was left out. */
export function describeUnmeasured(projections: readonly string[]): Notice | undefined {
  if (projections.length === 0) return;
  return notice`No change is given for projections unless they are named in columns: ${literalList(projections)}.`;
}

/** More names than this are counted. A chart that has this many can spell each in 130 characters. */
const MAX_NAMED_COLUMNS = 3;

/** More entities than this are counted, since the notes in the result name them all. */
const MAX_NAMED_ENTITIES = 3;

/**
 * @param empty - Names of the columns left out because no named entity ever has a value in them.
 * @param columnCount - How many columns there were with them.
 */
export function describeEmptyColumns(
  empty: readonly string[],
  columnCount: number,
): Notice | undefined {
  if (empty.length === 0) return;
  if (empty.length > MAX_NAMED_COLUMNS) {
    return notice`${empty.length} of the ${columnCount} columns have no value for any of the named entities and were left out. globalstats_describe_dataset lists them.`;
  }
  const [subject, verb] =
    empty.length === 1 ? ['This column has', 'was'] : ['These columns have', 'were'];
  return notice`${subject} no value for any of the named entities and ${verb} left out: ${literalList(empty)}.`;
}

/** For `latest_only` rows of entities that have projections in the period and nothing observed. */
export function describeLatestProjections(): string {
  return 'Some of these rows are projections, because nothing was observed for that entity in the period.';
}

/** @param last - The last time in the period that has a projection, after the values shown. */
export function describeProjectionsAhead(last: string): string {
  return `These are the last observed values, and projections continue to ${last}. To read them, set from and to to later times.`;
}

/**
 * @param leftOut - The columns with values that `latest_only` rows leave out.
 * @param shownCount - How many rows are on the page.
 */
export function describeLeftOutValues(
  leftOut: readonly LeftOutColumn[],
  shownCount: number,
): Notice | undefined {
  const [first] = leftOut;
  if (!first) return;
  const isOneRow = shownCount === 1;
  const shown = leftOut.slice(0, MAX_NAMED_COLUMNS);
  const columns = joinNotices(
    shown.map(({ last, name, rowCount }) =>
      isOneRow
        ? notice`${literal(name)} (up to ${last})`
        : notice`${literal(name)} in ${rowCount} of these rows (up to ${last})`,
    ),
    ', ',
  );
  if (!columns) return;
  const others = leftOut.length - shown.length;
  const more = others === 0 ? '' : ` and ${others} more ${others === 1 ? 'column' : 'columns'}`;
  const which = leftOut.length === 1 ? 'it' : 'one of these columns';
  return notice`${isOneRow ? 'The' : 'Each'} row shows one time, so earlier values are left out: ${columns}${more}. Name ${which} alone in columns to read its own latest values.`;
}

/**
 * For observed values at times still to come. The upstream marks only some projections as such.
 *
 * @param future - How many of the `latest_only` rows on the page are at such a time, and the last one.
 * @param lastBegun - The last time that isn't and has a value, if there is one.
 */
export function describeFutureRows(
  future: { readonly last: string; readonly rowCount: number },
  shownCount: number,
  lastBegun: string | undefined,
): string {
  const { last, rowCount } = future;
  const isOne = rowCount === 1;
  const rows =
    rowCount < shownCount ? `${rowCount} of these rows` : isOne ? 'The row' : 'These rows';
  const times = isOne
    ? `is for a time still to come (${last})`
    : `are for times still to come (up to ${last})`;
  const advice = lastBegun === undefined ? '' : ` Pass to ${lastBegun} to leave such times out.`;
  return `${rows} ${times}, so ${isOne ? 'its' : 'their'} values are projections, although the column names do not say so.${advice}`;
}

/**
 * The same for a ranking.
 *
 * @param earlier - A time to rank at instead, if there is one.
 */
export function describeFutureTime(time: string, earlier: string | undefined): string {
  const advice =
    earlier === undefined ? '' : ` Set time to an earlier one, such as ${earlier}, to avoid that.`;
  return `${time} is still to come, so the values for it are projections, although the column name does not say so.${advice}`;
}

/** @param names - Entities with a change across a break in method. A name can repeat. */
export function describeBreaks(names: readonly string[]): Notice | undefined {
  const entities = [...new Set(names)];
  const [first] = entities;
  if (first === undefined) return;
  const [subject, part]: readonly [Notice, string] =
    entities.length === 1
      ? [notice`The change for ${literal(first)} crosses`, 'it']
      : [notice`The changes for ${listEntities(entities)} cross`, 'each'];
  return notice`${subject} a break in method, so part of ${part} can come from the new method and not from real change. annotations says when each break was.`;
}

function listEntities(entities: readonly string[]): Notice {
  if (entities.length > MAX_NAMED_ENTITIES) return notice`${entities.length} of these entities`;
  return notice`${literalList(entities.slice(0, -1))} and ${literal(entities.at(-1) as string)}`;
}

/** Units whose values often follow the seasons. A date is seldom chosen for its place in the year. */
const SEASONAL_KINDS: ReadonlySet<TimeKind> = new Set(['month', 'quarter', 'week']);

/** The two times of a change. */
export interface ChangePeriod {
  readonly end: string;
  readonly start: string;
}

/**
 * Warns of a change that sets one part of a year against another, such as a January against a June.
 *
 * @param changes - Those in the result.
 * @param options.canStartAt - Whether there are values for the changes to start at, at another time.
 * @param options.input - The input that sets the start.
 */
export function describeSeasons(
  changes: readonly ChangePeriod[],
  options: {
    readonly canStartAt: (time: string) => boolean;
    readonly input: 'change_from' | 'from';
    readonly kind: TimeKind;
  },
): string | undefined {
  const { canStartAt, input, kind } = options;
  if (!SEASONAL_KINDS.has(kind)) return;
  const [uneven] = changes.filter(({ end, start }) => partOfYear(start) !== partOfYear(end));
  if (!uneven) return;
  const { end, start } = uneven;
  const isShared = changes.every((one) => one.start === start && one.end === end);
  const aligned = isShared ? atSamePartOfYear(start, end) : undefined;
  // Within one year, the same part of it is the end itself.
  const advice =
    aligned === undefined || aligned === end || !canStartAt(aligned)
      ? `Choose times in the same ${kind} of their years to rule that out.`
      : `Pass ${input} ${aligned} to compare the same ${kind}.`;
  return `A change here runs from ${start} to ${end}, two different parts of the year, so the seasons can account for some of it. ${advice}`;
}

/**
 * Says when changes run over different periods, and which `from` and `to` would align them.
 *
 * @param changes - The changes that were compared.
 */
export function describePeriodComparison(
  comparison: PeriodComparison,
  changes: readonly ColumnChanges[],
): Notice | undefined {
  switch (comparison.kind) {
    case 'same':
      return;
    case 'shared':
      return comparison.from === comparison.to
        ? notice`Start and end times differ, and ${comparison.from} is the only time with a value in every one, so they have no period in common to measure change over.`
        : notice`Start and end times differ. Pass from ${comparison.from} and to ${comparison.to} to measure every change over the same period.`;
    case 'none': {
      if (comparison.reason.kind === 'separate_columns') {
        const isComparable = changes.some(({ results }) => results.length > 1);
        const advice = isComparable ? ' To compare entities, name one of them in columns.' : '';
        return notice`Start and end times differ, and no row has a value in more than one of these columns, so their changes have no period in common.${advice}`;
      }
      if (comparison.reason.kind === 'no_shared_end') {
        return notice`Start and end times differ, and there is no time at which every change could end, since one in a projection ends at a projected value. Leave out what does not overlap to compare the rest over one period.`;
      }
      const reason = explain(comparison.reason, seriesNamer(changes));
      return notice`Start and end times differ, and no time has a value in every one. ${reason} Leave out what does not overlap to compare the rest over one period.`;
    }
  }
}

function explain(
  reason: Exclude<NoSharedTime, { kind: 'no_shared_end' | 'separate_columns' }>,
  nameOf: (series: Series) => Notice,
): Notice {
  switch (reason.kind) {
    case 'missing': {
      const others = reason.count - 1;
      const pairs = others === 1 ? 'pair' : 'pairs';
      const more =
        others === 0 ? '' : ` The same is true of ${others} other ${pairs} of entity and column.`;
      return notice`${literal(reason.series.entity)} has no value for ${literal(reason.series.column)} in the period.${more}`;
    }
    case 'apart':
      return notice`${nameOf(reason.earlier)} ends at ${reason.earlier.end}, before ${nameOf(reason.later)} starts at ${reason.later.start}.`;
    case 'interleaved':
      return reason.other
        ? notice`${nameOf(reason.series)} and ${nameOf(reason.other)} never have a value at the same time.`
        : notice`${nameOf(reason.series)} has no value at the times the others share.`;
  }
}

/** Names a series by what tells it from the others: its entity, its column or both. */
function seriesNamer(changes: readonly ColumnChanges[]): (series: Series) => Notice {
  if (changes.filter(({ results }) => results.length > 0).length === 1)
    return ({ entity }) => literal(entity);
  const entities = new Set(changes.flatMap(({ results }) => results.map(({ entity }) => entity)));
  if (entities.size === 1) return ({ column }) => literal(column);
  return ({ column, entity }) => notice`${literal(column)} for ${literal(entity)}`;
}
