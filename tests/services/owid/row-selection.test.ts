/**
 * @fileoverview Tests for picking a table's rows: which count, their order and pages, the latest row
 * of each entity, and the times outside a period that have a value.
 * @module tests/services/owid/row-selection.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DataTable } from '@/services/owid/data-table.js';
import {
  pageRows,
  type RowSelection,
  rowsInRange,
  type ValueTimes,
  valuesLeftOut,
  valueTimes,
} from '@/services/owid/row-selection.js';
import { buildTable, numberColumn, textColumn } from '../../helpers/build-table.js';

const table = buildTable(
  [
    numberColumn('births'),
    textColumn('regime'),
    numberColumn('births__projected', { role: 'projection' }),
    textColumn('region', { role: 'label' }),
  ],
  [
    ['Chad', '1990', 40, null, null, 'Africa'],
    ['Chad', '2000', null, null, null, 'Africa'],
    ['Chad', '2010', 44, 'Autocracy', null, 'Africa'],
    ['Chad', '2020', null, 'Autocracy', null, 'Africa'],
    ['Chad', '2030', null, null, 38, 'Africa'],
    ['Peru', '2010', 0, null, null, 'South America'],
    ['Peru', '2030', null, null, 17, 'South America'],
    ['Tuvalu', '2030', null, null, 20, 'Oceania'],
    ['Zambia', '1990', null, null, null, 'Africa'],
  ],
);
const byName = (...names: string[]) => table.columns.filter(({ name }) => names.includes(name));
const values = byName('births', 'regime', 'births__projected');

/** Every period of the table, or those from one year to another. */
function period(from = '1990', to = '2030') {
  const labels = table.timeAxis.periods.map(({ label }) => label);
  return { end: labels.indexOf(to) + 1, start: labels.indexOf(from) };
}

const selection = (fields: Partial<RowSelection> = {}): RowSelection => ({
  columns: values,
  latestOnly: false,
  times: period(),
  ...fields,
});

/** Rows as `entity year`. */
const named = ({ entities, rowEntity, rowTime, timeAxis }: DataTable, rows: readonly number[]) =>
  rows.map(
    (row) =>
      `${entities[rowEntity[row] ?? -1]?.name} ${timeAxis.periods[rowTime[row] ?? -1]?.label}`,
  );

/** The whole selection on one page. */
const select = (fields?: Partial<RowSelection>) =>
  named(table, pageRows(table, selection(fields), { limit: 100, offset: 0 }).rows);

describe('the rows of a selection', () => {
  it('are those with a value, by entity and then time', () => {
    expect(select()).toEqual([
      ...['Chad 1990', 'Chad 2010', 'Chad 2020', 'Chad 2030'],
      ...['Peru 2010', 'Peru 2030', 'Tuvalu 2030'],
    ]);
  });

  it('are only those with a value in the chosen columns, where 0 is one', () => {
    expect(select({ columns: byName('births') })).toEqual(['Chad 1990', 'Chad 2010', 'Peru 2010']);
    expect(select({ columns: byName('regime') })).toEqual(['Chad 2010', 'Chad 2020']);
    expect(select({ columns: [] })).toEqual([]);
  });

  it('are only those of the chosen entities', () => {
    expect(select({ entities: [1, 2] })).toEqual(['Peru 2010', 'Peru 2030', 'Tuvalu 2030']);
    expect(select({ entities: [3] })).toEqual([]);
  });

  it('include both ends of the period and nothing outside', () => {
    expect(select({ times: period('2010', '2020') })).toEqual([
      'Chad 2010',
      'Chad 2020',
      'Peru 2010',
    ]);
    expect(select({ times: { end: 2, start: 2 } })).toEqual([]);
  });
});

describe('the latest row of each entity', () => {
  it('is the last with an observation, though projections come later', () => {
    expect(select({ latestOnly: true })).toEqual(['Chad 2020', 'Peru 2010', 'Tuvalu 2030']);
  });

  it('is the last inside the period', () => {
    expect(select({ latestOnly: true, times: period('1990', '2010') })).toEqual([
      'Chad 2010',
      'Peru 2010',
    ]);
  });

  it('is the last projection when only projections are in the period or chosen', () => {
    expect(select({ latestOnly: true, times: period('2030', '2030') })).toEqual([
      ...['Chad 2030', 'Peru 2030', 'Tuvalu 2030'],
    ]);
    expect(select({ columns: byName('births__projected'), latestOnly: true })).toEqual([
      ...['Chad 2030', 'Peru 2030', 'Tuvalu 2030'],
    ]);
  });
});

describe('the values that the latest rows leave out', () => {
  const leftOut = (fields: Partial<RowSelection> = {}, from: DataTable = table) => {
    const latest = selection({ latestOnly: true, ...fields });
    const { rows } = pageRows(from, latest, { limit: 100, offset: 0 });
    return valuesLeftOut(from, latest, rows);
  };

  it('are earlier ones in a column that has none in the row, with the last of their times', () => {
    // Peru never has a regime, and nobody's projection is an observed value.
    expect(leftOut()).toEqual([{ last: '2010', name: 'births', rowCount: 1 }]);
  });

  it('are only those in the period and in the chosen columns', () => {
    expect(leftOut({ times: period('2020') })).toEqual([]);
    expect(leftOut({ times: period('1990', '2010') })).toEqual([]);
    expect(leftOut({ columns: byName('births') })).toEqual([]);
  });

  it('are counted by row, the column that is missing from the most rows first', () => {
    const uneven = buildTable(
      [numberColumn('a'), numberColumn('b'), textColumn('c'), numberColumn('d')],
      [
        ['Chad', '1990', 1, null, null, null],
        ['Chad', '2000', null, 0, 'x', null],
        ['Chad', '2010', null, null, null, 9],
        ['Peru', '1980', null, 2, null, null],
        ['Peru', '2005', null, 3, null, null],
        ['Peru', '2010', null, null, null, 9],
        ['Togo', '2010', 5, 5, 'y', 5],
      ],
    );
    expect(leftOut({ columns: uneven.columns, times: { end: 5, start: 0 } }, uneven)).toEqual([
      { last: '2005', name: 'b', rowCount: 2 },
      { last: '1990', name: 'a', rowCount: 1 },
      { last: '2000', name: 'c', rowCount: 1 },
    ]);
  });
});

describe('a page', () => {
  it('counts the whole selection and gives its own part', () => {
    const page = (limit: number, offset: number) => {
      const { rows, total } = pageRows(table, selection(), { limit, offset });
      return { rows: named(table, rows), total };
    };
    expect(page(2, 0)).toEqual({ rows: ['Chad 1990', 'Chad 2010'], total: 7 });
    expect(page(2, 6)).toEqual({ rows: ['Tuvalu 2030'], total: 7 });
    expect(page(2, 7)).toEqual({ rows: [], total: 7 });
    expect(page(2, 700)).toEqual({ rows: [], total: 7 });
  });

  it('together with the others holds every row once, whatever the size', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            entity: fc.constantFrom('A', 'B', 'C', 'D'),
            value: fc.option(fc.integer({ max: 9, min: 0 })),
            year: fc.integer({ max: 2010, min: 2000 }),
          }),
          { maxLength: 40, selector: ({ entity, year }) => `${entity} ${year}` },
        ),
        fc.integer({ max: 9, min: 1 }),
        (cells, limit) => {
          const random = buildTable(
            [numberColumn('v')],
            cells.map(({ entity, value, year }) => [entity, String(year), value] as const),
          );
          const everything: RowSelection = {
            columns: random.columns,
            latestOnly: false,
            times: { end: random.timeAxis.periods.length, start: 0 },
          };
          const read: string[] = [];
          for (let offset = 0; offset < 50; offset += limit) {
            read.push(...named(random, pageRows(random, everything, { limit, offset }).rows));
          }
          const expected = cells
            .filter(({ value }) => value !== null)
            .map(({ entity, year }) => `${entity} ${year}`)
            .sort();
          expect(read).toEqual(expected);
        },
      ),
    );
  });
});

describe('rowsInRange', () => {
  it('finds an entity’s rows, and an empty place when it has none', () => {
    expect(rowsInRange(table, 0, period('2000', '2020'))).toEqual({ end: 4, start: 1 });
    expect(rowsInRange(table, 1, period())).toEqual({ end: 7, start: 5 });
    // Peru has no row for 2020, so its place is between 2010 and 2030.
    expect(rowsInRange(table, 1, period('2020', '2020'))).toEqual({ end: 6, start: 6 });
    expect(rowsInRange(table, 3, period('2020', '2030'))).toEqual({ end: 9, start: 9 });
  });
});

describe('valueTimes', () => {
  const times = (
    from: string,
    to: string,
    fields: Partial<RowSelection> = {},
  ): ValueTimes | undefined => valueTimes(table, selection({ times: period(from, to), ...fields }));

  it('names the nearest times on both sides of a gap', () => {
    expect(times('2000', '2000', { entities: [0] })).toEqual({
      first: '1990',
      last: '2030',
      nearestAfter: '2010',
      nearestBefore: '1990',
    });
  });

  it('leaves out a side where nothing has a value', () => {
    expect(times('1990', '2000', { entities: [1] })).toEqual({
      first: '2010',
      last: '2030',
      nearestAfter: '2010',
    });
    expect(times('2020', '2030', { columns: byName('births'), entities: [1] })).toEqual({
      first: '2010',
      last: '2010',
      nearestBefore: '2010',
    });
  });

  it('takes the nearest of all the chosen entities', () => {
    const places = buildTable(
      [numberColumn('v')],
      [
        ['A', '1950', 1],
        ['A', '2020', 1],
        ['B', '1970', 1],
        ['B', '2010', 1],
        ['C', '1990', null],
      ],
    );
    const at1990 = { end: 3, start: 2 };
    expect(valueTimes(places, { columns: places.columns, times: at1990 })).toEqual({
      first: '1950',
      last: '2020',
      nearestAfter: '2010',
      nearestBefore: '1970',
    });
  });

  it('looks only at the chosen columns, and says nothing when they hold no value', () => {
    expect(times('2000', '2000', { columns: byName('regime'), entities: [0] })).toEqual({
      first: '2010',
      last: '2020',
      nearestAfter: '2010',
    });
    expect(times('1990', '2030', { entities: [3] })).toBeUndefined();
    expect(times('1990', '2030', { columns: [] })).toBeUndefined();
  });
});
