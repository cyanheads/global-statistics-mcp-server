/**
 * @fileoverview Runs one SELECT over staged tables, and names the source of each one it reads.
 * @module mcp-server/tools/definitions/dataframe-query.tool
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { markdown, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { SQL_OFF, toolSwitches } from '@/config/server-config.js';
import { getCanvasBridge } from '@/services/canvas/canvas-bridge.js';
import { CANVAS_RECOVERY } from '@/services/canvas/canvas-errors.js';
import { valueCell } from '../change-fields.js';
import { countInput } from '../count-input.js';
import { creditField, describeCredit, renderCredit } from '../dataset-fields.js';
import { code, codeCell, codeList, escapeOneLine, labeled } from '../markdown-fields.js';
import { noticeTrailer, setNotice } from '../notice.js';

const TOOL = 'globalstats_dataframe_query';
const MAX_ROWS = 5000;

const limitInput = countInput(
  { cap: MAX_ROWS, default: 100, description: 'Rows to return.', field: 'limit', tool: TOOL },
  toolSwitches().clampLimits,
);

const queryTool = tool(TOOL, {
  title: 'Query tables',
  description:
    'Run one read-only SQL SELECT (DuckDB) over tables staged with globalstats_get_data, to join datasets or aggregate rows. Table names come from a globalstats_get_data result with stage set to true.',
  annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  input: z.object({
    sql: z
      .string()
      .min(1)
      .max(10_000)
      .describe(
        "One SELECT in DuckDB SQL, such as SELECT year, sum(population) FROM df_AB12C_DE34F WHERE kind = 'country' AND NOT is_former GROUP BY year. Every table has entity, code, kind, is_former, time and year. World, continents and other groups are rows too, most with kind aggregate and a few with kind other, so keep only kind = 'country' before a sum, average or count of countries. Former states such as the USSR have kind country too, often for the same years as the countries that replaced them, so leave them out of a sum. Compare the sum with World's row: it falls short for years when a successor has no value yet. Join yearly tables on code and year, and monthly or daily ones on code and time.",
      ),
    limit: limitInput.schema,
  }),
  output: z.object({
    columns: z
      .array(z.string().describe('A column name.'))
      .describe(
        'Columns of the result, in order. A name used more than once has :1, :2 and so on added.',
      ),
    rows: z
      .array(
        z
          .object({})
          .catchall(z.unknown().describe('A value, or null when it is missing.'))
          .describe('One row, by column name.'),
      )
      .describe(
        'Rows of the result. Whole numbers of type BIGINT or larger, such as a count or a sum, are strings.',
      ),
    rowCount: z.number().describe('Rows returned.'),
    sources: z
      .array(
        z
          .object({
            table: z.string().describe('Name of the table.'),
            dataset: z
              .string()
              .describe('The dataset its rows are from. Pass it to the other globalstats tools.'),
            title: z.string().describe('Title of the dataset.'),
            url: z.string().describe('Public address of the dataset.'),
            credit: creditField,
          })
          .describe('A table the SQL reads.'),
      )
      .describe('Every table the SQL reads, with the credit to give for its data.'),
  }),
  enrichment: {
    truncated: z.boolean().describe('True when more rows matched than were returned.'),
    shown: z.number().describe('Rows returned.'),
    cap: z.number().describe('The most rows this call could return.'),
    notice: z.string().optional().describe('What to know about this result, or what to try next.'),
  },
  enrichmentTrailer: {
    truncated: { label: 'More rows matched' },
    shown: { label: 'Rows shown' },
    cap: { label: 'Row limit' },
    notice: noticeTrailer,
  },
  errors: [
    {
      reason: 'missing_table',
      code: JsonRpcErrorCode.NotFound,
      when: 'A table in the SQL was never staged or has expired.',
      recovery: CANVAS_RECOVERY.missing_table,
      thrownBy: 'service',
    },
    {
      reason: 'sql_not_allowed',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL is not one plain SELECT over staged tables: it writes, holds several statements, or uses a file, a system catalog or a blocked function.',
      recovery: CANVAS_RECOVERY.sql_not_allowed,
      thrownBy: 'service',
    },
    {
      reason: 'invalid_sql',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SELECT has a syntax error, or names a column or function that does not exist.',
      recovery: CANVAS_RECOVERY.invalid_sql,
      thrownBy: 'service',
    },
    {
      reason: 'sql_execution_error',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A cast or calculation failed on the data.',
      recovery: CANVAS_RECOVERY.sql_execution_error,
      thrownBy: 'service',
    },
    {
      reason: 'query_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The query took more than 30 seconds, its wait for other queries included.',
      recovery: CANVAS_RECOVERY.query_timeout,
      thrownBy: 'service',
    },
    {
      reason: 'sql_busy',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Other queries were running, and this one spent most of its 30 seconds waiting, or too many were waiting already.',
      recovery: CANVAS_RECOVERY.sql_busy,
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'result_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The result would take more than 32 MB of memory, or has more than 1,000 columns.',
      recovery: CANVAS_RECOVERY.result_too_large,
      thrownBy: 'service',
    },
    {
      reason: 'query_out_of_memory',
      code: JsonRpcErrorCode.DatabaseError,
      when: 'The query needed more memory than one query may use.',
      recovery: CANVAS_RECOVERY.query_out_of_memory,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const served = limitInput.clamp(input.limit, ctx);
    const answer = await getCanvasBridge().query(input.sql, served.count, ctx);
    const shown = answer.rows.length;
    ctx.enrich({ cap: served.count, shown, truncated: answer.isTruncated });
    setNotice(ctx, [
      served.notice,
      answer.isTruncated
        ? `More rows matched. ${served.count < MAX_ROWS ? 'Raise limit, or read' : 'Read'} on with ORDER BY, LIMIT and OFFSET in the SQL.`
        : undefined,
      shown === 0
        ? 'The query ran and no row matched. Compare the values in its conditions with those in the table.'
        : undefined,
    ]);
    return {
      columns: [...answer.columns],
      rows: answer.rows.map((row) => ({ ...row })),
      rowCount: shown,
      sources: answer.sources.map(({ credit, dataset, table, title, url }) => ({
        table,
        dataset,
        title,
        url,
        credit: describeCredit(credit),
      })),
    };
  },

  format: ({ columns, rowCount, rows, sources }) => {
    const text = markdown().list(labeled('Rows', rowCount));
    if (rows.length === 0) {
      text.paragraph(`No rows. Columns: ${codeList(columns)}`);
    } else {
      text.paragraph("A blank cell is null, and `''` is an empty text.").table(
        columns.map(codeCell),
        rows.map((row) => columns.map((column) => sqlCell(row[column]))),
      );
    }
    for (const { credit, dataset, table, title, url } of sources) {
      text
        .h2(`Source of ${code(table)}`)
        .list([
          ...labeled('Title', title, escapeOneLine),
          ...labeled('Dataset', dataset, code),
          ...labeled('URL', url, (address) => markdownLink('Open the dataset', address)),
        ]);
      renderCredit(text, credit);
    }
    return [{ type: 'text', text: text.build() }];
  },
});

/** This tool, or a disabled one where the operator turned SQL off. */
export const dataframeQueryTool = toolSwitches().canvas
  ? queryTool
  : disabledTool(queryTool, SQL_OFF);

/** A table cell for anything SQL can return. A list or a struct is shown as JSON. */
function sqlCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value === '') return "`''`";
  if (typeof value === 'number' || typeof value === 'string') return valueCell(value);
  return typeof value === 'object' ? codeCell(JSON.stringify(value)) : String(value);
}
