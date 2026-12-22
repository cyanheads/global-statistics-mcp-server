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
import type { ValueTimes } from '@/services/owid/row-selection.js';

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
export function describeStaging(table: StagedTable | undefined): string {
  if (!table) return 'No row matched, so no table was staged.';
  const rows = table.rowCount === 1 ? 'The 1 row is' : `All ${table.rowCount} rows are`;
  return `${rows} in table ${table.name}. Call globalstats_dataframe_describe for its columns, then globalstats_dataframe_query.`;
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
export function describeNoRows(reason: NoRows): string {
  switch (reason.kind) {
    case 'only_labels':
      return `The chosen columns only label the rows, and a row needs a value. Add one of these to columns: ${reason.columns.join(', ')}.`;
    case 'named_entities':
      return reason.isElsewhere
        ? 'None of the named entities has a value in this period. withoutRows gives the times that have one.'
        : 'None of the named entities has a value in the chosen columns at any time.';
    case 'period': {
      if (!reason.times) return 'The chosen columns have no values at any time.';
      const { first, last, nearestAfter, nearestBefore } = reason.times;
      const nearest =
        nearestBefore === undefined || nearestAfter === undefined
          ? ''
          : ` The nearest times with values are ${nearestBefore} and ${nearestAfter}.`;
      return `No entity has a value in this period. Values run from ${first} to ${last}.${nearest}`;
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
): string | undefined {
  if (pinned.length === 0) return;
  const names = pinned.map(({ name }) => name).join(', ');
  const hidden = pinned
    .map(({ originalTime }) => originalTime)
    .filter((name) => !shown.includes(name));
  const advice =
    hidden.length === 0
      ? ''
      : ` To see the time each is from, add to columns: ${hidden.join(', ')}.`;
  return `Values in ${names} can be from another time than their row and repeat across rows, so no change is given for them.${advice}`;
}

/** @param projections - Names of the projection columns whose change was left out. */
export function describeUnmeasured(projections: readonly string[]): string | undefined {
  if (projections.length === 0) return;
  return `No change is given for projections unless they are named in columns: ${projections.join(', ')}.`;
}

/** More names than this are counted. A chart that has this many can spell each in 130 characters. */
const MAX_NAMED_COLUMNS = 3;

/**
 * @param empty - Names of the columns left out because no named entity ever has a value in them.
 * @param columnCount - How many columns there were with them.
 */
export function describeEmptyColumns(
  empty: readonly string[],
  columnCount: number,
): string | undefined {
  if (empty.length === 0) return;
  if (empty.length > MAX_NAMED_COLUMNS) {
    return `${empty.length} of the ${columnCount} columns have no value for any of the named entities and were left out. globalstats_describe_dataset lists them.`;
  }
  const [subject, verb] =
    empty.length === 1 ? ['This column has', 'was'] : ['These columns have', 'were'];
  return `${subject} no value for any of the named entities and ${verb} left out: ${empty.join(', ')}.`;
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
 * Says when changes run over different periods, and which `from` and `to` would align them.
 *
 * @param changes - The changes that were compared.
 */
export function describePeriodComparison(
  comparison: PeriodComparison,
  changes: readonly ColumnChanges[],
): string | undefined {
  switch (comparison.kind) {
    case 'same':
      return;
    case 'shared':
      return comparison.from === comparison.to
        ? `Start and end times differ, and ${comparison.from} is the only time with a value in every one, so they have no period in common to measure change over.`
        : `Start and end times differ. Pass from ${comparison.from} and to ${comparison.to} to measure every change over the same period.`;
    case 'none': {
      if (comparison.reason.kind === 'separate_columns') {
        const isComparable = changes.some(({ results }) => results.length > 1);
        const advice = isComparable ? ' To compare entities, name one of them in columns.' : '';
        return `Start and end times differ, and no row has a value in more than one of these columns, so their changes have no period in common.${advice}`;
      }
      const reason = explain(comparison.reason, seriesNamer(changes));
      return `Start and end times differ, and no time has a value in every one. ${reason} Leave out what does not overlap to compare the rest over one period.`;
    }
  }
}

function explain(
  reason: Exclude<NoSharedTime, { kind: 'separate_columns' }>,
  nameOf: (series: Series) => string,
): string {
  switch (reason.kind) {
    case 'missing': {
      const others = reason.count - 1;
      const pairs = others === 1 ? 'pair' : 'pairs';
      const more =
        others === 0 ? '' : ` The same is true of ${others} other ${pairs} of entity and column.`;
      return `${reason.series.entity} has no value for ${reason.series.column} in the period.${more}`;
    }
    case 'apart':
      return `${nameOf(reason.earlier)} ends at ${reason.earlier.end}, before ${nameOf(reason.later)} starts at ${reason.later.start}.`;
    case 'interleaved':
      return reason.other
        ? `${nameOf(reason.series)} and ${nameOf(reason.other)} never have a value at the same time.`
        : `${nameOf(reason.series)} has no value at the times the others share.`;
  }
}

/** Names a series by what tells it from the others: its entity, its column or both. */
function seriesNamer(changes: readonly ColumnChanges[]): (series: Series) => string {
  if (changes.filter(({ results }) => results.length > 0).length === 1)
    return ({ entity }) => entity;
  const entities = new Set(changes.flatMap(({ results }) => results.map(({ entity }) => entity)));
  if (entities.size === 1) return ({ column }) => column;
  return ({ column, entity }) => `${column} for ${entity}`;
}
