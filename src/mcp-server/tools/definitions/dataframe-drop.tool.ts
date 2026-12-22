/**
 * @fileoverview Drops a staged table before it expires.
 * @module mcp-server/tools/definitions/dataframe-drop.tool
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { markdown } from '@cyanheads/mcp-ts-core/utils';
import { SQL_OFF, toolSwitches } from '@/config/server-config.js';
import { getCanvasBridge } from '@/services/canvas/canvas-bridge.js';
import { code, labeled } from '../markdown-fields.js';

const dropTool = tool('globalstats_dataframe_drop', {
  title: 'Drop a table',
  description: 'Drop one staged table and free its space before it expires.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  input: z.object({
    table: z
      .string()
      .min(1)
      .max(200)
      .describe('Name of the table, as globalstats_get_data returned it.'),
  }),
  output: z.object({
    table: z.string().describe('The name that was given.'),
    dropped: z
      .boolean()
      .describe('True when the table was dropped, false when there was no such table.'),
  }),

  async handler({ table }, ctx) {
    return { table, dropped: await getCanvasBridge().drop(table, ctx) };
  },

  format: ({ dropped, table }) => [
    {
      type: 'text',
      text: markdown()
        .list([...labeled('Table', table, code), ...labeled('Dropped', dropped)])
        .build(),
    },
  ],
});

const { canvas, dataframeDrop } = toolSwitches();

/** This tool, or a disabled one unless the operator turned on both SQL and dropping. */
export const dataframeDropTool =
  canvas && dataframeDrop
    ? dropTool
    : disabledTool(
        dropTool,
        canvas
          ? {
              reason: 'Dropping tables is turned off in this deployment.',
              hint: 'GLOBALSTATS_DATAFRAME_DROP_ENABLED=true',
            }
          : SQL_OFF,
      );
