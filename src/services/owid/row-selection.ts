/**
 * @fileoverview Picks a table's rows by entity, period and column, as row numbers.
 * @module services/owid/row-selection
 *
 * Tables reach hundreds of thousands of rows, so nothing here builds an object for a row. An
 * entity's rows are found by binary search, so one entity costs the same in any table.
 */

import { type DataTable, NO_LABEL, type TableColumn } from './data-table.js';
import type { Period } from './periods.js';

/** A half-open range of indexes into a table's periods, as `indexesInWindow` gives it. */
export interface TimeRange {
  readonly end: number;
  readonly start: number;
}

/** Which rows of a table a result is about. */
export interface RowSelection {
  /**
   * A row is selected only when one of these has a value in it. Leave labels out: they have one in
   * rows where nothing was observed.
   */
  readonly columns: readonly TableColumn[];
  /** Indexes into the table's entities, ascending. Every entity when absent. */
  readonly entities?: readonly number[] | undefined;
  /**
   * Keep only each entity's last selected row that has an observation, or its last projection when
   * the period holds nothing else.
   */
  readonly latestOnly: boolean;
  readonly times: TimeRange;
}

/** One page of a selection, as row numbers in table order. */
export interface RowPage {
  readonly rows: readonly number[];
  /** Rows in the whole selection. */
  readonly total: number;
}

/** When something has values, as the dataset writes its times. */
export interface ValueTimes {
  readonly first: string;
  readonly last: string;
  /** The first time with a value after the period asked about. */
  readonly nearestAfter?: string;
  /** The last time with a value before the period asked about. */
  readonly nearestBefore?: string;
}

/** A column whose latest values some rows leave out, being from other times than the rows. */
export interface LeftOutColumn {
  /** The last time a value left out is from. */
  readonly last: string;
  readonly name: string;
  /** How many of the rows leave one out. */
  readonly rowCount: number;
}

/** How the dataset writes a time, from its index in the table's periods. */
export function timeLabel({ timeAxis }: DataTable, time: number): string {
  return (timeAxis.periods[time] as Period).label;
}

/** Whether a column has a value in a row. */
export function hasValue(column: TableColumn, row: number): boolean {
  return column.valueType === 'number'
    ? !Number.isNaN(column.values[row])
    : column.codes[row] !== NO_LABEL;
}

/** Whether one of several columns has a value in a row. */
export function hasValueInAny(columns: readonly TableColumn[], row: number): boolean {
  for (const column of columns) if (hasValue(column, row)) return true;
  return false;
}

/** Calls `visit` with each selected row, in table order: by entity name, then time. */
export function visitRows(
  table: DataTable,
  selection: RowSelection,
  visit: (row: number) => void,
): void {
  const { columns, latestOnly, times } = selection;
  const observed = columns.filter(({ role }) => role === 'observation');
  for (const entity of selectedEntities(table, selection)) {
    const { end, start } = rowsInRange(table, entity, times);
    if (latestOnly) {
      const row = lastRowWithValue(observed, start, end) ?? lastRowWithValue(columns, start, end);
      if (row !== undefined) visit(row);
      continue;
    }
    for (let row = start; row < end; row++) if (hasValueInAny(columns, row)) visit(row);
  }
}

/** Counts a selection and gives the rows of one page of it. */
export function pageRows(
  table: DataTable,
  selection: RowSelection,
  { limit, offset }: { readonly limit: number; readonly offset: number },
): RowPage {
  const rows: number[] = [];
  let total = 0;
  visitRows(table, selection, (row) => {
    if (total >= offset && rows.length < limit) rows.push(row);
    total++;
  });
  return { rows, total };
}

/**
 * The observed columns that have no value in some of the latest rows, and one for the same entity
 * earlier in the period: a column that ends sooner than another. The one that is missing from the most
 * rows comes first.
 *
 * @param rows - Rows of a selection with `latestOnly`.
 */
export function valuesLeftOut(
  table: DataTable,
  { columns, times }: Pick<RowSelection, 'columns' | 'times'>,
  rows: readonly number[],
): readonly LeftOutColumn[] {
  return columns
    .filter(({ role }) => role === 'observation')
    .flatMap((column): LeftOutColumn[] => {
      const earlier = rows.flatMap((row) => {
        if (hasValue(column, row)) return [];
        const { start } = rowsInRange(table, table.rowEntity[row] as number, times);
        const last = lastRowWithValue([column], start, row);
        return last === undefined ? [] : [table.rowTime[last] as number];
      });
      if (earlier.length === 0) return [];
      const last = timeLabel(
        table,
        earlier.reduce((a, b) => Math.max(a, b)),
      );
      return [{ last, name: column.name, rowCount: earlier.length }];
    })
    .toSorted((a, b) => b.rowCount - a.rowCount);
}

/** An entity's rows in a range of periods, as a half-open range of row numbers. */
export function rowsInRange(table: DataTable, entity: number, times: TimeRange): TimeRange {
  const from = table.entityRows[entity] as number;
  const to = table.entityRows[entity + 1] as number;
  const start = firstRowAt(table, times.start, from, to);
  return { end: firstRowAt(table, times.end, start, to), start };
}

/** The first row of a half-open range in which one of the columns has a value. */
export function firstRowWithValue(
  columns: readonly TableColumn[],
  start: number,
  end: number,
): number | undefined {
  for (let row = start; row < end; row++) if (hasValueInAny(columns, row)) return row;
  return;
}

/** The last row of a half-open range in which one of the columns has a value. */
export function lastRowWithValue(
  columns: readonly TableColumn[],
  start: number,
  end: number,
): number | undefined {
  for (let row = end - 1; row >= start; row--) if (hasValueInAny(columns, row)) return row;
  return;
}

/**
 * When the selection's entities have values in its columns, inside its period or not, taken
 * together. `undefined` when they never do.
 */
export function valueTimes(
  table: DataTable,
  selection: Omit<RowSelection, 'latestOnly'>,
): ValueTimes | undefined {
  const { columns, times } = selection;
  const [first, last, before, after]: [number[], number[], number[], number[]] = [[], [], [], []];
  const add = (periods: number[], row: number | undefined): void => {
    if (row !== undefined) periods.push(table.rowTime[row] as number);
  };
  for (const entity of selectedEntities(table, selection)) {
    const from = table.entityRows[entity] as number;
    const to = table.entityRows[entity + 1] as number;
    const inside = rowsInRange(table, entity, times);
    add(first, firstRowWithValue(columns, from, to));
    add(last, lastRowWithValue(columns, from, to));
    add(before, lastRowWithValue(columns, from, inside.start));
    add(after, firstRowWithValue(columns, inside.end, to));
  }
  if (first.length === 0) return;
  return {
    first: timeLabel(table, Math.min(...first)),
    last: timeLabel(table, Math.max(...last)),
    ...(before.length > 0 && { nearestBefore: timeLabel(table, Math.max(...before)) }),
    ...(after.length > 0 && { nearestAfter: timeLabel(table, Math.min(...after)) }),
  };
}

function selectedEntities(
  table: DataTable,
  { entities }: Pick<RowSelection, 'entities'>,
): Iterable<number> {
  return entities ?? table.entities.keys();
}

/** The first row in `from`–`to`, all of one entity, whose period is at `time` or later. */
function firstRowAt(table: DataTable, time: number, from: number, to: number): number {
  let low = from;
  let high = to;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((table.rowTime[middle] as number) < time) low = middle + 1;
    else high = middle;
  }
  return low;
}
