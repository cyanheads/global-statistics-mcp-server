/**
 * @fileoverview Tests for the streaming CSV parser and for matching its columns to the chart's
 * metadata, on excerpts of real files and on generated ones.
 * @module tests/services/owid/csv-table.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type ChartColumnMetadata, describeColumns } from '@/services/owid/chart-columns.js';
import {
  type CsvProblem,
  CsvTableParser,
  type CsvTableResult,
  readNumber,
} from '@/services/owid/csv-table.js';
import type { DataTable, TableColumn } from '@/services/owid/data-table.js';
import { type ChartFixture, chartColumns, readFixture } from '../../helpers/owid-fixtures.js';
import { tableRows } from '../../helpers/table-rows.js';

type Columns = Record<string, ChartColumnMetadata>;

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

function parse(
  file: string | Uint8Array,
  columns: Columns | ReadonlyMap<string, ChartColumnMetadata>,
  chunkSize = Number.POSITIVE_INFINITY,
): CsvTableResult {
  const bytes = typeof file === 'string' ? bytesOf(file) : file;
  const parser = new CsvTableParser(
    columns instanceof Map ? columns : new Map(Object.entries(columns)),
  );
  const step = Math.min(chunkSize, Math.max(bytes.length, 1));
  for (let start = 0; start < bytes.length; start += step) {
    if (parser.write(bytes.subarray(start, start + step))) break;
  }
  return parser.finish();
}

function table(...args: Parameters<typeof parse>): DataTable {
  const result = parse(...args);
  if (!result.ok) throw new Error(JSON.stringify(result.problem));
  return result.table;
}

function problem(...args: Parameters<typeof parse>): CsvProblem | undefined {
  const result = parse(...args);
  return result.ok ? undefined : result.problem;
}

const chart = (name: ChartFixture, chunkSize?: number): DataTable =>
  table(readFixture(`${name}.csv`), chartColumns(name), chunkSize);

function column(from: DataTable, name: string): TableColumn {
  const found = from.columns.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`The table should have ${name}`);
  return found;
}

const numeric = (owidVariableId: number, more: ChartColumnMetadata = {}): ChartColumnMetadata => ({
  owidVariableId,
  type: 'Numeric',
  ...more,
});
const X: Columns = { x: numeric(1) };

describe('real charts', () => {
  it('reads quoted names, blank codes, blank cells and the region label', () => {
    const built = chart('life-expectancy-vs-gdp-per-capita');
    const rows = tableRows(built);
    expect(built.rowCount).toBe(22);
    expect(rows).toContainEqual(['France', '1', undefined, 956, 4_938_643, 'Europe']);
    expect(rows).toContainEqual(['France', '2022', 82.4753, 39_065.71, 66_277_412, 'Europe']);
    expect(rows).toContainEqual([
      'Less developed regions, excluding China',
      '1950',
      40.0915,
      undefined,
      undefined,
      undefined,
    ]);
    expect(rows).toContainEqual([
      "Cote d'Ivoire",
      '2023',
      61.9438,
      undefined,
      31_165_653,
      'Africa',
    ]);
    expect(built.entities).toContainEqual({
      kind: 'aggregate',
      name: 'Less developed regions, excluding China',
    });
    expect(built.entities).toContainEqual({ code: 'OWID_WRL', kind: 'aggregate', name: 'World' });
    expect(column(built, 'owid_region')).toMatchObject({ role: 'label', valueType: 'text' });
  });

  it('carries what a reader needs to cite a column', () => {
    expect(column(chart('life-expectancy-vs-gdp-per-capita'), 'gdp_per_capita')).toMatchObject({
      annotations: [
        {
          entities: ['Western offshoots (Maddison)'],
          text: 'United States, Canada, Australia and New Zealand',
          timing: { kind: 'always' },
        },
      ],
      citation:
        'Bolt and van Zanden – Maddison Project Database 2023 – with minor processing by Our World in Data',
      indicatorId: 900_793,
      name: 'gdp_per_capita',
      role: 'observation',
      timespan: '1-2022',
      title: 'GDP per capita',
      unit: 'international-$ in 2011 prices',
      valueType: 'number',
    });
  });

  it('matches a projection by its name without the suffix', () => {
    const built = chart('population-with-un-projections');
    const observed = column(built, 'population__sex_all__age_all__variant_estimates');
    const projected = column(built, 'population__sex_all__age_all__variant_medium__projected');
    expect(observed).toMatchObject({ indicatorId: 951_674, role: 'observation' });
    expect(projected).toMatchObject({ indicatorId: 951_682, role: 'projection' });
    expect(tableRows(built)).toContainEqual(['France', '2023', 66_438_828, undefined]);
    expect(tableRows(built)).toContainEqual(['France', '2024', undefined, 66_548_532]);
  });

  it('reads a pinned column, and the time it is from as a label', () => {
    const built = chart('q2-gdp-growth-vs-confirmed-deaths-due-to-covid-19-per-million-people');
    const pinned = 'gdp_growth_from_previous_year__2020_q2__in_2020';
    expect(column(built, pinned)).toMatchObject({
      indicatorId: 1_207_360,
      role: 'observation',
      shortUnit: '%',
      valueType: 'number',
    });
    const original = column(built, `${pinned}__original_year`);
    expect(original).toMatchObject({ role: 'label', valueType: 'text' });
    expect(original).not.toHaveProperty('indicatorId');
    expect(original).not.toHaveProperty('citation');
    expect(built.timeAxis.kind).toBe('day');
    expect(tableRows(built)).toContainEqual(['Austria', '2020-01-04', 0, -13.3, 'Europe', '2020']);
    expect(tableRows(built)).toContainEqual([
      ...['Austria', '2025-08-02', 2485.9128, -13.3, 'Europe'],
      undefined,
    ]);
  });

  it('matches columns by position when the two files name them differently', () => {
    const built = chart('daily-covid-cases-deaths-7-day-ra');
    expect(column(built, 'Deaths')).toMatchObject({ indicatorId: 954_549, unit: 'deaths' });
    expect(column(built, 'Cases').title).toBe('Cases');
    expect(tableRows(built)).toContainEqual(['France', '2021-02-12', 438.428_56, 18_350.143]);
  });

  it('gives the same table whatever size the chunks are', () => {
    for (const name of [
      'life-expectancy-vs-gdp-per-capita',
      'poverty',
      'q2-gdp-growth-vs-confirmed-deaths-due-to-covid-19-per-million-people',
    ] as const) {
      const whole = chart(name);
      for (const size of [1, 2, 3, 7, 64]) expect(chart(name, size)).toEqual(whole);
    }
  });
});

describe('the header', () => {
  it('reads a file with no code column', () => {
    // How the upstream writes a download in which no entity has a code.
    const built = table('Entity,Year,Life expectancy\nWorld,2000,66.5\nAtlantis,2000,1\n', {
      'Life expectancy': numeric(1),
    });
    expect(tableRows(built)).toEqual([
      ['Atlantis', '2000', 1],
      ['World', '2000', 66.5],
    ]);
    expect(built.entities).toEqual([
      { kind: 'other', name: 'Atlantis' },
      { code: 'OWID_WRL', kind: 'aggregate', name: 'World' },
    ]);
  });

  it.each([
    ['year', '-10000'],
    ['decade', '1990'],
    ['quarter', '2014-Q2'],
    ['month', '2019-01'],
    ['week', '2009-W40'],
    ['day', '2020-01-09'],
  ])('takes the unit of time from a %s column', (header, time) => {
    const built = table(`entity,code,${header},x\nFrance,FRA,${time},1`, X);
    expect(built.timeAxis.kind).toBe(header);
    expect(tableRows(built)).toEqual([['France', time, 1]]);
  });

  it('fails on a time column it does not know', () => {
    expect(problem('entity,code,date,x\nFrance,FRA,2020,1', X)).toEqual({
      header: 'date',
      kind: 'unknown_time_header',
    });
  });

  it('fails on two columns with one name', () => {
    expect(problem('entity,code,year,x,x\n', X)).toEqual({ column: 'x', kind: 'duplicate_column' });
  });

  it.each([
    ['an error in JSON', readFixture('forbidden.json')],
    ['an empty file', ''],
    ['a table of something else', 'name,code,year,x\n'],
    ['a table with no values', 'entity,code,year\nFrance,FRA,2000\n'],
    ['a page of HTML', '<!DOCTYPE html>\n<html lang="en">\n'],
  ])('does not take %s for a dataset', (_, file) => {
    expect(problem(file, X)?.kind).toBe('not_a_dataset');
  });

  it('builds an empty table from a header alone', () => {
    expect(table('entity,code,year,x', X)).toMatchObject({ entities: [], rowCount: 0 });
  });
});

describe('matching columns to metadata', () => {
  /** The indicator each column was matched to. */
  function indicators(names: string, columns: Columns): (number | undefined)[] {
    return table(`entity,code,year,${names}`, columns).columns.map((c) => c.indicatorId);
  }

  it('takes the exact name before any other', () => {
    expect(indicators('a__in_2020,a', { a: numeric(1), a__in_2020: numeric(2) })).toEqual([2, 1]);
  });

  it('strips the projection suffix and then the pinned time', () => {
    expect(indicators('x__in_2020__projected', X)).toEqual([1]);
    expect(indicators('x__in_2020-03-01', X)).toEqual([1]);
    const [projected] = table('entity,code,year,x__in_2020__projected', X).columns;
    expect(projected?.role).toBe('projection');
  });

  it('gives one indicator pinned to two times its entry twice', () => {
    expect(indicators('x__in_1990,x__in_2020', X)).toEqual([1, 1]);
  });

  it('matches a full name to its lowercased, underscored form', () => {
    // Listed in the other order, so position alone would swap them.
    const columns = { 'Total Deaths': numeric(1), 'Birth Rate': numeric(2) };
    expect(indicators('birth_rate,total_deaths__in_1990', columns)).toEqual([2, 1]);
  });

  it('does not choose between two keys with one lowercased form', () => {
    const columns = { 'Birth Rate': numeric(1), 'birth rate': numeric(2), other: numeric(3) };
    expect(problem('entity,code,year,birth_rate,other', columns)).toEqual({
      columns: ['birth_rate'],
      kind: 'undescribed_columns',
      unusedKeys: ['Birth Rate', 'birth rate'],
    });
  });

  it('matches the rest by position', () => {
    const columns = { known: numeric(1), 'Share (%)': numeric(2), 'Rate, total': numeric(3) };
    expect(indicators('share_pct,known,rate_total', columns)).toEqual([2, 1, 3]);
  });

  it('does not trust position when one of several keys reads as an integer', () => {
    // JSON.parse moves such keys to the front, whatever order the file had.
    const columns = JSON.parse(
      '{"Zed (%)":{"owidVariableId":1,"type":"Numeric"},"1990":{"owidVariableId":2,"type":"Numeric"}}',
    );
    expect(Object.keys(columns)).toEqual(['1990', 'Zed (%)']);
    expect(problem('entity,code,year,zed_pct,_1990', columns)).toEqual({
      columns: ['zed_pct', '_1990'],
      kind: 'undescribed_columns',
      unusedKeys: ['1990', 'Zed (%)'],
    });
  });

  it('uses the only key left even when it reads as an integer', () => {
    expect(indicators('x,_1990', { '1990': numeric(2), x: numeric(1) })).toEqual([1, 2]);
  });

  it('fails when the counts differ, naming both sides', () => {
    expect(problem('entity,code,year,x,y', X)).toEqual({
      columns: ['y'],
      kind: 'undescribed_columns',
      unusedKeys: [],
    });
  });

  it('never matches the entry of the original-time columns, which names no indicator', () => {
    const columns: Columns = { x: numeric(1), Year: { titleShort: 'Year', type: 'Year' } };
    expect(problem('entity,code,year,x,y', columns)).toMatchObject({ unusedKeys: [] });
    expect(indicators('x,x__original_year', columns)).toEqual([1, undefined]);
  });
});

describe('labels and observations', () => {
  const region: ChartColumnMetadata = { owidVariableId: 900_801, type: 'Continent' };

  it('keeps a row whose only value is a region label, as a row with no observation', () => {
    const built = table('entity,code,year,x,owid_region\nFrance,FRA,2000,,Europe\n', {
      ...X,
      owid_region: region,
    });
    expect(tableRows(built)).toEqual([['France', '2000', undefined, 'Europe']]);
    expect(built.columns.map(({ role }) => role)).toEqual(['observation', 'label']);
  });

  it('observes the region when it is the only column', () => {
    const [only] = table('entity,code,year,owid_region\nFrance,FRA,2023,Europe', {
      owid_region: region,
    }).columns;
    expect(only?.role).toBe('observation');
  });

  it.each(['Ordinal', 'Categorical', 'String', 'NumberOrString', 'BrandNew', undefined])(
    'keeps the text of a %s column when it looks like a number',
    (type) => {
      const built = table('entity,code,year,x\nFrance,FRA,2000,007\nFrance,FRA,2001,1.50', {
        x: { owidVariableId: 1, type },
      });
      expect(tableRows(built)).toEqual([
        ['France', '2000', '007'],
        ['France', '2001', '1.50'],
      ]);
    },
  );
});

describe('describeColumns', () => {
  it('describes the value columns by their metadata key, with no CSV', () => {
    const columns = describeColumns(
      chartColumns('q2-gdp-growth-vs-confirmed-deaths-due-to-covid-19-per-million-people'),
    );
    // The entry titled "Year" belongs to the original-time column, which only the CSV has.
    expect([...columns.keys()]).toEqual([
      'total_deaths_per_million',
      'gdp_growth_from_previous_year__2020_q2',
      'owid_region',
    ]);
    expect(columns.get('gdp_growth_from_previous_year__2020_q2')).toMatchObject({
      indicatorId: 1_207_360,
      name: 'gdp_growth_from_previous_year__2020_q2',
      role: 'observation',
      timespan: '2020-2020',
      unit: '%',
      valueType: 'number',
    });
    expect(columns.get('owid_region')).toMatchObject({ role: 'label', valueType: 'text' });
  });

  it('leaves the times of notes in the unit they are written in', () => {
    const annotations = [{ text: 'Break.', time: 2020 }];
    const [column] = describeColumns(new Map([['x', numeric(1, { annotations })]])).values();
    expect(column?.annotations).toMatchObject([
      { timing: { from: { label: '2020' }, kind: 'break', to: { label: '2020' } } },
    ]);
  });
});

describe('cells', () => {
  const value = (cell: string) => {
    const result = parse(`entity,code,year,x\nFrance,FRA,2000,${cell}\n`, X);
    return result.ok ? tableRows(result.table)[0]?.[2] : result.problem;
  };

  it.each([
    ['0', 0],
    ['-0.5', -0.5],
    ['.5', 0.5],
    ['5.', 5],
    ['+5', 5],
    ['1e-05', 0.000_01],
    ['2.5E3', 2500],
    ['0.1', 0.1],
    [' 12 ', 12],
    ['"12"', 12],
    ['2.9678411781787872', 2.967_841_178_178_787_2],
    ['123456789012345678', 123_456_789_012_345_680],
    ['0.000000000000001', 1e-15],
    ['999999999999999', 999_999_999_999_999],
  ])('reads %s', (cell, expected) => {
    expect(value(cell)).toBe(expected);
  });

  it.each(['', ' ', '   ', '""', '" "'])('reads %j as missing, never 0', (cell) => {
    expect(value(cell)).toBeUndefined();
  });

  it.each([
    'n/a',
    'NaN',
    'Infinity',
    '1e999',
    '0x10',
    '1 000',
    '"1,000"',
    '1.2.3',
    '-',
    '.',
    '--1',
  ])('fails on %s in a number column', (cell) => {
    expect(value(cell)).toEqual({
      column: 'x',
      kind: 'bad_number',
      record: 2,
      text: cell.replaceAll('"', ''),
    });
  });

  it('reads every double exactly as it was written', async () => {
    await fc.assert(
      fc.property(fc.double({ noDefaultInfinity: true, noNaN: true }), (number) => {
        expect(value(String(number))).toBe(number + 0);
      }),
    );
  });

  it('takes exactly what one pattern describes, as the runtime reads it', async () => {
    const DECIMAL = /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i;
    const parts = ['0', '7', '12', '123456789012345678', '.', '+', '-', 'e', 'E', ' ', '\t', 'x'];
    await fc.assert(
      fc.property(fc.array(fc.constantFrom(...parts), { maxLength: 8 }), (chosen) => {
        const text = chosen.join('');
        const number = DECIMAL.test(text) ? Number(text) : Number.NaN;
        expect(readNumber(text, 0, text.length)).toBe(Number.isFinite(number) ? number : undefined);
        // The same between two positions of a longer text.
        expect(readNumber(`9${text}9`, 1, text.length + 1)).toBe(
          Number.isFinite(number) ? number : undefined,
        );
      }),
      { numRuns: 20_000 },
    );
  });

  it('reads every short decimal exactly as the runtime does', async () => {
    const digits = fc.stringMatching(/^-?\d{1,9}\.\d{1,9}$/);
    await fc.assert(
      fc.property(digits, (text) => {
        expect(value(text)).toBe(Number(text));
      }),
    );
  });
});

describe('records', () => {
  const start = 'entity,code,year,x\nFrance,FRA,2000,1\n';

  it.each([
    ['too few fields', 'France,FRA\n', { expected: 4, found: 2, kind: 'wrong_field_count' }],
    ['too many', 'France,FRA,2001,1,2\n', { expected: 4, found: 5, kind: 'wrong_field_count' }],
    ['one field', 'France\n', { expected: 4, found: 1, kind: 'wrong_field_count' }],
    ['a quote inside a field', 'Fra"nce,FRA,2001,1\n', { kind: 'bad_quoting' }],
    ['text after a quoted field', '"France"x,FRA,2001,1\n', { kind: 'bad_quoting' }],
    ['a quote that never closes', '"France,FRA,2001,1\n', { kind: 'bad_quoting' }],
    ['no entity', ' ,FRA,2001,1\n', { kind: 'blank_entity' }],
    [
      'a time of another kind',
      'France,FRA,2001-05,1\n',
      { kind: 'bad_time', text: '2001-05', timeKind: 'year' },
    ],
    ['a blank time', 'France,FRA,,1\n', { kind: 'bad_time', text: '', timeKind: 'year' }],
  ])('fails on %s', (_, record, expected) => {
    expect(problem(start + record, X)).toEqual({ ...expected, record: 3 });
    expect(problem(start + record, X, 1)).toEqual({ ...expected, record: 3 });
  });

  it('fails on two rows for one entity and time', () => {
    expect(problem(`${start}Japan,JPN,2000,2\nFrance,FRA,2000,3\n`, X)).toEqual({
      entity: 'France',
      kind: 'duplicate_row',
      time: '2000',
    });
  });

  it('fails on bytes that are not UTF-8, also at the end of the file', () => {
    const cut = bytesOf(`${start}Côte`).subarray(0, -3); // half of the ô
    expect(problem(cut, X)).toEqual({ kind: 'bad_encoding' });
    expect(problem(new Uint8Array([...bytesOf(start), 0xff, 0x0a]), X)).toEqual({
      kind: 'bad_encoding',
    });
  });

  it('reports a problem as soon as it is found and ignores what follows', () => {
    const parser = new CsvTableParser(new Map(Object.entries(X)));
    expect(parser.write(bytesOf(start))).toBeUndefined();
    const found = { column: 'x', kind: 'bad_number', record: 3, text: 'x' };
    expect(parser.write(bytesOf('France,FRA,2001,x\n"'))).toEqual(found);
    expect(parser.write(bytesOf('\n\n,,,,,'))).toEqual(found);
    expect(parser.finish()).toEqual({ ok: false, problem: found });
  });

  it('skips blank lines, and needs no line feed at the end', () => {
    expect(tableRows(table(`${start}\n\r\nFrance,FRA,2001,2`, X))).toEqual([
      ['France', '2000', 1],
      ['France', '2001', 2],
    ]);
  });

  it('keeps names apart that begin alike', () => {
    const rows = ['Guinea,GIN,2000,1', 'Guinea,GIN,2001,2', 'Guinea-Bissau,GNB,2000,3'];
    expect(tableRows(table(['entity,code,year,x', ...rows].join('\n'), X))).toEqual([
      ['Guinea', '2000', 1],
      ['Guinea', '2001', 2],
      ['Guinea-Bissau', '2000', 3],
    ]);
  });
});

describe('any file', () => {
  /** Text with the characters that need quoting in it, often. */
  const text = fc.string({
    maxLength: 12,
    unit: fc.oneof(
      { arbitrary: fc.constantFrom(',', '"', '\n', '\r', ' ', 'é', '’', '日', '😀'), weight: 1 },
      { arbitrary: fc.string({ maxLength: 1, minLength: 1, unit: 'grapheme' }), weight: 2 },
    ),
  });
  const rowsOf = fc.uniqueArray(
    fc.record({
      entity: text.filter((name) => name.trim() !== ''),
      label: text,
      number: fc.option(fc.double({ noDefaultInfinity: true, noNaN: true }), { nil: undefined }),
      year: fc.integer({ min: -12_000, max: 2100 }),
    }),
    { maxLength: 30, selector: ({ entity, year }) => JSON.stringify([entity, year]) },
  );
  /** How a writer may lay out the same rows. */
  const layouts = fc.record({
    chunks: fc.array(fc.integer({ min: 1, max: 40 }), { minLength: 1, maxLength: 20 }),
    endsWithNewline: fc.boolean(),
    newline: fc.constantFrom('\n', '\r\n'),
    quoteAll: fc.boolean(),
  });

  it('comes back as the rows it was written from, however it is quoted and cut', async () => {
    const columns = { label: { owidVariableId: 2, type: 'String' }, number: numeric(1) };
    await fc.assert(
      fc.property(rowsOf, layouts, (rows, { chunks, endsWithNewline, newline, quoteAll }) => {
        const field = (value: string): string =>
          quoteAll || /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
        const lines = [
          ['entity', 'code', 'year', 'number', 'label'],
          ...rows.map(({ entity, label, number, year }) => [
            ...[entity, '', String(year)],
            ...[number === undefined ? '' : String(number), label],
          ]),
        ].map((cells) => cells.map(field).join(','));
        const bytes = bytesOf(lines.join(newline) + (endsWithNewline ? newline : ''));

        const parser = new CsvTableParser(new Map(Object.entries(columns)));
        for (let from = 0, turn = 0; from < bytes.length; turn++) {
          const size = chunks[turn % chunks.length] ?? 1;
          expect(parser.write(bytes.subarray(from, from + size))).toBeUndefined();
          from += size;
        }
        const result = parser.finish();

        const expected = [...rows]
          .sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : a.year - b.year))
          .map(({ entity, label, number, year }) => [
            ...[entity, String(year), number === undefined ? undefined : number + 0],
            label.trim() === '' ? undefined : label,
          ]);
        expect(result.ok && tableRows(result.table)).toEqual(expected);
      }),
      { numRuns: 400 },
    );
  });
});
