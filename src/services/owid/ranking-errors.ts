/**
 * @fileoverview Builds the errors that only a ranking can end in. Like the errors of every dataset
 * read, their messages carry what the recovery refers to, and `data` holds it as fields.
 * @module services/owid/ranking-errors
 */

import { type McpError, notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import type { ColumnSpec } from './data-table.js';
import { suggestNames } from './entity-resolver.js';
import { lookUpPlace, normalizeName, type Region, regionGroups } from './regions.js';

/** The recovery text of each reason, for the tool's `errors[]`. */
export const RANKING_RECOVERY = {
  change_from_required:
    'Pass change_from with the earlier time to measure from, or set rank_by to value.',
  column_not_numeric:
    'Choose a numeric column, or read the categories with globalstats_get_data. A category that only labels each entity, such as its region, needs a column with values beside it in columns.',
  column_required: 'Pass one of the column names in this message as column.',
  unknown_region:
    'Use a region name suggested in this message, such as Africa, European Union (27) or High-income countries. For a group that is not a listed region, such as the G7, leave within out and name its members in entities: positions gives the value and rank of each.',
} as const;

/** `data.reason` of the errors a ranking declares. */
export type RankingErrorReason = keyof typeof RANKING_RECOVERY;

/** Suggested when nothing resembles the input: the regions people most often mean. */
const COMMON_REGIONS: ReadonlySet<Region['type']> = new Set(['continent', 'income_group']);

/** @param rankBy - The kind of change that was to be ranked. */
export function changeFromRequired(rankBy: string): McpError {
  return validationError(
    `rank_by ${rankBy} needs an earlier time to measure change from, and change_from is not set.`,
    declared('change_from_required', { rankBy }),
    { literals: ['rank_by', 'percent_change', 'change_from'] },
  );
}

/** @param columns - The dataset's numeric columns. */
export function columnRequired(dataset: string, columns: readonly ColumnSpec[]): McpError {
  return validationError(
    `${dataset} has several numeric columns: ${columns.map(describeColumn).join(', ')}.`,
    declared('column_required', { columns: columns.map(({ name }) => name), dataset }),
    { literals: [dataset, ...columns.map(({ name }) => name)] },
  );
}

/**
 * @param column - The text column named, or `undefined` when none was and the dataset has only text.
 * @param numeric - The dataset's numeric columns.
 */
export function columnNotNumeric(
  dataset: string,
  column: string | undefined,
  numeric: readonly ColumnSpec[],
): McpError {
  const problem =
    column === undefined
      ? `${dataset} holds text categories, which have no order to rank by.`
      : `The column ${column} of ${dataset} holds text, which has no order to rank by.`;
  const others =
    numeric.length === 0
      ? 'The dataset has no numeric column.'
      : `Its numeric columns: ${numeric.map(describeColumn).join(', ')}.`;
  return validationError(
    `${problem} ${others}`,
    declared('column_not_numeric', {
      columns: numeric.map(({ name }) => name),
      dataset,
      ...(column !== undefined && { column }),
    }),
    {
      literals: [dataset, ...(column === undefined ? [] : [column]), ...numeric.map((c) => c.name)],
    },
  );
}

/** For a `within` that names nothing, or a place that isn't a region. */
export function unknownRegion(input: string): McpError {
  const place = lookUpPlace(input);
  const problem = place
    ? `${place.name} is not a region with countries in it.`
    : `"${input}" is not the full name of a region.`;
  const { lead, suggestions } = suggestRegions(input);
  return notFound(
    `${problem} ${lead}: ${suggestions.join(', ')}.`,
    declared('unknown_region', { input, suggestions }),
    { literals: [input, ...(place ? [place.name] : []), ...suggestions] },
  );
}

/** A name that only lacks its definer, such as "Sub-Saharan Africa", gets every region it fits. */
function suggestRegions(input: string): {
  readonly lead: string;
  readonly suggestions: readonly string[];
} {
  const names = regionGroups.map(({ name }) => name);
  const target = normalizeName(input);
  const definitions = names.filter(
    (name) => normalizeName(name.replace(/ \([^()]*\)$/, '')) === target,
  );
  if (definitions.length > 0) return { lead: 'By who defined it', suggestions: definitions };
  const similar = suggestNames(input, names);
  if (similar.length > 0) return { lead: 'Similar regions', suggestions: similar };
  const common = regionGroups.filter(({ type }) => COMMON_REGIONS.has(type));
  return { lead: 'Some regions', suggestions: common.map(({ name }) => name) };
}

function declared(reason: RankingErrorReason, fields: Record<string, unknown>) {
  return { ...fields, reason, recovery: { hint: RANKING_RECOVERY[reason] } };
}

function describeColumn({ name, role, title }: ColumnSpec): string {
  return `${name} (${title}${role === 'projection' ? ', projected' : ''})`;
}
