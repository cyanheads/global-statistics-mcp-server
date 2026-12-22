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
  it('keeps its last 60 characters', () => {
    const name = `${'x'.repeat(40)}${'y'.repeat(60)}`;
    expect(nameFor(name)).toBe('y'.repeat(60));
  });

  it('gets a leading underscore when what is left starts with a digit', () => {
    expect(nameFor(`${'x'.repeat(40)}2${'y'.repeat(59)}`)).toBe(`_2${'y'.repeat(59)}`);
  });

  it('stays within 63 characters when it needs a number too', () => {
    const digits = `2${'y'.repeat(59)}`;
    const names = Array.from({ length: 12 }, (_, index) => `${'x'.repeat(10 + index)}${digits}`);
    const given = sqlNamesFor(names, FIXED);
    expect(new Set(given)).toHaveProperty('size', 12);
    for (const name of given) expect(name).toMatch(/^_2y+(?:_\d+)?$/);
    expect(Math.max(...given.map(({ length }) => length))).toBeLessThanOrEqual(63);
  });

  it('differs from one with the same beginning, and still says what it is', () => {
    const [header = ''] = fixtureText('poverty-comparable-surveys.csv').split('\n');
    const surveys = header.split(',').slice(3);
    expect(new Set(surveys.map((name) => name.slice(0, 60)))).toHaveProperty('size', 1);
    expect(sqlNamesFor(surveys, FIXED)).toEqual([
      'ype_income__table_income_with_spells__survey_comparability_0',
      'ype_income__table_income_with_spells__survey_comparability_1',
      'ype_income__table_income_with_spells__survey_comparability_2',
      'ption__table_consumption_with_spells__survey_comparability_9',
    ]);
  });
});
