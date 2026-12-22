/**
 * @fileoverview Builds a small table from literal rows, for tests of what reads one.
 * @module tests/helpers/build-table
 */

import {
  type ColumnDetails,
  type ColumnSpec,
  type DataTable,
  type NumberColumnSpec,
  TableBuilder,
  type TextColumnSpec,
} from '@/services/owid/data-table.js';
import type { TimeKind } from '@/services/owid/periods.js';

/** An entity, a time, and one cell for each column. `null` is a missing value. */
export type LiteralRow = readonly [
  entity: string,
  time: string,
  ...cells: (number | string | null)[],
];

export const numberColumn = (
  name: string,
  {
    role = 'observation',
    ...details
  }: Partial<ColumnDetails & Pick<NumberColumnSpec, 'role'>> = {},
): ColumnSpec => ({ annotations: [], title: name, ...details, name, role, valueType: 'number' });

export const textColumn = (
  name: string,
  { role = 'observation', ...details }: Partial<ColumnDetails & Pick<TextColumnSpec, 'role'>> = {},
): ColumnSpec => ({ annotations: [], title: name, ...details, name, role, valueType: 'text' });

/** A table with the given rows, which may come in any order. */
export function buildTable(
  columns: readonly ColumnSpec[],
  rows: readonly LiteralRow[],
  kind: TimeKind = 'year',
): DataTable {
  const builder = new TableBuilder(kind, columns);
  for (const [entity, time, ...cells] of rows) {
    const timeIndex = builder.timeIndex(time);
    if (timeIndex === undefined) throw new Error(`"${time}" is not a ${kind}`);
    builder.startRow(builder.entityIndex(entity), timeIndex);
    for (const [index, cell] of cells.entries()) {
      if (typeof cell === 'number') builder.setNumber(index, cell);
      else if (cell !== null) builder.setText(index, cell);
    }
  }
  const result = builder.finish();
  if (!result.ok) throw new Error(result.problem.kind);
  return result.table;
}
