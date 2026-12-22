/**
 * @fileoverview Tests for measuring change: every case of the change table, decimal subtraction, and
 * the period that several changes share.
 * @module tests/services/owid/change.test
 */

import { describe, expect, it } from 'vitest';
import {
  changeUnitOf,
  comparePeriods,
  measureChange,
  measureChanges,
  originalTimeColumn,
} from '@/services/owid/change.js';
import type { DataTable } from '@/services/owid/data-table.js';
import {
  buildTable,
  type LiteralRow,
  numberColumn,
  textColumn,
} from '../../helpers/build-table.js';

const years = { unit: 'years' };

/** The change between two values that are 23 years apart. */
const between = (start: number | string, end: number | string, column: object = years) =>
  measureChange(column, { time: '2000', value: start }, { time: '2023', value: end });

const everyTime = ({ timeAxis }: DataTable) => ({ end: timeAxis.periods.length, start: 0 });

describe('measureChange', () => {
  it('gives the difference and its share of the start', () => {
    expect(between(50, 60)).toEqual({ change: 10, percentChange: 20 });
    expect(between(60, 45)).toEqual({ change: -15, percentChange: -25 });
    expect(between(10, -5)).toEqual({ change: -15, percentChange: -150 });
    expect(between(7, 7)).toEqual({ change: 0, percentChange: 0 });
  });

  it.each([
    ['72.3 - 71.1', 71.1, 72.3, 1.2],
    ['0.3 - 0.1', 0.1, 0.3, 0.2],
    ['more decimals in the start', 1.005, 2.5, 1.495],
    ['three millionths of a millionth', 1e-12, 4e-12, 3e-12],
    ['a number with an exponent and decimals', 1.5e-7, 4.7e-7, 3.2e-7],
    ['whole numbers of people', 2_493_092_852, 8_091_734_933, 5_598_642_081],
    ['numbers beyond any decimal place', 5e20, 1.5e21, 1e21],
  ])('subtracts as decimals: %s', (_, start, end, change) => {
    expect(between(start, end).change).toBe(change);
  });

  it('still subtracts numbers with more places than can be rounded to', () => {
    const { change = 0, percentChange } = between(1e-150, 3e-150);
    expect(change / 1e-150).toBeCloseTo(2);
    expect(percentChange).toBe(200);
  });

  it('keeps 12 significant digits of the percentage', () => {
    expect(between(3, 4).percentChange).toBe(33.3333333333);
    expect(between(71.1, 72.3).percentChange).toBe(1.68776371308);
    expect(between(3, 3.9).percentChange).toBe(30);
  });

  it.each([['%'], ['% of GDP'], ['percent'], ['percentage of births']])(
    'leaves the percentage of a percentage out: unit %s',
    (unit) => {
      const column = { unit, valueType: 'number' as const };
      expect(between(40, 60, column)).toEqual({
        change: 20,
        percentChangeOmitted: 'percentage_unit',
      });
      expect(changeUnitOf(column)).toBe('percentage points');
    },
  );

  it('knows a percentage by its short unit when the unit says something else', () => {
    const column = { shortUnit: '%', unit: 'share of electricity', valueType: 'number' as const };
    expect(between(0.5, 9.25, column)).toEqual({
      change: 8.75,
      percentChangeOmitted: 'percentage_unit',
    });
    expect(changeUnitOf(column)).toBe('percentage points');
  });

  it.each([
    [{ unit: 'deaths per 100,000 live births' }],
    [{ shortUnit: '%', unit: 'deaths per 100 live births' }],
    [{ shortUnit: '%', unit: 'subscriptions per 100 people' }],
    [{ unit: 'index (100% = 2015)' }],
    [{ shortUnit: '$', unit: 'international-$ in 2011 prices' }],
    [{}],
  ])('takes %j for an ordinary unit', (column) => {
    expect(between(50, 60, column)).toEqual({ change: 10, percentChange: 20 });
    expect(changeUnitOf({ ...column, valueType: 'number' })).toBeUndefined();
  });

  it('gives no percentage from zero', () => {
    expect(between(0, 5)).toEqual({ change: 5, percentChangeOmitted: 'zero_base' });
    expect(between(0, 0)).toEqual({ change: 0, percentChangeOmitted: 'zero_base' });
  });

  it('gives no percentage from below zero', () => {
    expect(between(-4, 2)).toEqual({ change: 6, percentChangeOmitted: 'negative_base' });
  });

  it('gives neither for text', () => {
    expect(between('Autocracy', 'Democracy')).toEqual({ percentChangeOmitted: 'not_numeric' });
    expect(changeUnitOf({ unit: '%', valueType: 'text' })).toBeUndefined();
  });

  it('gives neither for one time, whatever the value', () => {
    for (const value of [5, 0, -5]) {
      const only = { time: '2023', value };
      expect(measureChange(years, only, only)).toEqual({ percentChangeOmitted: 'single_time' });
    }
    const only = { time: '2023', value: 5 };
    expect(measureChange({ unit: '%' }, only, only)).toEqual({
      percentChangeOmitted: 'single_time',
    });
  });
});

describe('measureChanges', () => {
  const table = buildTable(
    [numberColumn('life', years), textColumn('regime')],
    [
      ['Chad', '1990', null, 'Autocracy'],
      ['Chad', '2000', 48, null],
      ['Chad', '2010', 51, null],
      ['Chad', '2020', 54, 'Anocracy'],
      ['Peru', '2010', 73, null],
      ['Tuvalu', '1990', 62, null],
    ],
  );
  const measure = (entities: number[], start: string, end: string) => {
    const at = (year: string) => table.timeAxis.periods.findIndex(({ label }) => label === year);
    const range = { end: at(end) + 1, start: at(start) };
    return measureChanges(table, table.columns, entities, range);
  };

  it('runs from each entity’s own first value to its last, in each column', () => {
    const [life, regime] = measure([0, 1, 2], '1990', '2020');
    expect(life?.column.name).toBe('life');
    expect(life?.results).toMatchObject([
      {
        change: 6,
        end: { time: '2020', value: 54 },
        entity: 0,
        percentChange: 12.5,
        start: { time: '2000', value: 48 },
      },
      {
        end: { time: '2010', value: 73 },
        entity: 1,
        percentChangeOmitted: 'single_time',
        start: { time: '2010', value: 73 },
      },
      { end: { time: '1990', value: 62 }, entity: 2, start: { time: '1990', value: 62 } },
    ]);
    // Neither of the others has a label at any time.
    expect(regime?.results).toMatchObject([
      {
        end: { time: '2020', value: 'Anocracy' },
        entity: 0,
        percentChangeOmitted: 'not_numeric',
        start: { time: '1990', value: 'Autocracy' },
      },
    ]);
  });

  it('stays inside the period and leaves out who has no value there', () => {
    const [life, regime] = measure([0, 2], '2000', '2010');
    expect(life?.results).toMatchObject([
      { change: 3, end: { time: '2010' }, entity: 0, percentChange: 6.25, start: { time: '2000' } },
    ]);
    expect(regime?.results).toEqual([]);
  });
});

describe('originalTimeColumn', () => {
  const label = textColumn('gdp__in_2020__original_year', { role: 'label' });
  const { columns } = buildTable(
    [numberColumn('gdp__in_2020'), numberColumn('gdp'), label, textColumn('x__original_year')],
    [],
  );
  const [pinned, plain, , lookalike] = columns;

  it('finds the label that dates a pinned column’s values', () => {
    expect(pinned && originalTimeColumn(pinned, columns)?.name).toBe('gdp__in_2020__original_year');
  });

  it('finds none for any other column', () => {
    expect(plain && originalTimeColumn(plain, columns)).toBeUndefined();
    expect(lookalike && originalTimeColumn(lookalike, columns)).toBeUndefined();
    // A column that has values of its own dates nothing.
    const [x] = buildTable([numberColumn('x')], []).columns;
    expect(x && originalTimeColumn(x, columns)).toBeUndefined();
  });
});

describe('comparePeriods', () => {
  /** Compares every entity over every column and time of a table. */
  function compare(names: readonly string[], rows: readonly LiteralRow[]) {
    const table = buildTable(
      names.map((name) => numberColumn(name)),
      rows,
    );
    const times = everyTime(table);
    const changes = measureChanges(table, table.columns, [...table.entities.keys()], times);
    return comparePeriods(table, changes, times);
  }

  it('has nothing to add when every change runs over one period', () => {
    const rows: LiteralRow[] = [
      ['A', '2000', 1],
      ['A', '2020', 2],
      ['B', '2000', 1],
      ['B', '2010', 5],
      ['B', '2020', 2],
    ];
    expect(compare(['v'], rows)).toEqual({ kind: 'same' });
    expect(compare(['v'], rows.slice(0, 2))).toEqual({ kind: 'same' });
    expect(compare(['v'], [])).toEqual({ kind: 'same' });
  });

  it('finds the widest period in which every entity starts and ends', () => {
    expect(
      compare(
        ['v'],
        [
          ['A', '1950', 1],
          ['A', '1990', 1],
          ['A', '2000', 1],
          ['A', '2010', 1],
          ['A', '2020', 1],
          ['B', '1980', 1],
          ['B', '1990', 1],
          ['B', '2010', 1],
          ['B', '2022', 1],
        ],
      ),
    ).toEqual({ from: '1990', kind: 'shared', to: '2010' });
  });

  it('needs a value in every column, not only in every entity', () => {
    expect(
      compare(
        ['v', 'w'],
        [
          ['A', '1950', 1, null],
          ['A', '1960', 1, 1],
          ['A', '1970', 1, 1],
          ['A', '1980', null, 1],
        ],
      ),
    ).toEqual({ from: '1960', kind: 'shared', to: '1970' });
  });

  it('gives one time when only one is shared', () => {
    expect(
      compare(
        ['v'],
        [
          ['A', '2000', 1],
          ['A', '2010', 1],
          ['B', '2010', 1],
          ['B', '2020', 1],
        ],
      ),
    ).toEqual({ from: '2010', kind: 'shared', to: '2010' });
  });

  it('names an entity without a value in one of the columns, and counts the others', () => {
    expect(
      compare(
        ['v', 'w'],
        [
          ['A', '2000', 1, 1],
          ['A', '2010', 1, 1],
          ['B', '2000', 1, null],
          ['B', '2005', 1, null],
          ['C', '2000', null, 1],
        ],
      ),
    ).toEqual({
      kind: 'none',
      reason: { count: 2, kind: 'missing', series: { column: 'v', entity: 'C' } },
    });
  });

  it('leaves out a column that none of the entities has a value in', () => {
    expect(
      compare(
        ['v', 'empty'],
        [
          ['A', '2000', 1, null],
          ['A', '2020', 1, null],
          ['B', '2000', 1, null],
          ['B', '2020', 1, null],
          ['C', '2000', 1, null],
          ['C', '2020', 1, null],
          ['C', '2023', 1, null],
        ],
      ),
    ).toEqual({ from: '2000', kind: 'shared', to: '2020' });
  });

  it('says so when no row has a value in two of the columns', () => {
    expect(
      compare(
        ['v', 'w', 'empty'],
        [
          ['A', '2000', 1, null, null],
          ['A', '2010', null, 1, null],
          ['B', '2000', 1, null, null],
          ['B', '2005', 1, null, null],
        ],
      ),
    ).toEqual({ kind: 'none', reason: { kind: 'separate_columns' } });
  });

  it('names the one that ends before another starts', () => {
    expect(
      compare(
        ['v'],
        [
          ['A', '1950', 1],
          ['A', '2000', 1],
          ['B', '1950', 1],
          ['B', '1960', 1],
          ['C', '1990', 1],
          ['C', '2020', 1],
        ],
      ),
    ).toEqual({
      kind: 'none',
      reason: {
        earlier: { column: 'v', end: '1960', entity: 'B' },
        kind: 'apart',
        later: { column: 'v', entity: 'C', start: '1990' },
      },
    });
  });

  it('names two that cover the same years and never the same one', () => {
    expect(
      compare(
        ['v'],
        [
          ['A', '2000', 1],
          ['A', '2004', 1],
          ['B', '2002', 1],
          ['B', '2006', 1],
        ],
      ),
    ).toEqual({
      kind: 'none',
      reason: {
        kind: 'interleaved',
        other: { column: 'v', entity: 'A' },
        series: { column: 'v', entity: 'B' },
      },
    });
  });

  it('names the one that breaks it when every two of them do share a time', () => {
    expect(
      compare(
        ['v'],
        [
          ['A', '2000', 1],
          ['A', '2004', 1],
          ['B', '2000', 1],
          ['B', '2008', 1],
          ['C', '2004', 1],
          ['C', '2008', 1],
        ],
      ),
    ).toEqual({
      kind: 'none',
      reason: { kind: 'interleaved', series: { column: 'v', entity: 'C' } },
    });
  });

  it('does not let an entity with nothing in the period stand in the way', () => {
    const table = buildTable(
      [numberColumn('v')],
      [
        ['A', '2000', 1],
        ['A', '2010', 1],
        ['A', '2020', 1],
        ['B', '2010', 1],
        ['B', '2020', 1],
        ['C', '1900', 1],
      ],
    );
    // From 2000 on, which leaves C's only value out.
    const times = { end: 4, start: 1 };
    const changes = measureChanges(table, table.columns, [0, 1, 2], times);
    expect(comparePeriods(table, changes, times)).toEqual({
      from: '2010',
      kind: 'shared',
      to: '2020',
    });
  });
});
