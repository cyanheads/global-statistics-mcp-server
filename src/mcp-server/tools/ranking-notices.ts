/**
 * @fileoverview The sentences a ranking can need: who and which time it settled on, why it is empty,
 * and how many it leaves out. Most return `undefined` when there is nothing to say.
 * @module mcp-server/tools/ranking-notices
 */

import type { PercentChangeBarrier, PercentChangeOmission } from '@/services/owid/change.js';
import type { TableEntity } from '@/services/owid/data-table.js';
import type { GroupChange, RankingGroup, RankingTime, Standing } from '@/services/owid/ranking.js';
import type { ValueTimes } from '@/services/owid/row-selection.js';
import { literal, literalList, type Notice, notice } from './notice.js';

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

/**
 * Says that a ranking is of another group than the one asked for.
 *
 * @param hasCountries - Whether a country is among those ranked.
 */
export function describeGroupChange(
  change: GroupChange | undefined,
  hasCountries: boolean,
): string | undefined {
  switch (change) {
    case undefined:
      return;
    case 'within':
      return 'within ranks the countries of a region, so group was not used.';
    case 'no_countries':
      return 'This dataset has no countries, so everything in it is ranked.';
    case 'few_countries':
      return `Most entities in this dataset are not countries, so everything in it is ranked.${hasCountries ? ' Set within to World to rank only the countries.' : ''}`;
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
        ? ` A higher max_age_years also ranks ${NOUNS[group.name][1]} by older values, which can make a later time the one used.`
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
): Notice {
  const purpose = input === 'change_from' ? ' to measure change from' : '';
  const near = [times.nearestBefore, times.nearestAfter].filter((time) => time !== undefined);
  const nearest =
    near.length === 2
      ? `The nearest times with values are ${near.join(' and ')}.`
      : `The nearest time with values is ${near[0]}.`;
  const base = notice`${noMember(words.group)} has a value at ${label}${orBefore(words)}${purpose}. ${nearest}`;
  if (columns.length === 0) return base;
  const others =
    input === 'time'
      ? notice`Other columns do have values then: ${literalList(columns)}.`
      : notice`Other columns have values at ${label}${orBefore(words)} but can't start this change: ${literalList(columns)}. To compare, read both columns with globalstats_get_data.`;
  return notice`${base} ${others}`;
}

/** For a column in which no change can have a percentage, so that none can be ranked by it. */
export function describeUnrankable(barrier: PercentChangeBarrier): string {
  switch (barrier) {
    case 'percentage':
      return 'No percent change is given for a column of percentages, because it would be mistaken for percentage points. Set rank_by to change to rank by percentage points.';
    case 'score':
      return 'No percent change is given for a score that goes below 0, because its zero is a convention and not an absence of anything. Set rank_by to change to rank by points.';
    case 'temperature':
      return 'No percent change is given for temperatures in °C or °F, because their zero is not an absence of heat. Set rank_by to change to rank by degrees.';
  }
}

const BELOW_ZERO: ReadonlySet<PercentChangeOmission | undefined> = new Set([
  'crosses_zero',
  'negative_base',
]);

/**
 * For a ranking by percent change, which leaves out whoever starts below zero or too close to it.
 *
 * @param withoutChange - Members with a value that the ranking leaves out.
 */
export function describeBelowZero(
  withoutChange: readonly Standing[],
  { group }: RankingWords,
): string | undefined {
  const count = withoutChange.filter(({ change }) =>
    BELOW_ZERO.has(change?.percentChangeOmitted),
  ).length;
  if (count === 0) return;
  const [verb, whose, them] = count === 1 ? ['is', 'its', 'it'] : ['are', 'their', 'them'];
  return `${counted(count, NOUNS[group.name])} ${verb} left out because ${whose} values go below 0, where a percent change would mislead. Set rank_by to change to rank ${them} too.`;
}

/**
 * Names the former states that are ranked together with countries of today, which can stand for the
 * same places. Nothing here knows which countries replaced which state, so it doesn't claim that they
 * are ranked too: one can lack a value.
 *
 * @param ranked - Every entity with a rank, in order. Those on other pages count and shift ranks too.
 */
export function describeFormerStates(
  ranked: readonly Pick<TableEntity, 'isFormer' | 'kind' | 'name'>[],
): Notice | undefined {
  const former = ranked.filter(({ isFormer }) => isFormer).map(({ name }) => name);
  const hasCurrent = ranked.some(({ isFormer, kind }) => kind === 'country' && !isFormer);
  if (former.length === 0 || !hasCurrent) return;
  const [these, one, rows] =
    former.length === 1
      ? ['This ranked country no longer exists', 'it', 'Its row has']
      : ['These ranked countries no longer exist', 'one', 'Their rows have'];
  return notice`${these}: ${literalList(former)}. Where the countries that replaced ${one} are ranked too, the same place is counted twice and the ranks after it are shifted. ${rows} isFormer.`;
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
export function describeOwnTimes(column: string, timeKind: string): Notice {
  return notice`The chart repeats each value of ${literal(column)} at times it is not from. Here it counts only at its own time, given as a ${timeKind}.`;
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
