/**
 * @fileoverview Describes staged tables: their SQL columns, source, credit and expiry.
 * @module mcp-server/tools/definitions/dataframe-describe.tool
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { type MarkdownBuilder, markdown, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { SQL_OFF, toolSwitches } from '@/config/server-config.js';
import { getCanvasBridge, type TableDescription } from '@/services/canvas/canvas-bridge.js';
import { CANVAS_RECOVERY } from '@/services/canvas/canvas-errors.js';
import { blankAsUnset } from '../blank-as-unset.js';
import { valueCell } from '../change-fields.js';
import {
  annotationsField,
  creditField,
  describeAnnotations,
  describeCredit,
  renderAnnotations,
  renderCredit,
} from '../dataset-fields.js';
import { code, codeCell, codeList, labeled } from '../markdown-fields.js';
import { noticeTrailer, setNotice } from '../notice.js';

const tableSchema = z.object({
  name: z.string().describe('Name of the table, for the FROM clause.'),
  dataset: z
    .string()
    .describe('The dataset its rows are from. Pass it to the other globalstats tools.'),
  title: z.string().describe('Title of the dataset.'),
  note: z
    .string()
    .optional()
    .describe('A caution about the whole dataset, such as where the method changed.'),
  url: z.string().describe('Public address of the dataset.'),
  filters: z
    .object({
      entities: z
        .array(z.string().describe('An entity, as it was given.'))
        .optional()
        .describe('The entities asked for. Absent when the table has all of them.'),
      from: z.string().optional().describe('Start of the period asked for.'),
      to: z.string().optional().describe('End of the period asked for.'),
      latest_only: z
        .boolean()
        .optional()
        .describe('True when the table has only the last row of each entity.'),
      columns: z
        .array(z.string().describe('A dataset column.'))
        .optional()
        .describe('The dataset columns asked for. Absent when none was named.'),
    })
    .describe('The globalstats_get_data arguments that chose its rows.'),
  rowCount: z.number().describe('Rows in the table.'),
  createdAt: z.string().describe('When the table was staged.'),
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
          type: z.string().describe('SQL type.'),
          name: z
            .string()
            .optional()
            .describe('The dataset column it holds. Absent on the columns every table has.'),
          title: z.string().optional().describe('What the dataset column is called.'),
          unit: z.string().optional().describe('Unit of the values. Absent when none is given.'),
          isProjection: z
            .boolean()
            .optional()
            .describe('True when the values are projections and not observations.'),
        })
        .describe('A column of the table.'),
    )
    .describe(
      'Columns of the table. is_former is true for a country that no longer exists, such as the USSR, and false in every other row. year is a number, time is the text the dataset writes, and period_start, on data finer than a year, is a date.',
    ),
  annotations: annotationsField,
  credit: creditField,
});

const describeTool = tool('globalstats_dataframe_describe', {
  title: 'Describe tables',
  description:
    'List the SQL columns, source dataset, credit and expiry of a table staged with globalstats_get_data. For what an Our World in Data dataset measures, use globalstats_describe_dataset.',
  annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  input: z.object({
    table: blankAsUnset(z.string().max(200).optional()).describe(
      'Name of the table, as globalstats_get_data returned it. Omit it for every table you have staged, which works only where callers do not share one space.',
    ),
  }),
  output: z.object({
    tables: z
      .array(tableSchema.describe('A staged table.'))
      .describe('The table asked for, or all of them, newest first.'),
  }),
  enrichment: {
    notice: z.string().optional().describe('What to do when there is no table.'),
  },
  enrichmentTrailer: { notice: noticeTrailer },
  errors: [
    {
      reason: 'missing_table',
      code: JsonRpcErrorCode.NotFound,
      when: 'The table was never staged or has expired.',
      recovery: CANVAS_RECOVERY.missing_table,
      thrownBy: 'service',
    },
    {
      reason: 'table_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No table is named where every caller shares one space for tables.',
      recovery: CANVAS_RECOVERY.table_required,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const tables = await getCanvasBridge().describe(input.table, ctx);
    setNotice(ctx, [
      tables.length === 0
        ? 'No table is staged. Call globalstats_get_data with stage set to true to make one.'
        : undefined,
    ]);
    return { tables: tables.map(describeTable) };
  },

  format: ({ tables }) => {
    const text = markdown();
    if (tables.length === 0) text.paragraph('No tables.');
    for (const table of tables) renderTable(text, table);
    return [{ type: 'text', text: text.build() }];
  },
});

/** This tool, or a disabled one where the operator turned SQL off. */
export const dataframeDescribeTool = toolSwitches().canvas
  ? describeTool
  : disabledTool(describeTool, SQL_OFF);

type Table = z.infer<typeof tableSchema>;

function describeTable({
  annotations,
  columns,
  credit,
  filters: { columns: chosen, entities, from, latest_only, to },
  table,
  ...rest
}: TableDescription): Table {
  return {
    ...rest,
    name: table,
    filters: {
      ...(entities && { entities: [...entities] }),
      ...(from !== undefined && { from }),
      ...(to !== undefined && { to }),
      ...(latest_only !== undefined && { latest_only }),
      ...(chosen && { columns: [...chosen] }),
    },
    columns: columns.map((column) => ({ ...column })),
    annotations: describeAnnotations(annotations),
    credit: describeCredit(credit),
  };
}

function renderTable(text: MarkdownBuilder, table: Table): void {
  const { filters } = table;
  text
    .h2(`Table ${code(table.name)}`)
    .list(
      [
        labeled('Title', table.title),
        labeled('Dataset', table.dataset, code),
        labeled('Note', table.note),
        labeled('URL', table.url, (url) => markdownLink('Open the dataset', url)),
        labeled('Rows', table.rowCount),
        labeled('Created at', table.createdAt),
        labeled('Expires at', table.expiresAt),
        labeled('Entities asked for', filters.entities, codeList),
        labeled('From', filters.from),
        labeled('To', filters.to),
        labeled('Latest row only', filters.latest_only),
        labeled('Columns asked for', filters.columns, codeList),
      ].flat(),
    )
    .h3('Columns')
    .table(
      ['SQL column', 'Type', 'Dataset column', 'Title', 'Unit', 'Projection'],
      table.columns.map(({ column, isProjection, name, title, type, unit }) => [
        codeCell(column),
        type,
        name === undefined ? '' : codeCell(name),
        valueCell(title),
        valueCell(unit),
        isProjection === undefined ? '' : String(isProjection),
      ]),
    );
  renderAnnotations(text, table.annotations);
  renderCredit(text, table.credit);
}
