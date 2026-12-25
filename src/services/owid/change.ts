/**
 * @fileoverview Measures change between two times, and finds the period that several changes share.
 * @module services/owid/change
 */

import type { ColumnAnnotation } from './annotations.js';
import { originalTimePrefix } from './chart-columns.js';
import { type DataTable, type NumberColumn, readCell, type TableColumn } from './data-table.js';
import {
  firstRowWithValue,
  hasValue,
  hasValueInAny,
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

/** The value a change starts at. */
export interface StartValue extends TimedValue {
  /** Name of the observed column it is from. Absent when it is from the column measured. */
  readonly column?: string;
}

/** What change is measured in. */
export interface MeasuredColumn {
  readonly column: TableColumn;
  /**
   * The observed column that a projection continues. A change can start at a value of it, and always
   * ends at one of `column`.
   */
  readonly observed?: NumberColumn | undefined;
}

/** One entity's values of what change is measured in. */
export interface MeasuredSeries extends MeasuredColumn {
  /** Index into the table's entities. */
  readonly entity: number;
  readonly table: DataTable;
}

/** Why a change has no percentage. */
export type PercentChangeOmission =
  | 'crosses_zero'
  | 'negative_base'
  | 'no_true_zero'
  | 'not_numeric'
  | 'percentage_unit'
  | 'single_time'
  | 'zero_base';

/** What a column holds when no change in it has a percentage. */
export type PercentChangeBarrier = 'percentage' | 'score' | 'temperature';

const BARRIER_OMISSIONS = {
  percentage: 'percentage_unit',
  score: 'no_true_zero',
  temperature: 'no_true_zero',
} as const satisfies Record<PercentChangeBarrier, PercentChangeOmission>;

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
  readonly start: StartValue;
  /** The periods of `start` and `end`, as indexes into the table's periods. */
  readonly times: { readonly end: number; readonly start: number };
}

/** The changes in one column, for the entities that have a value in the period. */
export interface ColumnChanges extends MeasuredColumn {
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
  /** A change that starts at an observed value has no projection at a time when all could end. */
  | { readonly kind: 'no_shared_end' }
  /** One series ends before another starts. */
  | {
      readonly earlier: Series & { readonly end: string };
      readonly kind: 'apart';
      readonly later: Series & { readonly start: string };
    }
  /** They cover the same years but have values in different ones. `other` never meets `series`. */
  | { readonly kind: 'interleaved'; readonly other?: Series; readonly series: Series };

/**
 * Why no change in some columns has a percentage, whoever it is for. `undefined` when one can.
 *
 * @param columns - The column measured, then any other that its changes start in. They have one unit.
 */
export function percentChangeBarrier(
  columns: readonly [TableColumn, ...TableColumn[]],
): PercentChangeBarrier | undefined {
  const [column] = columns;
  if (isPercentage(column)) return 'percentage';
  if (isTemperature(column)) return 'temperature';
  return hasNoUnit(column) && columns.some(holdsNegative) ? 'score' : undefined;
}

/** The unit of a column's change, when it isn't the column's own. */
export function changeUnitOf(
  column: Pick<TableColumn, 'shortUnit' | 'unit' | 'valueType'>,
): 'percentage points' | undefined {
  return column.valueType === 'number' && isPercentage(column) ? 'percentage points' : undefined;
}

/** Whether two columns measure in the same unit, going by `shortUnit` when neither has a `unit`. */
export function sameUnit(
  a: Pick<TableColumn, 'shortUnit' | 'unit'>,
  b: Pick<TableColumn, 'shortUnit' | 'unit'>,
): boolean {
  return a.unit === b.unit && (a.unit !== undefined || a.shortUnit === b.shortUnit);
}

/**
 * The observed column that a projection continues, so that a change can run from one to the other: the
 * one numeric column of observations with its title and unit. Titles tell, and names don't, because
 * a pair can have names with nothing in common.
 *
 * @returns `undefined` when there is none, when several could be the one, and when either column
 *   repeats its values at times they aren't from.
 */
export function observedPartner(
  column: TableColumn,
  columns: readonly TableColumn[],
): NumberColumn | undefined {
  if (column.role !== 'projection' || column.valueType !== 'number') return;
  const candidates = columns.filter(
    (other): other is NumberColumn =>
      other.role === 'observation' &&
      other.valueType === 'number' &&
      other.title === column.title &&
      sameUnit(other, column),
  );
  const [partner] = candidates;
  if (!partner || candidates.length > 1) return;
  const isPinned = [column, partner].some((one) => originalTimeColumn(one, columns));
  return isPinned ? undefined : partner;
}

/** The columns that a change can start in. It ends in the first of them. */
export function startColumns<C extends TableColumn>({
  column,
  observed,
}: MeasuredColumn & { readonly column: C }): readonly (C | NumberColumn)[] {
  return observed ? [column, observed] : [column];
}

/** The value that a change starts at in a row, which is an observed one only where it has no other. */
export function readStart(
  table: DataTable,
  { column, observed }: MeasuredColumn,
  row: number,
): StartValue {
  if (!observed || hasValue(column, row)) return readTimedValue(table, column, row);
  return { column: observed.name, ...readTimedValue(table, observed, row) };
}

/**
 * The columns a change is read from: the one measured, and the observed one when it starts there.
 * Everything said about a change, such as its notes and its credit, is about all of them.
 */
export function columnsRead(
  { column, observed }: MeasuredColumn,
  start: StartValue,
): readonly [TableColumn, ...TableColumn[]] {
  return observed && start.column !== undefined ? [column, observed] : [column];
}

/** The notes on every column that a change is read from. */
export function annotationsOn(
  measured: MeasuredColumn,
  start: StartValue,
): readonly ColumnAnnotation[] {
  return columnsRead(measured, start).flatMap(({ annotations }) => annotations);
}

/**
 * The change between two values of one series. The percentage is left out where it would mislead: a
 * change in a percentage would read as percentage points, and one from zero or below has no meaning.
 * Neither has one on a scale whose zero is a convention: from 1 °C to 2 °C is not twice as warm.
 *
 * A start just above zero in a series that also runs below it is close to the same: net migration
 * that goes from 0.3 to 4.5 didn't grow fifteenfold. How far the entity's values ever go below zero
 * is what tells such a start from a real base. A single negative value doesn't, since many countries'
 * emissions have one where forests took up more than was emitted.
 */
export function measureChange(series: MeasuredSeries, start: StartValue, end: TimedValue): Change {
  if (typeof start.value === 'string' || typeof end.value === 'string') {
    return { percentChangeOmitted: 'not_numeric' };
  }
  if (start.time === end.time) return { percentChangeOmitted: 'single_time' };
  const change = subtract(end.value, start.value);
  const columns = columnsRead(series, start);
  const barrier = percentChangeBarrier(columns);
  if (barrier) return { change, percentChangeOmitted: BARRIER_OMISSIONS[barrier] };
  if (start.value === 0) return { change, percentChangeOmitted: 'zero_base' };
  if (start.value < 0) return { change, percentChangeOmitted: 'negative_base' };
  if (lowestValue(series, columns) <= -start.value) {
    return { change, percentChangeOmitted: 'crosses_zero' };
  }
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

/**
 * Each entity's first and last value in a period, and the change between them, column by column.
 *
 * @param options.startsInObserved - Whether a projection's change starts at the first value in the
 *   period of the observed column it continues, when that is earlier. It ends at a projection either
 *   way, so an entity with none in the period has no result.
 */
export function measureChanges(
  table: DataTable,
  columns: readonly TableColumn[],
  entities: readonly number[],
  times: TimeRange,
  { startsInObserved = false }: { readonly startsInObserved?: boolean } = {},
): readonly ColumnChanges[] {
  return columns.map((column) => {
    const observed = startsInObserved ? observedPartner(column, table.columns) : undefined;
    const measured: MeasuredColumn = { column, observed };
    const results = entities.flatMap((entity): EntityChange[] => {
      const rows = rowsInRange(table, entity, times);
      const last = lastRowWithValue([column], rows.start, rows.end);
      const first = firstRowWithValue(startColumns(measured), rows.start, rows.end);
      if (first === undefined || last === undefined) return [];
      const start = readStart(table, measured, first);
      const end = readTimedValue(table, column, last);
      return [
        {
          ...measureChange({ ...measured, entity, table }, start, end),
          end,
          entity,
          start,
          times: { end: table.rowTime[last] as number, start: table.rowTime[first] as number },
        },
      ];
    });
    return { ...measured, results };
  });
}

/** The observed columns, by name, that some changes in projections start in. */
export function columnsStartedIn(
  changes: readonly {
    readonly results: readonly { readonly start: { readonly column?: string | undefined } }[];
  }[],
): ReadonlySet<string> {
  return new Set(
    changes.flatMap(({ results }) => results.flatMap(({ start }) => start.column ?? [])),
  );
}

/**
 * The changes whose periods are worth comparing. An observed column that a projection's change starts
 * in is a part of that change. Compared with it, the two would always differ, and the period they
 * share would end before the projections begin.
 */
export function changesToCompare(changes: readonly ColumnChanges[]): readonly ColumnChanges[] {
  const started = columnsStartedIn(changes);
  return changes.filter(({ column }) => !started.has(column.name));
}

/**
 * Compares the periods of some changes. An entity with no value in the whole period can't be compared
 * at all and doesn't stand in the way. Neither does a column that none of the entities has a value in.
 *
 * @param changes - As {@link changesToCompare} gives them.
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
  const entities = [...new Set(results.map(({ entity }) => entity))];
  // How many entities have, at each time, a value that every change could start at or end at.
  const startCounts = new Uint32Array(times.end - times.start);
  const endCounts = new Uint32Array(times.end - times.start);
  const sources = compared.map((change) => startColumns(change));
  let mostFilled = 0;
  for (const entity of entities) {
    const { end, start } = rowsInRange(table, entity, times);
    for (let row = start; row < end; row++) {
      const time = (table.rowTime[row] as number) - times.start;
      if (sources.every((columns) => hasValueInAny(columns, row))) {
        startCounts[time] = (startCounts[time] as number) + 1;
      }
      const filled = compared.filter(({ column }) => hasValue(column, row)).length;
      mostFilled = Math.max(mostFilled, filled);
      if (filled === compared.length) endCounts[time] = (endCounts[time] as number) + 1;
    }
  }
  const to = endCounts.lastIndexOf(entities.length);
  if (to < 0) {
    const isSeparate = compared.length > 1 && mostFilled === 1 && !startsElsewhere(compared);
    const reason: NoSharedTime = isSeparate
      ? { kind: 'separate_columns' }
      : explainNoSharedTime(table, compared, entities);
    return { kind: 'none', reason };
  }
  // Where every change can end, every one can start too, so this is never later than `to`.
  const from = startCounts.indexOf(entities.length);
  return {
    from: timeLabel(table, times.start + from),
    kind: 'shared',
    to: timeLabel(table, times.start + to),
  };
}

function startsElsewhere(changes: readonly ColumnChanges[]): boolean {
  return columnsStartedIn(changes).size > 0;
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
  // The reasons below are about when values begin and end, and a change that starts in the observed
  // column can share those times with every other and still have no projection to end at.
  if (startsElsewhere(changes)) return { kind: 'no_shared_end' };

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
 * In °C or °F. Kelvins count from absolute zero. A "change in temperature caused by emissions" is an
 * amount of warming, and 0 is none of it.
 */
function isTemperature({
  shortUnit,
  title,
  unit,
}: Pick<TableColumn, 'shortUnit' | 'title' | 'unit'>): boolean {
  if (/\bcaused by\b/i.test(title)) return false;
  return /^\s*(°\s*[cf]|degrees? (celsius|fahrenheit))\s*$/i.test(unit ?? shortUnit ?? '');
}

function hasNoUnit({ shortUnit, unit }: Pick<TableColumn, 'shortUnit' | 'unit'>): boolean {
  return !unit?.trim() && !shortUnit?.trim();
}

/**
 * Whether each column has a value below zero. A loaded column never changes, so it is read through
 * once and not again for every entity.
 */
const negativeByColumn = new WeakMap<TableColumn, boolean>();

function holdsNegative(column: TableColumn): boolean {
  let isNegative = negativeByColumn.get(column);
  if (isNegative === undefined) {
    isNegative = column.valueType === 'number' && column.values.some((value) => value < 0);
    negativeByColumn.set(column, isNegative);
  }
  return isNegative;
}

/** The lowest value an entity has in some columns at any time, inside the period or not. */
function lowestValue({ entity, table }: MeasuredSeries, columns: readonly TableColumn[]): number {
  const start = table.entityRows[entity] as number;
  const end = table.entityRows[entity + 1] as number;
  let lowest = Number.POSITIVE_INFINITY;
  for (const column of columns) {
    if (column.valueType === 'text') continue;
    for (let row = start; row < end; row++) {
      // A missing value is NaN, which is not less than anything.
      const value = column.values[row] as number;
      if (value < lowest) lowest = value;
    }
  }
  return lowest;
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
