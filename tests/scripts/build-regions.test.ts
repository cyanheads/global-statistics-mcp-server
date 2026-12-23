/**
 * @fileoverview Tests for what stops the regions table from being regenerated.
 * @module tests/scripts/build-regions.test
 */

import { describe, expect, it } from 'vitest';
import { assertConsistent, type Row } from '../../scripts/build-regions.js';

const row = (code: string, name: string, more: Partial<Row> = {}): Row => ({
  code,
  defined_by: 'owid',
  is_historical: 'False',
  members: '',
  name,
  region_type: 'country',
  short_code: '',
  short_name: name,
  ...more,
});

describe('assertConsistent', () => {
  it('accepts a table in which each name has one record', () => {
    expect(() =>
      assertConsistent([
        row('FRA', 'France'),
        row('OWID_EUR', 'Europe', { members: 'FRA', region_type: 'continent' }),
      ]),
    ).not.toThrow();
  });

  it('refuses a name that two records have, and a member without a record', () => {
    expect(() => assertConsistent([row('A', 'Aland'), row('B', 'ALAND')])).toThrow(/A and B/);
    expect(() => assertConsistent([row('A', 'Aland', { members: 'B' })])).toThrow(/A has .*: B/);
  });

  it.each([
    ['name', { name: 'Sub-Saharan Africa', short_name: 'SSA' }],
    ['short name', { name: 'A region', short_name: 'sub–saharan africa' }],
  ])('refuses a record whose %s the list of country groups has', (_, names) => {
    const table = [row('FRA', 'France'), row('X_SSA', 'x', { ...names, region_type: 'aggregate' })];
    expect(() => assertConsistent(table)).toThrow(/country-groups\.json.*Sub-Saharan Africa/);
  });
});
