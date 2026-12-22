/**
 * @fileoverview Tests for the sentences of a ranking: each one whole, in the singular and the plural,
 * and only when there is something to say.
 * @module tests/mcp-server/tools/ranking-notices.test
 */

import { describe, expect, it } from 'vitest';
import {
  describeEmptyTime,
  describeGroupChange,
  describeLeftOut,
  describeNeverValued,
  describeOwnTimes,
  describePercentageRanking,
  describeTimeChoice,
  type RankingWords,
} from '@/mcp-server/tools/ranking-notices.js';
import type { RankingGroup, RankingTime, TimeCoverage } from '@/services/owid/ranking.js';
import { lookUpPlace, type Region } from '@/services/owid/regions.js';

const region = (name: string) => lookUpPlace(name) as Region;

/** What a ranking of these entities is called, and how old its values may be. */
const words = (
  name: RankingGroup['name'] = 'countries',
  {
    absent = 0,
    maxAgeYears = 0,
    within,
  }: Partial<Record<'absent' | 'maxAgeYears', number>> & {
    within?: string;
  } = {},
): RankingWords => ({
  group: {
    entities: [],
    formerStates: new Set(),
    name,
    notInDataset: Array(absent).fill(region('Gabon')),
    ...(within !== undefined && { within: { memberCount: 3, region: region(within) } }),
  },
  maxAgeYears,
});

const picked = (label: string, coverage?: TimeCoverage): RankingTime => ({
  ...(coverage && { coverage }),
  day: 0,
  label,
  span: { end: 1, start: 0 },
});

describe('describeGroupChange', () => {
  it('says nothing about the group that was asked for', () => {
    expect(describeGroupChange(undefined)).toBeUndefined();
  });

  it('has a reason for each other group', () => {
    expect(describeGroupChange('within')).toBe(
      'within ranks the countries of a region, so group was not used.',
    );
    expect(describeGroupChange('no_countries')).toBe(
      'This dataset has no countries, so everything in it is ranked.',
    );
    expect(describeGroupChange('few_countries')).toBe(
      'Most entities in this dataset are not countries, so everything in it is ranked.',
    );
  });
});

describe('describeTimeChoice', () => {
  // The share of electricity from solar, as the design describes it.
  const solar = picked('2024', {
    ...{ count: 196, isHalf: true, newer: { count: 91, label: '2025' }, of: 214 },
  });

  it('names the newer time that was passed over', () => {
    expect(describeTimeChoice('time', solar, words())).toBe(
      '2025 has values for 91 of the 214 countries that ever have one, so 2024 was used; pass time 2025 to rank it anyway. A higher max_age_years counts older values too, which can make a later time the one used.',
    );
    expect(describeTimeChoice('change_from', solar, words('aggregates'), '2020s')).toBe(
      '2025 has values for 91 of the 214 aggregates that ever have one, so 2024 was used; pass change_from 2025 to measure from it anyway.',
    );
  });

  it('says how old the values it counts may be', () => {
    expect(describeTimeChoice('time', solar, words('countries', { maxAgeYears: 5 }))).toMatch(
      /^2025 has values up to 5 years old for 91 of the 214 countries/,
    );
    expect(describeTimeChoice('time', solar, words('countries', { maxAgeYears: 1 }))).toMatch(
      /^2025 has values up to 1 year old for 91/,
    );
  });

  it('says when none is well covered, inside a longer period or at all', () => {
    const thin = picked('2025-08-05', { count: 4, isHalf: false, of: 552 });
    expect(describeTimeChoice('time', thin, words('all'))).toBe(
      'No time has values for half of the 552 entities that ever have one. 2025-08-05 has the most, 4, and was used. A higher max_age_years also ranks entities by older values.',
    );
    expect(describeTimeChoice('time', thin, words('all'), '2025')).toMatch(
      /^No time in 2025 has values for half of the 552 entities/,
    );
  });

  it('says nothing of a time that was given, is the newest, or is not there', () => {
    expect(describeTimeChoice('time', picked('2020'), words())).toBeUndefined();
    const newest = picked('2020', { count: 3, isHalf: true, of: 4 });
    expect(describeTimeChoice('time', newest, words())).toBeUndefined();
    expect(describeTimeChoice('time', undefined, words())).toBeUndefined();
  });
});

describe('a group with nothing to rank', () => {
  it('has no value at any time', () => {
    expect(describeNeverValued(words())).toBe('No country has a value in this column at any time.');
    expect(describeNeverValued(words('all'))).toBe(
      'No entity has a value in this column at any time.',
    );
    expect(describeNeverValued(words('countries', { within: 'Africa' }))).toBe(
      'No country in Africa has a value in this column at any time.',
    );
  });

  const times = { first: '1950', last: '2023', nearestAfter: '2010', nearestBefore: '2000' };

  it('has none at one time, with the nearest on either side', () => {
    expect(describeEmptyTime('time', '2005', times, words('aggregates'))).toBe(
      'No aggregate has a value at 2005. The nearest times with values are 2000 and 2010.',
    );
    const before = { first: '1950', last: '2023', nearestBefore: '2023' };
    expect(describeEmptyTime('time', '2030', before, words(), ['a', 'b'])).toBe(
      'No country has a value at 2030. The nearest time with values is 2023. Other columns do have values then: a, b.',
    );
  });

  it('has none at the start of a change, or in the years before it', () => {
    const lenient = words('countries', { maxAgeYears: 3 });
    expect(describeEmptyTime('change_from', '2005', times, lenient)).toBe(
      'No country has a value at 2005 or in the 3 years before it to measure change from. The nearest times with values are 2000 and 2010.',
    );
    expect(describeEmptyTime('time', '2005', times, words('all', { maxAgeYears: 1 }))).toContain(
      'No entity has a value at 2005 or in the 1 year before it.',
    );
  });

  it('has no percentages of percentages', () => {
    expect(describePercentageRanking()).toBe(
      'No percent change is given for a column of percentages, because it would be mistaken for percentage points. Set rank_by to change to rank by percentage points.',
    );
  });
});

describe('describeLeftOut', () => {
  const labels = { changeFrom: '2000', isPercentChange: false, time: '2020' };

  it('says nothing when nobody is left out', () => {
    expect(describeLeftOut({ withoutChange: 0, withoutValue: 0 }, labels, words())).toBeUndefined();
    expect(describeLeftOut({ withoutValue: 0 }, labels, words())).toBeUndefined();
  });

  it.each([
    [1, 0, 0, '1 country has no value at 2020.'],
    [2, 0, 0, '2 countries have no value at 2020.'],
    [0, 1, 0, 'No change since 2000 can be given for 1 country.'],
    [0, 0, 3, "The dataset does not cover 3 of today's countries and territories."],
    [
      ...[0, 2, 3],
      "No change since 2000 can be given for 2 countries and the dataset does not cover 3 of today's countries and territories.",
    ],
    [
      ...[1, 2, 3],
      "1 country has no value at 2020, no change since 2000 can be given for 2 countries, and the dataset does not cover 3 of today's countries and territories.",
    ],
  ] as const)('counts %i without a value, %i without a change and %i absent', (...row) => {
    const [withoutValue, withoutChange, absent, sentence] = row;
    expect(
      describeLeftOut({ withoutChange, withoutValue }, labels, words('countries', { absent })),
    ).toBe(`${sentence} Set include_missing to name them.`);
  });

  it('calls each kind of group by its name, and a region by its own', () => {
    const counts = { withoutChange: 1, withoutValue: 2 };
    const percent = { ...labels, isPercentChange: true };
    expect(describeLeftOut(counts, percent, words('aggregates', { maxAgeYears: 4 }))).toBe(
      '2 aggregates have no value at 2020 or in the 4 years before it and no percent change since 2000 can be given for 1 aggregate. Set include_missing to name them.',
    );
    const andes = words('countries', { absent: 1, within: 'IHME_ALA' });
    expect(describeLeftOut({ withoutValue: 0 }, labels, andes)).toBe(
      'The dataset does not cover 1 of the countries in Andean Latin America (IHME GBD). Set include_missing to name them.',
    );
  });

  it('names no time when there is none to rank at', () => {
    const untimed = { isPercentChange: false };
    expect(describeLeftOut({ withoutValue: 4 }, untimed, words('all'))).toBe(
      '4 entities have no value. Set include_missing to name them.',
    );
  });
});

it('describeOwnTimes names the column and the unit its times are in', () => {
  expect(describeOwnTimes('gdp__in_2020', 'year')).toBe(
    'The chart repeats each value of gdp__in_2020 at times it is not from. Here it counts only at its own time, given as a year.',
  );
});
