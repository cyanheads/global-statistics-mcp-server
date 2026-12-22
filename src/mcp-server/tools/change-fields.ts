/**
 * @fileoverview The output fields that describe change over a period: their schemas and how they
 * read in a table of `content[]`.
 * @module mcp-server/tools/change-fields
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeOneLine } from './markdown-fields.js';

/** What a cell of a dataset can hold. A missing value has no cell at all. */
export const cellValueField = z
  .union([z.number().describe('A number.'), z.string().describe('A text label.')])
  .describe('The value in this column.');

/** A value with its own time. Put `.describe()` on the result. */
export const timedValueField = z.object({
  time: z.string().describe('Time of the value, as the dataset writes it.'),
  value: cellValueField,
});

/** The change between two values, and why part of it is missing. */
export const changeFields = {
  change: z
    .number()
    .optional()
    .describe(
      "End minus start, in changeUnit if that is given and otherwise in the column's unit. Absent for text and when there is only one time.",
    ),
  percentChange: z.number().optional().describe('The change as a percentage of the start value.'),
  percentChangeOmitted: z
    .enum(['negative_base', 'not_numeric', 'percentage_unit', 'single_time', 'zero_base'])
    .optional()
    .describe(
      'Why percentChange is absent: the values are percentages already (percentage_unit), the start is 0 (zero_base) or below 0 (negative_base), the values are text (not_numeric), or there is only one time (single_time).',
    ),
};

/** The unit of `change` where it isn't the column's. */
export const changeUnitField = z
  .string()
  .optional()
  .describe(
    "Unit of change when it is not the column's own: percentage points for a column of percentages.",
  );

/** Headings for {@link changeCells}. */
export const CHANGE_HEADINGS: readonly string[] = [
  'Change',
  'Percent change',
  'Percent change omitted',
];

/** Table cells for {@link changeFields}, blank where a field is absent. */
export function changeCells({
  change,
  percentChange,
  percentChangeOmitted,
}: z.infer<z.ZodObject<typeof changeFields>>): string[] {
  return [valueCell(change), valueCell(percentChange), percentChangeOmitted ?? ''];
}

/** A table cell for a value, blank when there is none. A number keeps its digits. */
export function valueCell(value: number | string | undefined): string {
  if (value === undefined) return '';
  return typeof value === 'number' ? String(value) : escapeOneLine(value);
}
