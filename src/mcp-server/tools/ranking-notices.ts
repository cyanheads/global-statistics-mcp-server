/**
 * @fileoverview The sentences a ranking can need: who and which time it settled on, why it is empty,
 * and how many it leaves out. Most return `undefined` when there is nothing to say.
 * @module mcp-server/tools/ranking-notices
 */

import type { GroupChange, RankingGroup, RankingTime } from '@/services/owid/ranking.js';
import type { ValueTimes } from '@/services/owid/row-selection.js';

/** The input a time is for. */
export type TimeInput = 'change_from' | 'time';

/** What the sentences call the entities ranked, and which of their values count. */
export interface RankingWords {
  readonly group: RankingGroup;
  readonly maxAgeYears: number;
}

const NOUNS: Readonly<Record<RankingGroup['name'], readonly [one: string, many: string]>> = {
  aggregates: ['aggregate', 'aggregates'],
  all: ['entity', 'entities'],
  countries: ['country', 'countries'],
};

/** Says that a ranking is of another group than the one asked for. */
export function describeGroupChange(change: GroupChange | undefined): string | undefined {
  switch (change) {
    case undefined:
      return;
    case 'within':
      return 'within ranks the countries of a region, so group was not used.';
    case 'no_countries':
      return 'This dataset has no countries, so everything in it is ranked.';
    case 'few_countries':
      return 'Most entities in this dataset are not countries, so everything in it is ranked.';
  }
}

/**
 * Explains a time that was picked, when a newer one was passed over or none is well covered.
 *
 * @param period - The longer period it was picked from, as the caller wrote it.
 */
export function describeTimeChoice(
  input: TimeInput,
  time: RankingTime | undefined,
  { group, maxAgeYears }: RankingWords,
  period?: string,
): string | undefined {
  if (!time?.coverage) return;
  const { count, isHalf, newer, of } = time.coverage;
  const members = `${of} ${NOUNS[group.name][1]} that ever have one`;
  const values = maxAgeYears > 0 ? `values up to ${years(maxAgeYears)} old` : 'values';
  const purpose = input === 'time' ? 'rank it' : 'measure from it';
  const advice = newer && `pass ${input} ${newer.label} to ${purpose} anyway`;
  if (isHalf) {
    if (!newer) return;
    // Inside a longer period, older values would reach back past its start.
    const older =
      period === undefined
        ? ' A higher max_age_years counts older values too, which can make a later time the one used.'
        : '';
    return `${newer.label} has ${values} for ${newer.count} of the ${members}, so ${time.label} was used; ${advice}.${older}`;
  }
  const scope = period === undefined ? 'No time' : `No time in ${period}`;
  const best = `${scope} has ${values} for half of the ${members}. ${time.label} has the most, ${count}, and was used.`;
  const other = newer ? ` ${newer.label} has ${newer.count}; ${advice}.` : '';
  return `${best}${other} A higher max_age_years also ranks entities by older values.`;
}

/** For a group that has nothing to rank, whatever the time. */
export function describeNeverValued({ group }: RankingWords): string {
  return `${noMember(group)} has a value in this column at any time.`;
}

/**
 * For a time at which nobody in the group has a value.
 *
 * @param times - When the group does have some.
 * @param columns - Names of other numeric columns that have values at that time.
 */
export function describeEmptyTime(
  input: TimeInput,
  label: string,
  times: ValueTimes,
  words: RankingWords,
  columns: readonly string[] = [],
): string {
  const purpose = input === 'change_from' ? ' to measure change from' : '';
  const near = [times.nearestBefore, times.nearestAfter].filter((time) => time !== undefined);
  const nearest =
    near.length === 2
      ? `The nearest times with values are ${near.join(' and ')}.`
      : `The nearest time with values is ${near[0]}.`;
  const others =
    columns.length === 0 ? '' : ` Other columns do have values then: ${columns.join(', ')}.`;
  return `${noMember(words.group)} has a value at ${label}${orBefore(words)}${purpose}. ${nearest}${others}`;
}

/** For percentages ranked by percent change, which leaves every one of them without a rank. */
export function describePercentageRanking(): string {
  return 'No percent change is given for a column of percentages, because it would be mistaken for percentage points. Set rank_by to change to rank by percentage points.';
}

/**
 * Counts who is left out, and says how to have them named.
 *
 * @param counts.withoutChange - Absent when no change was asked for, or when none can exist.
 */
export function describeLeftOut(
  counts: { readonly withoutChange?: number | undefined; readonly withoutValue: number },
  labels: {
    readonly changeFrom?: string | undefined;
    readonly isPercentChange: boolean;
    readonly time?: string | undefined;
  },
  words: RankingWords,
): string | undefined {
  const { withoutChange = 0, withoutValue } = counts;
  const { changeFrom, isPercentChange, time } = labels;
  const { notInDataset, within } = words.group;
  const absent = notInDataset?.length ?? 0;
  const nouns = NOUNS[words.group.name];
  const when = time === undefined ? '' : ` at ${time}${orBefore(words)}`;
  const change = isPercentChange ? 'percent change' : 'change';
  const expected = within
    ? `the countries in ${within.region.name}`
    : "today's countries and territories";
  const parts = [
    withoutValue > 0 &&
      `${counted(withoutValue, nouns)} ${withoutValue === 1 ? 'has' : 'have'} no value${when}`,
    withoutChange > 0 &&
      `no ${change} since ${changeFrom} can be given for ${counted(withoutChange, nouns)}`,
    absent > 0 && `the dataset does not cover ${absent} of ${expected}`,
  ].filter((part) => part !== false);
  if (parts.length === 0) return;
  const list =
    parts.length < 3 ? parts.join(' and ') : `${parts.slice(0, 2).join(', ')}, and ${parts[2]}`;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)}. Set include_missing to name them.`;
}

/**
 * For a column whose values a chart repeats at other times than their own.
 *
 * @param timeKind - The unit of the times they are really from.
 */
export function describeOwnTimes(column: string, timeKind: string): string {
  return `The chart repeats each value of ${column} at times it is not from. Here it counts only at its own time, given as a ${timeKind}.`;
}

function noMember({ name, within }: RankingGroup): string {
  return `No ${NOUNS[name][0]}${within ? ` in ${within.region.name}` : ''}`;
}

function orBefore({ maxAgeYears }: RankingWords): string {
  return maxAgeYears > 0 ? ` or in the ${years(maxAgeYears)} before it` : '';
}

function counted(count: number, [one, many]: readonly [string, string]): string {
  return `${count} ${count === 1 ? one : many}`;
}

function years(count: number): string {
  return count === 1 ? '1 year' : `${count} years`;
}
