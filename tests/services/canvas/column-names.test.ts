/**
 * @fileoverview Tests that every dataset column gets a name SQL can use as it stands, whatever the
 * dataset calls it.
 * @module tests/services/canvas/column-names.test
 */

import { describe, expect, it } from 'vitest';
import { isSystemName, sqlNamesFor } from '@/services/canvas/column-names.js';
import { fixtureText } from '../../helpers/owid-site.js';

const FIXED = ['entity', 'code', 'kind', 'time', 'year', 'period_start'];

const nameFor = (name: string) => sqlNamesFor([name], FIXED)[0];

describe('a name that works in SQL', () => {
  it.each(['mmr', 'life_expectancy_0', '_private', 'CO2', 'a'.repeat(63)])(
    'is kept: %s',
    (name) => {
      expect(nameFor(name)).toBe(name);
    },
  );

  it('is kept although an earlier column’s name would turn into it', () => {
    expect(sqlNamesFor(['a-b', 'a_b'], FIXED)).toEqual(['a_b_2', 'a_b']);
  });
});

describe('any other name', () => {
  it.each([
    ['GDP per capita', 'GDP_per_capita'],
    ['share.of-total (%)', 'share_of_total____'],
    ['2020_q2', '_2020_q2'],
    ['coût', 'co_t'],
    ['', '_'],
  ])('has what SQL does not take replaced: %j', (name, expected) => {
    expect(nameFor(name)).toBe(expected);
  });

  it('counts one character outside the basic plane once', () => {
    expect(nameFor('a😀b')).toBe('a_b');
  });

  it.each(['entity', 'code', 'kind', 'time', 'year', 'period_start', 'Year', 'CODE'])(
    'is numbered when every table has a column %s',
    (name) => {
      expect(nameFor(name)).toBe(`${name}_2`);
    },
  );

  it('is numbered when only its case differs from another', () => {
    expect(sqlNamesFor(['CO2', 'co2', 'Co2'], FIXED)).toEqual(['CO2', 'co2_2', 'Co2_3']);
  });

  it('skips a number that another column has taken', () => {
    expect(sqlNamesFor(['a b', 'a_b', 'a_b_2'], FIXED)).toEqual(['a_b_3', 'a_b', 'a_b_2']);
  });

  it.each(['pg_class', 'duckdb_tables', 'sqlite_master', 'pragma_version', 'current_schema'])(
    'does not look like the engine’s own: %s',
    (name) => {
      expect(isSystemName(name)).toBe(true);
      expect(isSystemName(name.toUpperCase())).toBe(true);
      expect(nameFor(name)).toBe(`_${name}`);
    },
  );
});

describe('a long name', () => {
  const lineOf = (cents: number) =>
    `headcount_ratio__ppp_version_2021__poverty_line_${cents}__welfare_type_income_or_consumption__table_income_or_consumption_consolidated__survey_comparability_no_spells`;

  it('is cut between its parts, from the end', () => {
    expect(
      nameFor(
        'meat__total__00002943__food_available_for_consumption__0645pc__kilograms_per_year_per_capita',
      ),
    ).toBe('meat__total__00002943__food_available_for_consumption__0645pc');
  });

  it('keeps the part that tells it from the others, wherever that is', () => {
    expect(sqlNamesFor([lineOf(100), lineOf(300), lineOf(1000)], FIXED)).toEqual([
      'headcount_ratio__ppp_version_2021__poverty_line_100',
      'headcount_ratio__ppp_version_2021__poverty_line_300',
      'headcount_ratio__ppp_version_2021__poverty_line_1000',
    ]);
  });

  it('keeps the last of several such parts when they do not all fit', () => {
    const [header = ''] = fixtureText('poverty-comparable-surveys.csv').split('\n');
    expect(sqlNamesFor(header.split(',').slice(3), FIXED)).toEqual([
      'table_income_with_spells__survey_comparability_0',
      'table_income_with_spells__survey_comparability_1',
      'table_income_with_spells__survey_comparability_2',
      'table_consumption_with_spells__survey_comparability_9',
    ]);
  });

  it('is cut between words when it has no parts', () => {
    const name = (sex: string) =>
      `Share of the population aged 15 years and older who can read and write a short statement, ${sex}`;
    expect(sqlNamesFor([name('men'), name('women')], FIXED)).toEqual([
      'Share_of_the_population_aged_15_years_and_older_who_can_men',
      'Share_of_the_population_aged_15_years_and_older_who_can_women',
    ]);
  });

  it('is cut anywhere when it is one word', () => {
    expect(nameFor('x'.repeat(100))).toBe('x'.repeat(63));
  });

  it('stays within 63 characters when it needs a number or a leading underscore too', () => {
    const names = Array.from({ length: 12 }, (_, index) => `2${'y'.repeat(70 + index)}`);
    const given = sqlNamesFor(names, FIXED);
    expect(new Set(given)).toHaveProperty('size', 12);
    for (const name of given) expect(name).toMatch(/^_2y+(?:_\d+)?$/);
    expect(Math.max(...given.map(({ length }) => length))).toBeLessThanOrEqual(63);
  });
});
