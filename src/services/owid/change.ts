/**
 * @fileoverview Measures change between two times, and finds the period that several changes share.
 * @module services/owid/change
 */

import { originalTimePrefix } from './chart-columns.js';
import { type DataTable, readCell, type TableColumn } from './data-table.js';
import {
  firstRowWithValue,
  hasValue,
  lastRowWithValue,
  rowsInRange,
  type TimeRange,
  timeLabel,
} from './row-selection.js';

/** A value and the time it is from, spelled as the dataset spells it. */
export interface TimedValue {
  readonly time: string;
  readonly value: number | string;
}

/** Why a change has no percentage. */
export type PercentChangeOmission =
  'negative_base' | 'not_numeric' | 'percentage_unit' | 'single_time' | 'zero_base';

/** The difference between two values. What can't be stated truthfully is left out. */
export interface Change {
  /** End minus start. Absent for text and when both values are the same observation. */
  readonly change?: number;
  readonly percentChange?: number;
  /** Set exactly when `percentChange` is absent. */
  readonly percentChangeOmitted?: PercentChangeOmission;
}

/** One entity's change in one column. */
export interface EntityChange extends Change {
  readonly end: TimedValue;
  /** Index into the table's entities. */
  readonly entity: number;
  readonly start: TimedValue;
  /** The periods of `start` and `end`, as indexes into the table's periods. */
  readonly times: { readonly end: number; readonly start: number };
}

/** The changes in one column, for the entities that have a value in the period. */
export interface ColumnChanges {
  readonly column: TableColumn;
  readonly results: readonly EntityChange[];
}

/** One entity's values in one column. */
export interface Series {
  readonly column: string;
  readonly entity: string;
}

/** Whether several changes run over one period, and which period would make them. */
export type PeriodComparison =
  /** They already do, or there is nothing to compare. */
  | { readonly kind: 'same' }
  /** Every series has a value at `from` and at `to`, and no wider pair has that. */
  | { readonly from: string; readonly kind: 'shared'; readonly to: string }
  | { readonly kind: 'none'; readonly reason: NoSharedTime };

/** Why no time has a value in every series. */
export type NoSharedTime =
  /** Each row fills one column, so two columns are never measured at one time. */
  | { readonly kind: 'separate_columns' }
  /** At least one series has no value in the period. `series` is the first of `count`. */
  | { readonly count: number; readonly kind: 'missing'; readonly series: Series }
  /** One series ends before another starts. */
  | {
      readonly earlier: Series & { readonly end: string };
      readonly kind: 'apart';
      readonly later: Series & { readonly start: string };
    }
  /** They cover the same years but have values in different ones. `other` never meets `series`. */
  | { readonly kind: 'interleaved'; readonly other?: Series; readonly series: Series };

/** The unit of a column's change, when it isn't the column's own. */
export function changeUnitOf(
  column: Pick<TableColumn, 'shortUnit' | 'unit' | 'valueType'>,
): 'percentage points' | undefined {
  return column.valueType === 'number' && isPercentage(column) ? 'percentage points' : undefined;
}

/**
 * The change between two values of one column. The percentage is left out where it would mislead: a
 * change in a percentage would read as percentage points, and one from zero or below has no meaning.
 */
export function measureChange(
  column: Pick<TableColumn, 'shortUnit' | 'unit'>,
  start: TimedValue,
  end: TimedValue,
): Change {
  if (typeof start.value === 'string' || typeof end.value === 'string') {
    return { percentChangeOmitted: 'not_numeric' };
  }
  if (start.time === end.time) return { percentChangeOmitted: 'single_time' };
  const change = subtract(end.value, start.value);
  if (isPercentage(column)) return { change, percentChangeOmitted: 'percentage_unit' };
  if (start.value === 0) return { change, percentChangeOmitted: 'zero_base' };
  if (start.value < 0) return { change, percentChangeOmitted: 'negative_base' };
  return { change, percentChange: withoutNoise((change / start.value) * 100) };
}

/**
 * Whether a column repeats a value from another time on rows it isn't from. Its first and last value
 * in a period are then one observation, and comparing them would say that nothing changed.
 *
 * @returns The column that says which time each value is really from, or `undefined` when every value
 *   belongs to its own row.
 */
export function originalTimeColumn(
  column: TableColumn,
  columns: readonly TableColumn[],
): TableColumn | undefined {
  const prefix = originalTimePrefix(column.name);
  return columns.find(({ name, role }) => role === 'label' && name.startsWith(prefix));
}

/** Each entity's first and last value in a period, and the change between them, column by column. */
export function measureChanges(
  table: DataTable,
  columns: readonly TableColumn[],
  entities: readonly number[],
  times: TimeRange,
): readonly ColumnChanges[] {
  return columns.map((column) => ({
    column,
    results: entities.flatMap((entity): EntityChange[] => {
      const rows = rowsInRange(table, entity, times);
      const first = firstRowWithValue([column], rows.start, rows.end);
      const last = lastRowWithValue([column], rows.start, rows.end);
      if (first === undefined || last === undefined) return [];
      const start = readTimedValue(table, column, first);
      const end = readTimedValue(table, column, last);
      return [
        {
          ...measureChange(column, start, end),
          end,
          entity,
          start,
          times: { end: table.rowTime[last] as number, start: table.rowTime[first] as number },
        },
      ];
    }),
  }));
}

/**
 * Compares the periods of some changes. An entity with no value in the whole period can't be compared
 * at all and doesn't stand in the way. Neither does a column that none of the entities has a value in.
 *
 * @param times - The range the changes were measured in.
 */
export function comparePeriods(
  table: DataTable,
  changes: readonly ColumnChanges[],
  times: TimeRange,
): PeriodComparison {
  const results = changes.flatMap(({ results }) => results);
  const [first] = results;
  const isSame = results.every(
    (result) => result.times.start === first?.times.start && result.times.end === first.times.end,
  );
  if (isSame) return { kind: 'same' };

  const compared = changes.filter((change) => change.results.length > 0);
  const columns = compared.map(({ column }) => column);
  const entities = [...new Set(results.map(({ entity }) => entity))];
  const entityCounts = new Uint32Array(times.end - times.start);
  let mostFilled = 0;
  for (const entity of entities) {
    const { end, start } = rowsInRange(table, entity, times);
    for (let row = start; row < end; row++) {
      const filled = columns.filter((column) => hasValue(column, row)).length;
      mostFilled = Math.max(mostFilled, filled);
      if (filled < columns.length) continue;
      const time = (table.rowTime[row] as number) - times.start;
      entityCounts[time] = (entityCounts[time] as number) + 1;
    }
  }
  const from = entityCounts.indexOf(entities.length);
  if (from < 0) {
    const reason: NoSharedTime =
      columns.length > 1 && mostFilled === 1
        ? { kind: 'separate_columns' }
        : explainNoSharedTime(table, compared, entities);
    return { kind: 'none', reason };
  }
  const to = entityCounts.lastIndexOf(entities.length);
  return {
    from: timeLabel(table, times.start + from),
    kind: 'shared',
    to: timeLabel(table, times.start + to),
  };
}

function explainNoSharedTime(
  table: DataTable,
  changes: readonly ColumnChanges[],
  entities: readonly number[],
): NoSharedTime {
  const seriesOf = (column: TableColumn, entity: number): Series => ({
    column: column.name,
    entity: (table.entities[entity] as DataTable['entities'][number]).name,
  });

  const missing = changes.flatMap(({ column, results }) => {
    const present = new Set(results.map(({ entity }) => entity));
    return entities.filter((entity) => !present.has(entity)).map((entity) => ({ column, entity }));
  });
  const [gap] = missing;
  if (gap) {
    return { count: missing.length, kind: 'missing', series: seriesOf(gap.column, gap.entity) };
  }

  const all = changes.flatMap(({ column, results }) =>
    results.map((result) => ({ column, result, series: seriesOf(column, result.entity) })),
  );
  const earliest = all.reduce((a, b) => (b.result.times.end < a.result.times.end ? b : a));
  const latest = all.reduce((a, b) => (b.result.times.start > a.result.times.start ? b : a));
  if (earliest.result.times.end < latest.result.times.start) {
    return {
      earlier: { ...earliest.series, end: earliest.result.end.time },
      kind: 'apart',
      later: { ...latest.series, start: latest.result.start.time },
    };
  }

  // Add one series at a time. The one that leaves no time in common is the one to name.
  const seen: { readonly series: Series; readonly times: ReadonlySet<number> }[] = [];
  let shared: ReadonlySet<number> | undefined;
  for (const { column, result, series } of all) {
    const times = valueTimesOf(table, column, result);
    const remaining: ReadonlySet<number> = shared ? shared.intersection(times) : times;
    if (remaining.size === 0) {
      const other = seen.find((earlier) => earlier.times.isDisjointFrom(times))?.series;
      return { kind: 'interleaved', series, ...(other && { other }) };
    }
    seen.push({ series, times });
    shared = remaining;
  }
  throw new Error('Every series shares a time, so there is nothing to explain.');
}

function valueTimesOf(
  table: DataTable,
  column: TableColumn,
  { entity, times }: EntityChange,
): ReadonlySet<number> {
  const { end, start } = rowsInRange(table, entity, { end: times.end + 1, start: times.start });
  const found = new Set<number>();
  for (let row = start; row < end; row++) {
    if (hasValue(column, row)) found.add(table.rowTime[row] as number);
  }
  return found;
}

function readTimedValue(table: DataTable, column: TableColumn, row: number): TimedValue {
  return {
    time: timeLabel(table, table.rowTime[row] as number),
    value: readCell(column, row) as number | string,
  };
}

/**
 * Some percentages leave `unit` blank, or describe themselves there, and mark only the short unit. A
 * rate such as "deaths per 100 live births" can have the same short unit and is no percentage.
 */
function isPercentage({ shortUnit, unit = '' }: Pick<TableColumn, 'shortUnit' | 'unit'>): boolean {
  if (/\bper 1[\d,]*0\b/i.test(unit)) return false;
  return shortUnit?.trim() === '%' || /^\s*(%|percent)/i.test(unit);
}

/**
 * `a - b` as decimal subtraction gives it. In binary, 72.3 - 71.1 comes to 1.2000000000000028, and
 * the extra digits would pass for precision the data doesn't have.
 */
function subtract(a: number, b: number): number {
  const places = Math.max(decimalPlaces(a), decimalPlaces(b));
  return Number(`${scaled(a, places) - scaled(b, places)}e-${places}`);
}

/** A number times `10 ** places`, exact as long as it has no more decimals than that. */
function scaled(value: number, places: number): bigint {
  const [digits = '', exponent = '0'] = String(value).split('e');
  const [whole = '', fraction = ''] = digits.split('.');
  return BigInt(whole + fraction) * 10n ** BigInt(places - fraction.length + Number(exponent));
}

function decimalPlaces(value: number): number {
  const [digits = '', exponent = '0'] = String(value).split('e');
  const fraction = digits.split('.')[1]?.length ?? 0;
  return Math.max(0, fraction - Number(exponent));
}

/** Drops the last few digits of a quotient, which are rounding error: 30.000000000000004 is 30. */
function withoutNoise(value: number): number {
  return Number(value.toPrecision(12));
}
