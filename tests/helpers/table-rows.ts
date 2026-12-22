/**
 * @fileoverview Reads a loaded table back as plain rows, for comparing with the file it came from.
 * @module tests/helpers/table-rows
 */

import { type DataTable, readCell } from '@/services/owid/data-table.js';

/** One array for each row: entity name, time label, then every column's value. */
export function tableRows(table: DataTable): (number | string | undefined)[][] {
  return Array.from({ length: table.rowCount }, (_, row) => [
    table.entities[table.rowEntity[row] ?? -1]?.name,
    table.timeAxis.periods[table.rowTime[row] ?? -1]?.label,
    ...table.columns.map((column) => readCell(column, row)),
  ]);
}
