/**
 * @fileoverview Tests for the sentences of a ranking: each one whole, in the singular and the plural,
 * and only when there is something to say.
 * @module tests/mcp-server/tools/ranking-notices.test
 */

import { describe, expect, it } from 'vitest';
import {
  describeBelowZero,
  describeEmptyTime,
  describeFormerStates,
  describeGroupChange,
  describeLeftOut,
  describeNeverValued,
  describeOwnTimes,
  describeTimeChoice,
  describeUnrankable,
  type RankingWords,
} from '@/mcp-server/tools/ranking-notices.js';
import type { PercentChangeOmission } from '@/services/owid/change.js';
import type { RankingGroup, RankingTime, TimeCoverage } from '@/services/owid/ranking.js';
import { lookUpPlace, type Region } from '@/services/owid/regions.js';
import { renderNotice } from '../../helpers/render-notice.js';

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
    expect(describeGroupChange(undefined, true)).toBeUndefined();
  });

  it('has a reason for each other group', () => {
    expect(describeGroupChange('within', true)).toBe(
      'within ranks the countries of a region, so group was not used.',
    );
    expect(describeGroupChange('no_countries', false)).toBe(
      'This dataset has no countries, so everything in it is ranked.',
    );
    expect(describeGroupChange('few_countries', true)).toBe(
      'Most entities in this dataset are not countries, so everything in it is ranked. Set within to World to rank only the countries.',
    );
  });

  it('gives no way to rank only the countries when none has a rank', () => {
    expect(describeGroupChange('few_countries', false)).toBe(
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
      '2025 has values for 91 of the 214 countries that ever have one, so 2024 was used; pass time 2025 to rank it anyway. A higher max_age_years also ranks countries by older values, which can make a later time the one used.',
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
    expect(renderNotice(describeEmptyTime('time', '2005', times, words('aggregates'))).plain).toBe(
      'No aggregate has a value at 2005. The nearest times with values are 2000 and 2010.',
    );
    const before = { first: '1950', last: '2023', nearestBefore: '2023' };
    const withCols = renderNotice(
      describeEmptyTime('time', '2030', before, words(), [
        'population_projection__projected',
        'value__metric_popshare__location_type_urban_total__data_type_projections__projected',
      ]),
    );
    expect(withCols.plain).toBe(
      'No country has a value at 2030. The nearest time with values is 2023. Other columns do have values then: population_projection__projected, value__metric_popshare__location_type_urban_total__data_type_projections__projected.',
    );
    expect(withCols.shown).toContain(
      'Other columns do have values then: `population_projection__projected`, `value__metric_popshare__location_type_urban_total__data_type_projections__projected`.',
    );
    expect(withCols.shown).not.toContain('\\_');
  });

  it('has none at the start of a change, or in the years before it', () => {
    const lenient = words('countries', { maxAgeYears: 3 });
    expect(renderNotice(describeEmptyTime('change_from', '2005', times, lenient)).plain).toBe(
      'No country has a value at 2005 or in the 3 years before it to measure change from. The nearest times with values are 2000 and 2010.',
    );
    expect(
      renderNotice(describeEmptyTime('time', '2005', times, words('all', { maxAgeYears: 1 })))
        .plain,
    ).toContain('No entity has a value at 2005 or in the 1 year before it.');
  });

  it('names qualifying columns at change_from with code spans and respects max_age_years', () => {
    const before = { first: '2020', last: '2100', nearestAfter: '2020' };
    const col = 'value__metric_popshare__location_type_urban_total__data_type_estimates';
    const exact = renderNotice(describeEmptyTime('change_from', '1990', before, words(), [col]));
    expect(exact.plain).toBe(
      `No country has a value at 1990 to measure change from. The nearest time with values is 2020. Other columns have values at 1990 but can't start this change: ${col}. To compare, read both columns with globalstats_get_data.`,
    );
    expect(exact.shown).toContain(
      `Other columns have values at 1990 but can't start this change: \`${col}\`. To compare, read both columns with globalstats_get_data.`,
    );
    expect(exact.shown).not.toContain('\\_');

    const withAge = renderNotice(
      describeEmptyTime('change_from', '1990', before, words('countries', { maxAgeYears: 3 }), [
        'population_historical',
        'population__alt',
      ]),
    );
    expect(withAge.plain).toBe(
      "No country has a value at 1990 or in the 3 years before it to measure change from. The nearest time with values is 2020. Other columns have values at 1990 or in the 3 years before it but can't start this change: population_historical, population__alt. To compare, read both columns with globalstats_get_data.",
    );
    expect(withAge.shown).toContain(
      "but can't start this change: `population_historical`, `population__alt`.",
    );
    expect(withAge.shown).not.toContain('\\_');
  });

  it('has no percentages of percentages', () => {
    expect(describeUnrankable('percentage')).toBe(
      'No percent change is given for a column of percentages, because it would be mistaken for percentage points. Set rank_by to change to rank by percentage points.',
    );
  });

  it('has none where zero is a convention', () => {
    expect(describeUnrankable('temperature')).toBe(
      'No percent change is given for temperatures in °C or °F, because their zero is not an absence of heat. Set rank_by to change to rank by degrees.',
    );
    expect(describeUnrankable('score')).toBe(
      'No percent change is given for a score that goes below 0, because its zero is a convention and not an absence of anything. Set rank_by to change to rank by points.',
    );
  });
});

describe('describeBelowZero', () => {
  const leftOut = (...reasons: (PercentChangeOmission | undefined)[]) =>
    reasons.map((reason, entity) => ({
      entity,
      ...(reason && { change: { change: 1, percentChangeOmitted: reason } }),
    }));

  it('counts who starts below zero and who starts too close to it, and no one else', () => {
    const mixed = leftOut('crosses_zero', 'zero_base', undefined, 'negative_base', 'single_time');
    expect(describeBelowZero(mixed, words())).toBe(
      '2 countries are left out because their values go below 0, where a percent change would mislead. Set rank_by to change to rank them too.',
    );
    expect(describeBelowZero(leftOut('crosses_zero'), words('aggregates'))).toBe(
      '1 aggregate is left out because its values go below 0, where a percent change would mislead. Set rank_by to change to rank it too.',
    );
  });

  it('says nothing when all are left out for other reasons, or none is', () => {
    expect(describeBelowZero(leftOut('zero_base', undefined), words())).toBeUndefined();
    expect(describeBelowZero(leftOut('no_true_zero', 'percentage_unit'), words())).toBeUndefined();
    expect(describeBelowZero([], words())).toBeUndefined();
  });
});

describe('describeFormerStates', () => {
  const former = (name: string) => ({ isFormer: true, kind: 'country', name }) as const;
  const country = (name: string) => ({ kind: 'country', name }) as const;
  const world = { kind: 'aggregate', name: 'World' } as const;
  const scotland = { kind: 'other', name: 'Scotland' } as const;

  it('names every one that is ranked beside a country of today, in the order of the ranking', () => {
    const built = renderNotice(
      describeFormerStates([
        ...[country('China'), former('USSR'), country('Russia')],
        ...[former('West Germany'), former('Sudan (former)')],
      ]),
    );
    expect(built.plain).toBe(
      'These ranked countries no longer exist: USSR, West Germany, Sudan (former). Where the countries that replaced one are ranked too, the same place is counted twice and the ranks after it are shifted. Their rows have isFormer.',
    );
    expect(built.shown).toContain(
      'These ranked countries no longer exist: `USSR`, `West Germany`, `Sudan (former)`.',
    );
  });

  it('names a single one in the singular, wherever it stands', () => {
    const sentence =
      'This ranked country no longer exists: USSR. Where the countries that replaced it are ranked too, the same place is counted twice and the ranks after it are shifted. Its row has isFormer.';
    const first = renderNotice(describeFormerStates([world, former('USSR'), country('Russia')]));
    expect(first.plain).toBe(sentence);
    expect(first.shown).toContain('This ranked country no longer exists: `USSR`.');
    expect(
      renderNotice(describeFormerStates([country('Russia'), scotland, former('USSR')])).plain,
    ).toBe(sentence);
  });

  it.each([
    ['nobody is ranked', []],
    ['only countries of today are', [country('Russia'), country('Germany'), world]],
    ['only former states are', [former('USSR'), former('Yugoslavia')]],
    ['a former state stands beside no country', [former('USSR'), world, scotland]],
  ])('says nothing when %s', (_, ranked) => {
    expect(describeFormerStates(ranked)).toBeUndefined();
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

it('describeOwnTimes names the column in a code span and the unit its times are in', () => {
  const built = renderNotice(describeOwnTimes('gdp__in_2020', 'year'));
  expect(built.plain).toBe(
    'The chart repeats each value of gdp__in_2020 at times it is not from. Here it counts only at its own time, given as a year.',
  );
  expect(built.shown).toContain('each value of `gdp__in_2020` at times');
  expect(built.shown).not.toContain('\\_');
});
