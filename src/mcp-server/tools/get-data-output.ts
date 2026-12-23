/**
 * @fileoverview The output of globalstats_get_data: its schema, how rows and changes fill it, and
 * how it reads in `content[]`.
 * @module mcp-server/tools/get-data-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type MarkdownBuilder, markdown } from '@cyanheads/mcp-ts-core/utils';
import { toolSwitches } from '@/config/server-config.js';
import { type ColumnChanges, changeUnitOf, columnsStartedIn } from '@/services/owid/change.js';
import {
  type DataTable,
  readCell,
  type TableColumn,
  type TableEntity,
} from '@/services/owid/data-table.js';
import { timeLabel } from '@/services/owid/row-selection.js';
import {
  CHANGE_HEADINGS,
  cellValueField,
  changeCells,
  changeFields,
  changeUnitField,
  startColumnField,
  startParts,
  timedValueField,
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
import { code, codeCell, labeled } from './markdown-fields.js';

/** Absent from the schema where SQL is off, so that no client is told of tables it can't have. */
const tableField = {
  table: z
    .object({
      name: z.string().describe('Name of the table, for the FROM clause.'),
      rowCount: z.number().describe('Rows in the table: all that match, not just this page.'),
      expiresAt: z
        .string()
        .describe(
          'When the table is dropped. Each query that reads it moves this to an hour later. A table unread for 10 minutes can be dropped sooner, to make room for another.',
        ),
      columns: z
        .array(
          z
            .object({
              column: z.string().describe('Name to use in SQL.'),
              name: z.string().describe('The dataset column it holds.'),
            })
            .describe('A column of values.'),
        )
        .describe(
          'Which SQL column holds which dataset column. Every table also has entity, code, kind, is_former, time and year.',
        ),
    })
    .optional()
    .describe('The table the rows were staged in. Given when stage is true and a row matches.'),
};

/** What globalstats_get_data returns, notices and totals aside. */
export const getDataOutput = z.object({
  ...dataFields,
  rows: z
    .array(
      z
        .object({
          ...entityFields,
          time: z.string().describe('Time of the values, as the dataset writes it.'),
          values: z
            .object({})
            // Keyed by the dataset's own column names, so no field can be declared here.
            .catchall(cellValueField)
            .describe(
              'Values by column name, of the columns that were asked for. One missing here has no value in this row, unless columns lists it only because a change starts in it.',
            ),
        })
        .describe('One entity at one time.'),
    )
    .describe(
      'This page of rows, by entity name and then time. A row with no value in any column asked for is left out.',
    ),
  withoutRows: z
    .array(
      z
        .object({
          entity: entityFields.entity,
          first: z
            .string()
            .optional()
            .describe(
              'First time it has a value in these columns. Absent when it has none at any time.',
            ),
          last: z.string().optional().describe('Last time it has a value.'),
          nearestBefore: z
            .string()
            .optional()
            .describe('Last time with a value before the period asked for.'),
          nearestAfter: z
            .string()
            .optional()
            .describe('First time with a value after the period asked for.'),
        })
        .describe('A named entity that has no row.'),
    )
    .describe('Named entities the dataset has, but with no value in the period asked for.'),
  changes: z
    .array(
      z
        .object({
          column: z.string().describe('Name of the column.'),
          changeUnit: changeUnitField,
          results: z
            .array(
              z
                .object({
                  ...entityFields,
                  start: timedValueField
                    .extend({ column: startColumnField })
                    .describe(
                      "The entity's first value in the period. With from set, a projection's change starts at the first one of the observed column with its title and unit, when that is earlier.",
                    ),
                  end: timedValueField.describe("The entity's last value in the period."),
                  ...changeFields,
                })
                .describe('Change in one entity.'),
            )
            .describe('One result for each named entity with a value in the period.'),
        })
        .describe('Changes in one column.'),
    )
    .optional()
    .describe(
      'Change in each named entity over the whole period, not just this page. Given with offset 0, when entities are named and latest_only is off.',
    ),
  sharedPeriod: z
    .object({
      from: z.string().describe('Value of from that starts every change at one time.'),
      to: z.string().describe('Value of to that ends every change at one time.'),
    })
    .optional()
    .describe(
      'The first and last time at which every change has a value. Given when the changes run over different periods and such a time exists. When from equals to, that is the only such time, and no change can be measured over it. The change in an observed column that the change in its projection starts in is not compared.',
    ),
  ...((toolSwitches().canvas ? tableField : {}) as typeof tableField),
});

type Output = z.infer<typeof getDataOutput>;

/** One item of `rows`. */
export function describeRow(
  table: DataTable,
  columns: readonly TableColumn[],
  row: number,
): Output['rows'][number] {
  const values = columns.flatMap((column) => {
    const value = readCell(column, row);
    return value === undefined ? [] : [[column.name, value] as const];
  });
  return {
    ...describeEntity(table.entities[table.rowEntity[row] as number] as TableEntity),
    time: timeLabel(table, table.rowTime[row] as number),
    values: Object.fromEntries(values),
  };
}

/** One item of `changes`. */
export function describeChanges(
  table: DataTable,
  { column, results }: ColumnChanges,
): NonNullable<Output['changes']>[number] {
  const changeUnit = changeUnitOf(column);
  return {
    column: column.name,
    ...(changeUnit && { changeUnit }),
    results: results.map(({ entity, times: _, ...change }) => ({
      ...describeEntity(table.entities[entity] as TableEntity),
      ...change,
    })),
  };
}

/** The whole output as Markdown. What explains the rows comes first, since there can be thousands. */
export function renderGetData(result: Output): string {
  const text = markdown();
  renderDataContext(text, result);
  renderWithoutRows(text, result.withoutRows);
  renderChanges(text, result);
  renderStagedTable(text, result.table);
  renderRows(text, result);
  renderCredit(text, result.credit);
  return text.build();
}

function renderWithoutRows(text: MarkdownBuilder, withoutRows: Output['withoutRows']): void {
  if (withoutRows.length === 0) return;
  text.h3('Named entities with no value in the period').table(
    ['Entity', 'First', 'Last', 'Nearest before', 'Nearest after'],
    withoutRows.map(({ entity, first, last, nearestAfter, nearestBefore }) =>
      [entity, first, last, nearestBefore, nearestAfter].map(valueCell),
    ),
  );
}

function renderStagedTable(text: MarkdownBuilder, table: Output['table']): void {
  if (!table) return;
  text
    .h3(`Table ${code(table.name)}`)
    .list([...labeled('Rows', table.rowCount), ...labeled('Expires at', table.expiresAt)])
    .table(
      ['SQL column', 'Dataset column'],
      table.columns.map(({ column, name }) => [codeCell(column), codeCell(name)]),
    );
}

function renderChanges(text: MarkdownBuilder, { changes, sharedPeriod }: Output): void {
  if (!changes) return;
  text
    .h3('Change over the period')
    .list(labeled('Shared period', sharedPeriod, ({ from, to }) => `from ${from} to ${to}`));
  if (changes.length === 0) text.paragraph('No column to measure.');
  for (const { changeUnit, column, results } of changes) {
    text.h4(code(column)).list(labeled('Change unit', changeUnit));
    if (results.length === 0) text.paragraph('No named entity has a value in the period.');
    const starts = startParts(results, 'Start');
    text.table(
      [...ENTITY_HEADINGS, ...starts.headings, 'End', 'End value', ...CHANGE_HEADINGS],
      results.map((result) => [
        ...entityCells(result),
        ...starts.cells(result.start),
        ...[result.end.time, result.end.value].map(valueCell),
        ...changeCells(result),
      ]),
    );
  }
}

/**
 * The columns that rows can have a value in, which are the ones asked for. `columns` also lists an
 * observed column that a change starts in. Asked for, it has an item of its own in `changes`.
 */
function rowColumns({ changes = [], columns }: Output): Output['columns'] {
  const measured = new Set(changes.map(({ column }) => column));
  const started = columnsStartedIn(changes);
  return columns.filter(({ name }) => measured.has(name) || !started.has(name));
}

function renderRows(text: MarkdownBuilder, result: Output): void {
  const { rows } = result;
  const columns = rowColumns(result);
  text.h3('Rows');
  if (rows.length === 0) {
    text.paragraph('No rows on this page.');
    return;
  }
  text.paragraph('A blank cell is a missing value, not 0.').table(
    [...ENTITY_HEADINGS, 'Time', ...columns.map(({ name }) => codeCell(name))],
    rows.map((row) => [
      ...entityCells(row),
      valueCell(row.time),
      ...columns.map(({ name }) => valueCell(row.values[name])),
    ]),
  );
}
