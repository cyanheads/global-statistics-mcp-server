/**
 * @fileoverview Tests for measuring change: every case of the change table, decimal subtraction, and
 * the period that several changes share.
 * @module tests/services/owid/change.test
 */

import { describe, expect, it } from 'vitest';
import {
  changesToCompare,
  changeUnitOf,
  comparePeriods,
  type EntityChange,
  measureChange,
  measureChanges,
  observedPartner,
  originalTimeColumn,
  sameUnit,
} from '@/services/owid/change.js';
import type { ColumnSpec, DataTable, TableColumn } from '@/services/owid/data-table.js';
import {
  buildTable,
  type LiteralRow,
  numberColumn,
  textColumn,
} from '../../helpers/build-table.js';

const years = { unit: 'years' };

/** The change between two values that are 23 years apart, the only ones there are. */
function between(start: number | string, end: number | string, details: object = years) {
  const isText = typeof start === 'string' || typeof end === 'string';
  const table = buildTable(
    [isText ? textColumn('x', details) : numberColumn('x', details)],
    [
      ['Chad', '2000', start],
      ['Chad', '2023', end],
    ],
  );
  const series = { column: table.columns[0] as TableColumn, entity: 0, table };
  return measureChange(series, { time: '2000', value: start }, { time: '2023', value: end });
}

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

  it.each([['°C'], ['°F'], ['degrees Celsius']])(
    'leaves the percentage of a temperature out: unit %s',
    (unit) => {
      expect(between(0.5, 2, { unit })).toEqual({
        change: 1.5,
        percentChangeOmitted: 'no_true_zero',
      });
    },
  );

  it('gives the percentage of a warming that something caused, which can be none', () => {
    const title = 'Change in global mean surface temperature caused by methane emissions';
    expect(between(0.5, 2, { title, unit: '°C' })).toEqual({ change: 1.5, percentChange: 300 });
  });

  it.each([['Temperature anomaly'], ['Annual average'], ['Global warming since 1850']])(
    'gives none for a temperature by the title %s',
    (title) => {
      expect(between(0.5, 2, { title, unit: '°C' }).percentChangeOmitted).toBe('no_true_zero');
    },
  );

  it.each([['K'], ['kg per °C'], ['centimeters']])('gives one in %s', (unit) => {
    expect(between(50, 60, { unit })).toEqual({ change: 10, percentChange: 20 });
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
    for (const unit of ['years', '%']) {
      for (const value of [5, 0, -5]) {
        const table = buildTable([numberColumn('x', { unit })], [['Chad', '2023', value]]);
        const series = { column: table.columns[0] as TableColumn, entity: 0, table };
        const only = { time: '2023', value };
        expect(measureChange(series, only, only)).toEqual({ percentChangeOmitted: 'single_time' });
      }
    }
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

describe('the percentage of a measure that goes below zero', () => {
  /** The change in Chad from 2000 to 2020, where each row is a place, a year and a value. */
  function chadChange(rows: readonly LiteralRow[], details: object = { unit: 'tonnes' }) {
    const table = buildTable([numberColumn('x', details)], rows);
    const at = (year: string) => table.timeAxis.periods.findIndex(({ label }) => label === year);
    const chad = table.entities.findIndex(({ name }) => name === 'Chad');
    const range = { end: at('2020') + 1, start: at('2000') };
    const [result] = measureChanges(table, table.columns, [chad], range)[0]?.results ?? [];
    const { end: _, entity: __, start: ___, times: ____, ...change } = result as EntityChange;
    return change;
  }
  const chad = (year: string, value: number): LiteralRow => ['Chad', year, value];

  it.each([
    ['before the period', '1990'],
    ['inside it', '2010'],
    ['after it', '2030'],
  ])('is left out when a value %s is as far below zero as the start is above it', (_, year) => {
    const rows = [chad('2000', 4), chad('2020', 6)];
    expect(chadChange([...rows, chad(year, -4)])).toEqual({
      change: 2,
      percentChangeOmitted: 'crosses_zero',
    });
    expect(chadChange([...rows, chad(year, -9)]).percentChangeOmitted).toBe('crosses_zero');
    // The start is above the depth, however little.
    expect(chadChange([...rows, chad(year, -3.9)])).toEqual({ change: 2, percentChange: 50 });
  });

  it('is given from a start above the depth, even to an end below zero', () => {
    expect(chadChange([chad('2000', 10), chad('2020', -5)])).toEqual({
      change: -15,
      percentChange: -150,
    });
    expect(chadChange([chad('2000', 10), chad('2020', -10)])).toEqual({
      change: -20,
      percentChangeOmitted: 'crosses_zero',
    });
  });

  it('goes by the values of that entity and no other', () => {
    const rows = [chad('2000', 4), chad('2020', 6), ['Peru', '2000', -900]] as const;
    expect(chadChange(rows)).toEqual({ change: 2, percentChange: 50 });
  });

  it.each([
    ['zero_base', 0, 'tonnes'],
    ['negative_base', -1, 'tonnes'],
    ['percentage_unit', 4, '%'],
    ['no_true_zero', 4, '°C'],
  ])('is left out for %s before it is for that', (reason, start, unit) => {
    const rows = [chad('1990', -50), chad('2000', start), chad('2020', 6)];
    expect(chadChange(rows, { unit })).toEqual({ change: 6 - start, percentChangeOmitted: reason });
  });

  it('is left out for one time and for text before it is for that', () => {
    expect(chadChange([chad('1990', -50), chad('2000', 4), chad('2020', Number.NaN)])).toEqual({
      percentChangeOmitted: 'single_time',
    });
    const table = buildTable(
      [textColumn('regime')],
      [
        ['Chad', '2000', '-4'],
        ['Chad', '2020', '3'],
      ],
    );
    const [regime] = measureChanges(table, table.columns, [0], everyTime(table));
    expect(regime?.results[0]).toMatchObject({ percentChangeOmitted: 'not_numeric' });
  });

  describe('in a score, which has no unit', () => {
    it.each([
      ['far above zero', 4, 2],
      ['at zero', 0, 6],
      ['below zero', -1, 7],
    ])('is left out for everyone, from a start %s', (_, start, change) => {
      const rows = [chad('2000', start), chad('2020', 6), ['Peru', '1990', -0.1]] as const;
      for (const details of [{}, { unit: ' ' }]) {
        expect(chadChange(rows, details)).toEqual({ change, percentChangeOmitted: 'no_true_zero' });
      }
    });

    it('is given when nothing in the column is below zero, as in a price index', () => {
      const rows = [chad('2000', 4), chad('2020', 6), ['Peru', '1990', 0]] as const;
      expect(chadChange(rows, {})).toEqual({ change: 2, percentChange: 50 });
    });

    it('is not one with a short unit alone', () => {
      const rows = [chad('2000', 4), chad('2020', 6), ['Peru', '1990', -50]] as const;
      expect(chadChange(rows, { shortUnit: 't' })).toEqual({ change: 2, percentChange: 50 });
    });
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

describe('sameUnit', () => {
  it('matches equal units, and falls back to shortUnit only when unit is absent', () => {
    expect(sameUnit({ unit: '%' }, { unit: '%' })).toBe(true);
    expect(sameUnit({ shortUnit: '%', unit: 'percent' }, { unit: 'percent' })).toBe(true);
    expect(sameUnit({ unit: 'people' }, { unit: 'years' })).toBe(false);
    expect(sameUnit({ unit: '%' }, { shortUnit: '%' })).toBe(false);
    expect(sameUnit({ shortUnit: '%' }, { shortUnit: '%' })).toBe(true);
    expect(sameUnit({ shortUnit: '%' }, {})).toBe(false);
    expect(sameUnit({}, {})).toBe(true);
  });
});

describe('observedPartner', () => {
  const people = { title: 'Population', unit: 'people' };
  const projected = numberColumn('population_medium__projected', { ...people, role: 'projection' });
  /** The name of the column that the first of these continues. */
  const partnerOf = (...specs: ColumnSpec[]) => {
    const { columns } = buildTable(specs, []);
    return observedPartner(columns[0] as TableColumn, columns)?.name;
  };

  it('finds the one observed column of its title and unit, whatever the names', () => {
    const others = [
      numberColumn('births', { title: 'Births', unit: 'births' }),
      numberColumn('density', { title: 'Population', unit: 'people per km²' }),
      numberColumn('long_run', { title: 'Population, long run', unit: 'people' }),
      textColumn('kind', people),
    ];
    expect(partnerOf(projected, ...others, numberColumn('estimates', people))).toBe('estimates');
    expect(partnerOf(projected, ...others)).toBeUndefined();
  });

  it('finds it for every variant of one projection', () => {
    const low = numberColumn('population_low__projected', { ...people, role: 'projection' });
    const estimates = numberColumn('estimates', people);
    expect(partnerOf(low, projected, estimates)).toBe('estimates');
    expect(partnerOf(projected, low, estimates)).toBe('estimates');
  });

  it('finds none when two columns could be it', () => {
    const [un, hyde] = [numberColumn('un', people), numberColumn('hyde', people)];
    expect(partnerOf(projected, un, hyde)).toBeUndefined();
  });

  it('finds none when either repeats its values at times they are not from', () => {
    const pinned = numberColumn('population__in_2020', people);
    const label = (name: string) => textColumn(`${name}__original_year`, { role: 'label' });
    expect(partnerOf(projected, pinned, label('population__in_2020'))).toBeUndefined();
    const estimates = numberColumn('estimates', people);
    expect(partnerOf(projected, estimates, label(projected.name))).toBeUndefined();
    // One pinned column beside an ordinary one is still a second that could be it.
    expect(partnerOf(projected, pinned, label('population__in_2020'), estimates)).toBeUndefined();
  });

  it('finds none for an observed column or a projection in words', () => {
    const estimates = numberColumn('estimates', people);
    expect(partnerOf(estimates, projected, numberColumn('others', people))).toBeUndefined();
    const inWords = textColumn('status__projected', { ...people, role: 'projection' });
    expect(partnerOf(inWords, estimates)).toBeUndefined();
  });

  it('goes by the short units when neither column has a unit', () => {
    const share = (name: string, details: object) => numberColumn(name, { title: 'x', ...details });
    const ahead = share('x__projected', { role: 'projection', shortUnit: '%' });
    expect(partnerOf(ahead, share('x', { shortUnit: '%' }))).toBe('x');
    expect(partnerOf(ahead, share('x', {}))).toBeUndefined();
    const plain = share('x__projected', { role: 'projection' });
    expect(partnerOf(plain, share('x', {}))).toBe('x');
  });
});

describe('a change that starts in the observed column', () => {
  const cows = { title: 'Cows', unit: 'cows' };
  const counted = numberColumn('counted', cows);
  const expected = numberColumn('expected__projected', { ...cows, role: 'projection' });
  const goats = numberColumn('goats');

  /** Measures every entity in every column over the whole table, and compares the periods. */
  function compare(columns: readonly ColumnSpec[], rows: readonly LiteralRow[]) {
    const table = buildTable(columns, rows);
    const times = everyTime(table);
    const entities = [...table.entities.keys()];
    const options = { startsInObserved: true };
    const changes = measureChanges(table, table.columns, entities, times, options);
    return {
      changes: changes.flatMap(({ column, results }) =>
        results.map(({ end, entity, start }) => [
          ...[table.entities[entity]?.name, column.name],
          `${start.time}${start.column ? ` (${start.column})` : ''} to ${end.time}`,
        ]),
      ),
      comparison: comparePeriods(table, changesToCompare(changes), times),
    };
  }

  it('is one period with the observed one, whose own change stays as it is', () => {
    const rows: LiteralRow[] = [
      ['Chad', '2000', 1, null],
      ['Chad', '2020', 2, null],
      ['Chad', '2030', null, 3],
      ['Chad', '2050', null, 4],
    ];
    expect(compare([counted, expected], rows)).toEqual({
      changes: [
        ['Chad', 'counted', '2000 to 2020'],
        ['Chad', 'expected__projected', '2000 (counted) to 2050'],
      ],
      comparison: { kind: 'same' },
    });
  });

  it('is measured for nobody without a projection to end at', () => {
    const rows: LiteralRow[] = [
      ['Chad', '2000', 1, null],
      ['Chad', '2030', null, 3],
      ['Peru', '2000', 1, null],
      ['Peru', '2020', 2, null],
    ];
    expect(compare([counted, expected], rows).changes).toEqual([
      ['Chad', 'counted', '2000 to 2000'],
      ['Peru', 'counted', '2000 to 2020'],
      ['Chad', 'expected__projected', '2000 (counted) to 2030'],
    ]);
  });

  it('ends a shared period at a time when each entity has a projection', () => {
    const rows: LiteralRow[] = [
      ['Chad', '2000', 1, null],
      ['Chad', '2010', 1, null],
      ['Chad', '2020', 1, null],
      ['Chad', '2030', null, 3],
      ['Chad', '2050', null, 3],
      ['Peru', '2010', 1, null],
      ['Peru', '2020', 1, null],
      ['Peru', '2030', null, 2],
      ['Peru', '2040', null, 2],
    ];
    expect(compare([counted, expected], rows).comparison).toEqual({
      from: '2010',
      kind: 'shared',
      to: '2030',
    });
  });

  it('shares no period when the projections of two entities never meet', () => {
    const rows: LiteralRow[] = [
      ['Chad', '2000', 1, null],
      ['Chad', '2030', null, 3],
      ['Peru', '2000', 1, null],
      ['Peru', '2040', null, 2],
    ];
    expect(compare([counted, expected], rows).comparison).toEqual({
      kind: 'none',
      reason: { kind: 'no_shared_end' },
    });
  });

  it('shares none with a column that has no values among the projections', () => {
    const rows: LiteralRow[] = [
      ['Chad', '2000', 1, null, 7],
      ['Chad', '2020', 2, null, 8],
      ['Chad', '2030', null, 3, null],
    ];
    expect(compare([counted, expected, goats], rows).comparison).toEqual({
      kind: 'none',
      reason: { kind: 'no_shared_end' },
    });
    const longer: LiteralRow[] = [...rows, ['Chad', '2040', null, 4, 9]];
    expect(compare([counted, expected, goats], longer).comparison).toEqual({ kind: 'same' });
  });

  it('names an entity that has no projection at all', () => {
    const rows: LiteralRow[] = [
      ['Chad', '2000', 1, null, 7],
      ['Chad', '2030', null, 3, 7],
      ['Peru', '2000', 1, null, 7],
      ['Peru', '2020', 1, null, 7],
    ];
    expect(compare([counted, expected, goats], rows).comparison).toEqual({
      kind: 'none',
      reason: {
        count: 1,
        kind: 'missing',
        series: { column: 'expected__projected', entity: 'Peru' },
      },
    });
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
