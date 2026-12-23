/**
 * @fileoverview Tests for what a staged table holds: every value as the dataset has it, missing ones
 * as NULL, and the columns that describe the entity and the time.
 * @module tests/integration/staged-rows.int.test
 */

import { describe, expect, it } from 'vitest';
import type { TimeKind } from '@/services/owid/periods.js';
import { buildTable, numberColumn, textColumn } from '../helpers/build-table.js';
import { type Caller, openCanvas, type StageChoice } from '../helpers/sql-canvas.js';
import { failOnUnhandledRejections } from '../helpers/virtual-time.js';

failOnUnhandledRejections();

const anyone = (): Caller => openCanvas().caller();

/** The type SQL gives each column of a table, in order. */
async function typesOf(caller: Caller, table: string): Promise<unknown[][]> {
  const { columns } = await caller.query(`SELECT * FROM ${table} LIMIT 1`);
  const types = columns.map((column) => `any_value(typeof(${column})) AS ${column}`);
  const [row = {}] = await caller.rows(`SELECT ${types.join(', ')} FROM ${table}`);
  return Object.entries(row);
}

describe('values', () => {
  it('come out as they went in, and a missing one as NULL and never 0', async () => {
    const caller = anyone();
    const table = buildTable(
      [numberColumn('rate'), numberColumn('people'), textColumn('status')],
      [
        ['France', '2000', 0.1, 0, 'Free'],
        ['France', '2001', -12.5, null, null],
        ['Kenya', '2000', null, 8_021_407_196, 'NULL'],
        ['Kenya', '2001', 1e300, 5e-324, '1e5'],
      ],
    );
    const { name } = await caller.stage(table);
    expect(await caller.rows(`SELECT entity, year, rate, people, status FROM ${name}`)).toEqual([
      { entity: 'France', people: 0, rate: 0.1, status: 'Free', year: 2000 },
      { entity: 'France', people: null, rate: -12.5, status: null, year: 2001 },
      { entity: 'Kenya', people: 8_021_407_196, rate: null, status: 'NULL', year: 2000 },
      { entity: 'Kenya', people: 5e-324, rate: 1e300, status: '1e5', year: 2001 },
    ]);
    // An average counts the values there are.
    expect(await caller.rows(`SELECT count(rate) n, avg(people) mean FROM ${name}`)).toEqual([
      { mean: 8_021_407_196 / 3, n: '3' },
    ]);
  });

  it('of text keep quotes, line breaks and every script', async () => {
    const caller = anyone();
    const texts = [
      `it's "so"`,
      'one\ntwo\ttabs',
      'Côte d’Ivoire',
      '日本 😀',
      `'); DROP TABLE x --`,
    ];
    const rows = texts.map((text, index) => [text, `${2000 + index}`, text] as const);
    const { name } = await caller.stage(buildTable([textColumn('note')], rows));
    expect(await caller.rows(`SELECT entity, note FROM ${name} ORDER BY year`)).toEqual(
      texts.map((text) => ({ entity: text, note: text })),
    );
  });

  it('are typed by the column and not by what is in it', async () => {
    const caller = anyone();
    const table = buildTable(
      [numberColumn('whole'), textColumn('digits'), numberColumn('blank'), textColumn('empty')],
      [
        ['France', '2000', 1, '10', null, null],
        ['France', '2001', 2, '9', null, null],
      ],
    );
    const { name } = await caller.stage(table);
    expect(await typesOf(caller, name)).toEqual([
      ['entity', 'VARCHAR'],
      ['code', 'VARCHAR'],
      ['kind', 'VARCHAR'],
      ['is_former', 'BOOLEAN'],
      ['time', 'VARCHAR'],
      ['year', 'INTEGER'],
      ['whole', 'DOUBLE'],
      ['digits', 'VARCHAR'],
      ['blank', 'DOUBLE'],
      ['empty', 'VARCHAR'],
    ]);
    expect(
      await caller.rows(
        `SELECT max(digits) top, count(blank) blanks, count(empty) empties, sum(blank) total FROM ${name}`,
      ),
    ).toEqual([{ blanks: '0', empties: '0', top: '9', total: null }]);
  });

  it('that pass what a JSON number holds come out as text', async () => {
    const caller = anyone();
    const { name } = await caller.stage(buildTable([numberColumn('n')], [['France', '2000', 3]]));
    const sql = `SELECT 9007199254740993 a, -9007199254740993::BIGINT b, sum(year) c, count(*) d,
      170141183460469231731687303715884105727::HUGEINT e, 1.10::DECIMAL(5, 2) f, n g FROM ${name} GROUP BY n`;
    expect(await caller.rows(sql)).toEqual([
      {
        a: '9007199254740993',
        b: '-9007199254740993',
        c: '2000',
        d: '1',
        e: '170141183460469231731687303715884105727',
        f: '1.10',
        g: 3,
      },
    ]);
  });
});

describe('entities', () => {
  it('have their code and kind, no code where there is none, and always say if they are former', async () => {
    const caller = anyone();
    const names = ['Kosovo', 'France', 'USSR', 'World', 'Africa', 'High-income countries'];
    const others = ['ASEAN (Ember)', 'International shipping', 'South Yemen'];
    const rows = [...names, ...others].map((name) => [name, '2000', 1] as const);
    const { name } = await caller.stage(buildTable([numberColumn('n')], rows));
    const sql = `SELECT entity, code, kind, is_former AS former FROM ${name} ORDER BY entity`;
    expect(await caller.rows(sql)).toEqual([
      { code: null, entity: 'ASEAN (Ember)', former: false, kind: 'aggregate' },
      { code: 'OWID_AFR', entity: 'Africa', former: false, kind: 'aggregate' },
      { code: 'FRA', entity: 'France', former: false, kind: 'country' },
      { code: 'OWID_HIC', entity: 'High-income countries', former: false, kind: 'aggregate' },
      { code: null, entity: 'International shipping', former: false, kind: 'other' },
      { code: 'OWID_KOS', entity: 'Kosovo', former: false, kind: 'country' },
      // It isn't in the regions table under this name.
      { code: null, entity: 'South Yemen', former: false, kind: 'other' },
      { code: 'OWID_USS', entity: 'USSR', former: true, kind: 'country' },
      { code: 'OWID_WRL', entity: 'World', former: false, kind: 'aggregate' },
    ]);
  });

  it('keep apart from a dataset’s own column of the same name, whatever that holds', async () => {
    const caller = anyone();
    const own = [textColumn('is_former'), numberColumn('Is_Former'), numberColumn('n')];
    const table = buildTable(own, [
      ['France', '2000', 'yes', 7, 1],
      ['USSR', '2000', 'no', 8, 2],
    ]);
    const { columns, name } = await caller.stage(table);
    expect(columns).toEqual([
      { column: 'is_former_2', name: 'is_former' },
      { column: 'Is_Former_3', name: 'Is_Former' },
      { column: 'n', name: 'n' },
    ]);
    expect(
      await caller.rows(`SELECT is_former, is_former_2, is_former_3 AS third, n FROM ${name}`),
    ).toEqual([
      { is_former: false, is_former_2: 'yes', n: 1, third: 7 },
      { is_former: true, is_former_2: 'no', n: 2, third: 8 },
    ]);
  });
});

describe('times', () => {
  const stageTimes = async (caller: Caller, kind: TimeKind, times: readonly string[]) => {
    const rows = times.map((time, index) => ['France', time, index] as const);
    return (await caller.stage(buildTable([numberColumn('n')], rows, kind))).name;
  };

  it.each<[TimeKind, [string, number][]]>([
    [
      'year',
      [
        ['-10000', -10_000],
        ['1', 1],
        ['2023', 2023],
      ],
    ],
    [
      'decade',
      [
        ['1990', 1990],
        ['2000', 2000],
      ],
    ],
  ])('of one %s or more have a year and no first day', async (kind, times) => {
    const caller = anyone();
    const name = await stageTimes(
      caller,
      kind,
      times.map(([time]) => time),
    );
    const { columns, rows } = await caller.query(`SELECT * FROM ${name} ORDER BY year`);
    expect(columns).toEqual(['entity', 'code', 'kind', 'is_former', 'time', 'year', 'n']);
    expect(rows.map(({ time, year }) => [time, year])).toEqual(times);
  });

  it.each<[TimeKind, [time: string, year: number, start: string][]]>([
    [
      'quarter',
      [
        ['1969-Q4', 1969, '1969-10-01'],
        ['2014-Q2', 2014, '2014-04-01'],
      ],
    ],
    [
      'month',
      [
        ['1066-10', 1066, '1066-10-01'],
        ['2019-01', 2019, '2019-01-01'],
      ],
    ],
    // Week 1 of 2015 starts in 2014, and week 53 of 2009 ends in 2010.
    [
      'week',
      [
        ['2009-W40', 2009, '2009-09-28'],
        ['2009-W53', 2009, '2009-12-28'],
        ['2015-W01', 2015, '2014-12-29'],
      ],
    ],
    [
      'day',
      [
        ['1969-12-31', 1969, '1969-12-31'],
        ['2020-02-29', 2020, '2020-02-29'],
      ],
    ],
  ])('of a %s have a first day as well', async (kind, times) => {
    const caller = anyone();
    const name = await stageTimes(
      caller,
      kind,
      times.map(([time]) => time),
    );
    const { columns, rows } = await caller.query(`SELECT * FROM ${name} ORDER BY period_start`);
    expect(columns).toEqual([
      ...['entity', 'code', 'kind', 'is_former', 'time', 'year', 'period_start', 'n'],
    ]);
    expect(rows.map(({ period_start, time, year }) => [time, year, period_start])).toEqual(times);
    expect(Object.fromEntries(await typesOf(caller, name))).toMatchObject({ period_start: 'DATE' });
  });
});

describe('the rows of a table', () => {
  const table = () =>
    buildTable(
      [
        numberColumn('seen'),
        numberColumn('expected', { role: 'projection' }),
        textColumn('region', { role: 'label' }),
      ],
      [
        ['France', '2000', 1, null, 'Europe'],
        ['France', '2010', 2, null, 'Europe'],
        ['France', '2020', null, 3, 'Europe'],
        ['France', '2030', null, null, 'Europe'],
        ['Kenya', '2000', null, null, 'Africa'],
        ['Kenya', '2020', null, 5, 'Africa'],
        ['Kenya', '2030', null, 6, 'Africa'],
      ],
    );

  it.each<[string, StageChoice, string[]]>([
    [
      'leave out those with nothing but a label',
      {},
      ['France 2000', 'France 2010', 'France 2020', 'Kenya 2020', 'Kenya 2030'],
    ],
    [
      'are those with a value in a chosen column',
      { columns: ['seen'] },
      ['France 2000', 'France 2010'],
    ],
    [
      'count no label as a value when it is chosen',
      { columns: ['seen', 'region'] },
      ['France 2000', 'France 2010'],
    ],
    ['are those of the chosen entities', { entities: ['Kenya'] }, ['Kenya 2020', 'Kenya 2030']],
    [
      'are those in the period',
      { times: { end: 3, start: 1 } },
      ['France 2010', 'France 2020', 'Kenya 2020'],
    ],
    [
      'are each one’s last observation, or projection without one',
      { latestOnly: true },
      ['France 2010', 'Kenya 2030'],
    ],
  ])('%s', async (_, choice, expected) => {
    const caller = anyone();
    const staged = await caller.stage(table(), choice);
    const rows = await caller.rows(
      `SELECT entity || ' ' || time AS r FROM ${staged.name} ORDER BY r`,
    );
    expect(rows.map(({ r }) => r)).toEqual(expected);
    expect(staged.rowCount).toBe(expected.length);
  });

  it('hold a label that was chosen, and the names say which column is which', async () => {
    const caller = anyone();
    const staged = await caller.stage(table(), { columns: ['expected', 'region'] });
    expect(staged.columns).toEqual([
      { column: 'expected', name: 'expected' },
      { column: 'region', name: 'region' },
    ]);
    expect(
      await caller.rows(`SELECT DISTINCT entity, region FROM ${staged.name} ORDER BY 1`),
    ).toEqual([
      { entity: 'France', region: 'Europe' },
      { entity: 'Kenya', region: 'Africa' },
    ]);
  });

  it('are all there when they take several turns to load', async () => {
    const caller = anyone();
    const count = 20_001;
    const rows = Array.from(
      { length: count },
      (_, index) => ['France', `${index}`, index] as const,
    );
    const staged = await caller.stage(buildTable([numberColumn('n')], rows));
    expect(staged.rowCount).toBe(count);
    expect(
      await caller.rows(
        `SELECT count(*) AS n, count(DISTINCT year) AS times, sum(n)::BIGINT AS total, bool_and(year = n) AS same FROM ${staged.name}`,
      ),
    ).toEqual([{ n: '20001', same: true, times: '20001', total: '200010000' }]);
  });
});
