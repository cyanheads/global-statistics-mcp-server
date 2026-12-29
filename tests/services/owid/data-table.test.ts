/**
 * @fileoverview Tests for the in-memory table: row order, missing values, sizes and which upstream
 * types are numbers.
 * @module tests/services/owid/data-table.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type ColumnSpec,
  copyOf,
  type DataTable,
  identifyEntity,
  readCell,
  TableBuilder,
  tableByteSize,
  valueTypeFor,
} from '@/services/owid/data-table.js';
import { tableRows } from '../../helpers/table-rows.js';

const numbers = (name: string): ColumnSpec => ({
  annotations: [],
  name,
  role: 'observation',
  title: name,
  valueType: 'number',
});
const texts = (name: string): ColumnSpec => ({
  annotations: [],
  name,
  role: 'observation',
  title: name,
  valueType: 'text',
});

type Row = readonly [
  entity: string,
  time: string,
  value?: number | undefined,
  label?: string | undefined,
];

/** A yearly table with a number column and a text column, filled in the given order. */
function build(rows: readonly Row[]) {
  const builder = new TableBuilder('year', [numbers('value'), texts('label')]);
  for (const [entity, time, value, label] of rows) {
    const timeIndex = builder.timeIndex(time);
    if (timeIndex === undefined) throw new Error(`${time} should be a year`);
    builder.startRow(builder.entityIndex(entity), timeIndex);
    if (value !== undefined) builder.setNumber(0, value);
    if (label !== undefined) builder.setText(1, label);
  }
  return builder.finish();
}

function table(rows: readonly Row[]): DataTable {
  const result = build(rows);
  if (!result.ok) throw new Error(result.problem.kind);
  return result.table;
}

describe('valueTypeFor', () => {
  it.each([
    ...['Numeric', 'Integer', 'Percentage', 'Currency', 'Ratio', 'Population', 'Age', 'Year'],
    ...['float', 'int'],
  ])('reads %s as numbers', (type) => {
    expect(valueTypeFor(type)).toBe('number');
  });

  it.each([
    ...['Ordinal', 'Categorical', 'Continent', 'String', 'NumberOrString', 'SomethingNew', ''],
    ...['string', 'mixed', 'ordinal', undefined],
  ])('keeps %s as text', (type) => {
    expect(valueTypeFor(type)).toBe('text');
  });
});

describe('TableBuilder', () => {
  it('orders rows by entity name in character-code order, then time', () => {
    const built = table([
      ['Åland Islands', '2000', 1],
      ['world', '2000', 2],
      ['World', '1990', 3],
      ['World', '-10000', 4],
      ['Zambia', '2000', 5],
      ['World', '2000', 6],
      ['World', '1', 7],
    ]);
    expect(tableRows(built)).toEqual([
      ['World', '-10000', 4, undefined],
      ['World', '1', 7, undefined],
      ['World', '1990', 3, undefined],
      ['World', '2000', 6, undefined],
      ['Zambia', '2000', 5, undefined],
      ['world', '2000', 2, undefined],
      ['Åland Islands', '2000', 1, undefined],
    ]);
    expect(built.timeAxis.periods.map(({ label }) => label)).toEqual([
      '-10000',
      '1',
      '1990',
      '2000',
    ]);
  });

  it('points each entity at its own rows', () => {
    const built = table([
      ['B', '2001', 1],
      ['A', '2000', 2],
      ['B', '2000', 3],
      ['C', '2000', 4],
    ]);
    expect(built.entities.map(({ name }) => name)).toEqual(['A', 'B', 'C']);
    expect([...built.entityRows]).toEqual([0, 1, 3, 4]);
    expect(built.rowCount).toBe(4);
  });

  it('keeps a missing value apart from zero and from an empty label', () => {
    const built = table([
      ['A', '2000', 0, ''],
      ['A', '2001'],
    ]);
    expect(tableRows(built)).toEqual([
      ['A', '2000', 0, ''],
      ['A', '2001', undefined, undefined],
    ]);
  });

  it('fails on two rows for one entity and time, wherever they are', () => {
    expect(
      build([
        ['France', '2001', 1],
        ['Japan', '2000', 2],
        ['France', '2000', 3],
        ['France', '2001', 4],
      ]),
    ).toEqual({ ok: false, problem: { entity: 'France', kind: 'duplicate_row', time: '2001' } });
  });

  it("gives an entity the regions table's code when the upstream leaves it blank", () => {
    const builder = new TableBuilder('year', [numbers('value')]);
    builder.entityIndex('Africa (EI)', '');
    builder.entityIndex('Less developed regions, excluding China', '');
    builder.entityIndex('Western offshoots (Maddison)', 'MADDISON_WO');
    builder.entityIndex('France');
    const result = builder.finish();
    expect(result.ok && result.table.entities).toEqual([
      { code: 'EI_AFR', kind: 'aggregate', name: 'Africa (EI)' },
      { code: 'FRA', kind: 'country', name: 'France' },
      { kind: 'aggregate', name: 'Less developed regions, excluding China' },
      { code: 'MADDISON_WO', kind: 'aggregate', name: 'Western offshoots (Maddison)' },
    ]);
  });

  it('promotes blank-code country aliases to countries when the code is unclaimed', () => {
    const builder = new TableBuilder('year', [numbers('value')]);
    builder.entityIndex('Swaziland', '');
    builder.entityIndex('Timor-Leste', '');
    builder.entityIndex('Macedonia', '');
    builder.entityIndex('Republic of the Congo', '');
    builder.entityIndex('Macau', '');
    builder.entityIndex('Cabo Verde', '');
    builder.entityIndex('Korea, Republic of', '');
    builder.entityIndex('Soviet Union', '');
    builder.entityIndex('Micronesia', '');
    const result = builder.finish();
    expect(result.ok && result.table.entities).toEqual([
      { code: 'CPV', kind: 'country', name: 'Cabo Verde' },
      { code: 'KOR', kind: 'country', name: 'Korea, Republic of' },
      { code: 'MAC', kind: 'country', name: 'Macau' },
      { code: 'MKD', kind: 'country', name: 'Macedonia' },
      { kind: 'other', name: 'Micronesia' },
      { code: 'COG', kind: 'country', name: 'Republic of the Congo' },
      { code: 'OWID_USS', isFormer: true, kind: 'country', name: 'Soviet Union' },
      { code: 'SWZ', kind: 'country', name: 'Swaziland' },
      { code: 'TLS', kind: 'country', name: 'Timor-Leste' },
    ]);
  });

  it('does not promote an alias when another entity claims that country code, in either row order', () => {
    for (const pair of [
      [
        ['Macedonia', ''],
        ['North Macedonia', 'MKD'],
      ],
      [
        ['North Macedonia', 'MKD'],
        ['Macedonia', ''],
      ],
      [
        ['Macedonia', ''],
        ['North Macedonia', ''],
      ],
      [
        ['Macedonia', ''],
        ['Custom Label', 'MKD'],
      ],
    ] as const) {
      const builder = new TableBuilder('year', [numbers('value')]);
      for (const [name, code] of pair) builder.entityIndex(name, code);
      const result = builder.finish();
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const macedonia = result.table.entities.find((e) => e.name === 'Macedonia');
      expect(macedonia, JSON.stringify(pair)).toEqual({ kind: 'other', name: 'Macedonia' });
      const other = result.table.entities.find((e) => e.name !== 'Macedonia');
      expect(other?.code, JSON.stringify(pair)).toBe('MKD');
      expect(other?.kind, JSON.stringify(pair)).toBe('country');
    }
  });

  it('does not promote either entity when two blank-code aliases claim the same country', () => {
    const builder = new TableBuilder('year', [numbers('value')]);
    builder.entityIndex('Republic of Congo', '');
    builder.entityIndex('Republic of the Congo', '');
    builder.entityIndex('Britain', '');
    builder.entityIndex('Great Britain', '');
    const result = builder.finish();
    expect(result.ok && result.table.entities).toEqual([
      { kind: 'other', name: 'Britain' },
      { kind: 'other', name: 'Great Britain' },
      { kind: 'other', name: 'Republic of Congo' },
      { kind: 'other', name: 'Republic of the Congo' },
    ]);
  });

  it('does not promote short codes, aggregate aliases, non-country words, or entities with an upstream code', () => {
    const builder = new TableBuilder('year', [numbers('value')]);
    for (const name of [
      'UK',
      'UAE',
      'DRC',
      'XK',
      'XKX',
      'DPRK',
      'Cod',
      'PS',
      'EU27',
      'EU',
      'EU-27',
      'European Union',
      'Global',
      'OECD',
    ]) {
      builder.entityIndex(name, '');
    }
    builder.entityIndex('Swaziland', 'CUSTOM_CODE');
    const result = builder.finish();
    expect(result.ok && result.table.entities).toEqual([
      { kind: 'other', name: 'Cod' },
      { kind: 'other', name: 'DPRK' },
      { kind: 'other', name: 'DRC' },
      { kind: 'aggregate', name: 'EU' },
      { kind: 'aggregate', name: 'EU-27' },
      { kind: 'other', name: 'EU27' },
      { kind: 'aggregate', name: 'European Union' },
      { kind: 'aggregate', name: 'Global' },
      { kind: 'aggregate', name: 'OECD' },
      { kind: 'other', name: 'PS' },
      { code: 'CUSTOM_CODE', kind: 'other', name: 'Swaziland' },
      { kind: 'other', name: 'UAE' },
      { kind: 'other', name: 'UK' },
      { kind: 'other', name: 'XK' },
      { kind: 'other', name: 'XKX' },
    ]);
  });

  it.each([
    ['OECD average', undefined, { kind: 'aggregate', name: 'OECD average' }],
    // A code that the table lacks says nothing, and one that it has decides.
    ['OECD average', 'OWID_NEW', { code: 'OWID_NEW', kind: 'aggregate', name: 'OECD average' }],
    ['OECD average', 'OWID_SML', { code: 'OWID_SML', kind: 'other', name: 'OECD average' }],
    ['Atlantis', 'OWID_NEW', { code: 'OWID_NEW', kind: 'other', name: 'Atlantis' }],
  ])('tells the kind of %s with the code %s', (name, code, entity) => {
    expect(identifyEntity(name, code)).toEqual(entity);
  });

  it.each([
    ['Austria-Hungary', 'OWID_AUH'],
    ['Czechoslovakia', 'OWID_CZS'],
    ['Democratic Republic of Vietnam', 'OWID_DRV'],
    ['Duchy of Modena and Reggio', 'OWID_MOD'],
    ['Duchy of Parma and Piacenza', 'OWID_PAR'],
    ['East Germany', 'OWID_GDR'],
    ['Ethiopia (former)', 'OWID_ERE'],
    ['Federal Republic of Central America', 'OWID_RCA'],
    ['Grand Duchy of Baden', 'OWID_BAD'],
    ['Grand Duchy of Tuscany', 'OWID_TSC'],
    ['Great Colombia', 'OWID_GCL'],
    ['Kingdom of Bavaria', 'OWID_BAV'],
    ['Kingdom of Sardinia', 'OWID_SAR'],
    ['Kingdom of Saxony', 'OWID_SAX'],
    ['Kingdom of Wurttemberg', 'OWID_WTB'],
    ['Kingdom of the Two Sicilies', 'OWID_DSI'],
    ['Korea (former)', 'OWID_KRU'],
    ['Netherlands Antilles', 'ANT'],
    ['Orange Free State', 'OWID_OFS'],
    ['Pakistan (former)', 'OWID_FPK'],
    ['Republic of Vietnam', 'OWID_RVN'],
    ['Serbia and Montenegro', 'OWID_SRM'],
    ['Sudan (former)', 'OWID_SDN'],
    ['USSR', 'OWID_USS'],
    ['West Germany', 'OWID_GFR'],
    ['Yemen Arab Republic', 'OWID_YAR'],
    ["Yemen People's Republic", 'OWID_YPR'],
    ['Yugoslavia', 'OWID_YGS'],
  ])('marks %s as a state that no longer exists', (name, code) => {
    const marked = { code, isFormer: true, kind: 'country', name };
    expect(identifyEntity(name, code)).toStrictEqual(marked);
    expect(identifyEntity(name, '')).toStrictEqual(marked);
    expect(identifyEntity('Another spelling', code)).toMatchObject({ isFormer: true });
  });

  it.each([
    ...['Russia', 'Germany', 'Sudan', 'World', 'Scotland', 'Atlantis', 'OECD average'],
    // Spellings that the regions table lacks, so nothing here knows what they are.
    ...['South Yemen', 'Soviet Union (former)', 'German Democratic Republic', 'Sudan [former]'],
  ])('has no such mark on %s', (name) => {
    expect(identifyEntity(name)).not.toHaveProperty('isFormer');
  });

  it('rejects a time of another kind', () => {
    const builder = new TableBuilder('year', [numbers('value')]);
    expect(builder.timeIndex('2020-01')).toBeUndefined();
    expect(builder.timeIndex('')).toBeUndefined();
    expect(builder.timeIndex('2020')).toBe(0);
  });

  it('refuses a value of the wrong type for its column', () => {
    const builder = new TableBuilder('year', [numbers('value'), texts('label')]);
    builder.startRow(builder.entityIndex('A'), 0);
    expect(() => builder.setText(0, 'x')).toThrow(TypeError);
    expect(() => builder.setNumber(1, 1)).toThrow(TypeError);
    expect(() => builder.setNumber(2, 1)).toThrow(TypeError);
  });

  it('builds an empty table', () => {
    const built = table([]);
    expect(built).toMatchObject({ entities: [], rowCount: 0 });
    expect([...built.entityRows]).toEqual([0]);
  });

  it('keeps every value past its first 1,024 rows, in whatever order they came', async () => {
    const cells = fc.uniqueArray(
      fc.tuple(fc.integer({ min: 0, max: 40 }), fc.integer({ min: -300, max: 300 })),
      { minLength: 1000, maxLength: 3000, selector: ([entity, year]) => `${entity}|${year}` },
    );
    await fc.assert(
      fc.property(cells, (pairs) => {
        const rows = pairs.map(
          ([entity, year], index): Row => [
            `E${String(entity).padStart(2, '0')}`,
            String(year),
            index,
            index % 3 === 0 ? undefined : `label ${index % 7}`,
          ],
        );
        const expected = [...rows].sort(
          ([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : 0) || Number(x) - Number(y),
        );
        expect(tableRows(table(rows))).toEqual(
          expected.map(([entity, time, value, label]) => [entity, time, value, label]),
        );
      }),
      { numRuns: 20 },
    );
  });
});

describe('readCell', () => {
  it('is undefined past the last row', () => {
    const { columns } = table([['A', '2000', 1, 'x']]);
    for (const column of columns) expect(readCell(column, 1)).toBeUndefined();
  });
});

describe('tableByteSize', () => {
  it('counts the arrays and two bytes for each character of text', () => {
    const built = table([
      ['France', '2000', 1, 'high'],
      ['France', '2001', 2, 'high'],
      ['Japan', '2000', 3, 'low'],
    ]);
    const arrays = {
      entityRows: 3 * 4, // one more than the entities
      rowEntity: 3 * 4,
      rowTime: 3 * 4,
      values: 3 * 8,
      codes: 3 * 4,
    };
    const characters = 'France'.length + 'FRA'.length + 'Japan'.length + 'JPN'.length;
    const labels = '2000'.length + '2001'.length + 'high'.length + 'low'.length;
    const bytes = Object.values(arrays).reduce((sum, size) => sum + size, 0);
    expect(tableByteSize(built)).toBe(bytes + 2 * (characters + labels));
  });

  it('is the size of the rows held, not of the room the builder grew to', () => {
    expect(tableByteSize(table([['A', '2000', 1]]))).toBeLessThan(100);
  });
});

describe('copyOf', () => {
  it('keeps the text, a leading byte order mark included', () => {
    for (const text of ['Côte d’Ivoire', '日本', '\uFEFFx', '']) expect(copyOf(text)).toBe(text);
  });
});
