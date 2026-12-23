/**
 * @fileoverview The shape of a staged table, and its rows as the canvas takes them.
 * @module services/canvas/staged-rows
 */

import { setImmediate as nextTurn } from 'node:timers/promises';
import type { ColumnSchema } from '@cyanheads/mcp-ts-core/canvas';
import type { EntitySpan } from '../owid/annotations.js';
import {
  type DataTable,
  readCell,
  type TableColumn,
  type TableEntity,
} from '../owid/data-table.js';
import { isYearly, MS_PER_DAY, type Period } from '../owid/periods.js';
import { type RowSelection, visitRows } from '../owid/row-selection.js';
import { sqlNamesFor } from './column-names.js';

/** Rows loaded before other work gets a turn. A load can only be cancelled between turns. */
const ROWS_PER_TURN = 10_000;

/** What a cell of a staged table is loaded from. `undefined` becomes `NULL`. */
type StagedCell = boolean | number | string | undefined;

/** A column of a staged table. */
export interface StagedColumn {
  /** Its name in SQL. */
  readonly column: string;
  /** The value in a row of the source table. */
  readonly read: (row: number) => StagedCell;
  /** The dataset column it holds. Absent on the columns every table has. */
  readonly source?: TableColumn;
  readonly type: ColumnSchema['type'];
}

/** The columns every table starts with, then one for each of the given dataset columns. */
export function layOutColumns(
  table: DataTable,
  columns: readonly TableColumn[],
): readonly StagedColumn[] {
  const { kind, periods } = table.timeAxis;
  // Every spelling of a time starts with its year. A week's is its ISO year.
  const years = periods.map(({ label }) => Number.parseInt(label, 10));
  const entityOf = (row: number) => table.entities[table.rowEntity[row] as number] as TableEntity;
  const periodOf = (row: number) => periods[table.rowTime[row] as number] as Period;
  const fixed: StagedColumn[] = [
    { column: 'entity', read: (row) => entityOf(row).name, type: 'VARCHAR' },
    { column: 'code', read: (row) => entityOf(row).code, type: 'VARCHAR' },
    { column: 'kind', read: (row) => entityOf(row).kind, type: 'VARCHAR' },
    // Never NULL, which would make `NOT is_former` drop the row.
    { column: 'is_former', read: (row) => entityOf(row).isFormer ?? false, type: 'BOOLEAN' },
    { column: 'time', read: (row) => periodOf(row).label, type: 'VARCHAR' },
    { column: 'year', read: (row) => years[table.rowTime[row] as number], type: 'INTEGER' },
  ];
  if (!isYearly(kind)) {
    // The canvas takes a date as milliseconds.
    const read = (row: number) => periodOf(row).startDay * MS_PER_DAY;
    fixed.push({ column: 'period_start', read, type: 'DATE' });
  }
  const names = sqlNamesFor(
    columns.map(({ name }) => name),
    fixed.map(({ column }) => column),
  );
  return [
    ...fixed,
    ...columns.map(
      (source, index): StagedColumn => ({
        column: names[index] as string,
        read: (row) => readCell(source, row),
        source,
        type: source.valueType === 'number' ? 'DOUBLE' : 'VARCHAR',
      }),
    ),
  ];
}

/** The row numbers a selection covers, in table order. */
export function selectRows(table: DataTable, selection: RowSelection): Uint32Array {
  let count = 0;
  visitRows(table, selection, () => count++);
  const rows = new Uint32Array(count);
  let position = 0;
  visitRows(table, selection, (row) => {
    rows[position++] = row;
  });
  return rows;
}

/** Each entity's first and last time in the given rows, which must be in table order. */
export function spansOfRows(table: DataTable, rows: Uint32Array): readonly EntitySpan[] {
  const spans: { entity: string; first: Period; isChange: false; last: Period }[] = [];
  let lastEntity = -1;
  for (const row of rows) {
    const entity = table.rowEntity[row] as number;
    const period = table.timeAxis.periods[table.rowTime[row] as number] as Period;
    if (entity !== lastEntity) {
      spans.push({
        entity: (table.entities[entity] as TableEntity).name,
        first: period,
        isChange: false,
        last: period,
      });
      lastEntity = entity;
    } else {
      (spans.at(-1) as { last: Period }).last = period;
    }
  }
  return spans;
}

/**
 * The given rows for `registerTable`, which reads each one before it asks for the next. They are
 * all one object, filled again for each row: a large dataset would otherwise need hundreds of
 * thousands.
 */
export async function* readRows(
  columns: readonly StagedColumn[],
  rows: Uint32Array,
): AsyncGenerator<Record<string, StagedCell>, void> {
  const record: Record<string, StagedCell> = {};
  for (const [position, row] of rows.entries()) {
    if (position % ROWS_PER_TURN === 0) await nextTurn();
    for (const { column, read } of columns) record[column] = read(row);
    yield record;
  }
}
