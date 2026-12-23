/**
 * @fileoverview Tests for globalstats_dataframe_describe as a caller sees it: everything known about
 * a table on both surfaces, and who can list tables without naming one.
 * @module tests/integration/dataframe-describe.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataframeDescribeTool } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { buildTable, numberColumn, textColumn } from '../helpers/build-table.js';
import {
  type CreditResult,
  creditPart,
  labeled,
  listed,
  type NoteResult,
  noteParts,
  part,
} from '../helpers/expected-parts.js';
import { readParts, readText } from '../helpers/markdown-reader.js';
import { type Caller, datasetOf, expectNoEngineText, openCanvas } from '../helpers/sql-canvas.js';
import { failOnUnhandledRejections } from '../helpers/virtual-time.js';

/** What `structuredContent` holds when the call succeeds. */
interface Described {
  readonly notice?: string;
  readonly tables: {
    readonly annotations: NoteResult[];
    readonly columns: {
      readonly column: string;
      readonly isProjection?: boolean;
      readonly name?: string;
      readonly title?: string;
      readonly type: string;
      readonly unit?: string;
    }[];
    readonly createdAt: string;
    readonly credit: CreditResult;
    readonly dataset: string;
    readonly expiresAt: string;
    readonly filters: {
      readonly columns?: string[];
      readonly entities?: string[];
      readonly from?: string;
      readonly latest_only?: boolean;
      readonly to?: string;
    };
    readonly name: string;
    readonly note?: string;
    readonly rowCount: number;
    readonly title: string;
    readonly url: string;
  }[];
}

const NOW = Date.UTC(2026, 11, 22, 12);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

failOnUnhandledRejections();

/** Describes tables, and checks that both surfaces hold the same. */
async function describeTables(
  caller: Caller,
  input: Record<string, unknown> = {},
): Promise<Described> {
  const { result, text } = await caller.answer<Described>(dataframeDescribeTool, input);
  const [body = '', trailer = ''] = text.split('\n\n\n');
  const sections = body.split(/^(?=## Table )/m);
  if (result.tables.length === 0)
    expect(sections).toEqual([expect.stringMatching(/^No tables\.\n?$/)]);
  else expect(sections).toHaveLength(result.tables.length);

  for (const [index, table] of result.tables.entries()) {
    const { annotations, columns, credit, filters } = table;
    expect(readParts(sections[index] ?? '')).toEqual({
      [`Table ${table.name}`]: part({
        fields: labeled(
          ['Title', table.title],
          ['Dataset', table.dataset],
          ['Note', table.note],
          ['URL', table.url],
          ['Rows', table.rowCount],
          ['Created at', table.createdAt],
          ['Expires at', table.expiresAt],
          ['Entities asked for', listed(filters.entities)],
          ['From', filters.from],
          ['To', filters.to],
          ['Latest row only', filters.latest_only],
          ['Columns asked for', listed(filters.columns)],
        ),
      }),
      Columns: part({
        table: [
          ['SQL column', 'Type', 'Dataset column', 'Title', 'Unit', 'Projection'],
          ...columns.map(({ column, isProjection, name, title, type, unit }) =>
            [column, type, name, title, unit, isProjection].map((value) => String(value ?? '')),
          ),
        ],
      }),
      ...noteParts(annotations),
      ...creditPart(credit),
    });
  }
  if (result.notice === undefined) expect(trailer).not.toMatch(/^> /m);
  else expect(readText(trailer)).toContain(`> ${result.notice}`);
  return result;
}

const plainTable = () => buildTable([numberColumn('n')], [['France', '2000', 1]]);

describe('a table', () => {
  it('is described in full on both surfaces', async () => {
    const caller = openCanvas().caller();
    const breakIn2010 = {
      entities: ['France', 'Kenya'],
      text: 'New *survey* | since 2010',
      timing: {
        from: { anchorDay: 14_610, endDay: 14_974, label: '2010', startDay: 14_610 },
        kind: 'break',
        to: { anchorDay: 14_610, endDay: 14_974, label: '2010', startDay: 14_610 },
      },
    } as const;
    const table = buildTable(
      [
        numberColumn('GDP per capita', {
          annotations: [breakIn2010],
          citation: 'Maddison (2023) – processed by Our World in Data',
          title: 'GDP | per *capita*',
          unit: '$ (2011)',
        }),
        numberColumn('gdp__projected', { role: 'projection', title: 'Projected GDP' }),
        textColumn('region', { role: 'label', title: 'World region' }),
      ],
      [
        ['France', '2000', 30_000, null, 'Europe'],
        ['France', '2020', 40_000, 41_000, 'Europe'],
        ['World', '2020', 15_000, null, null],
      ],
    );
    const filters = {
      columns: ['GDP per capita', 'gdp__projected', 'region'],
      entities: ['FRA', 'World'],
      from: '2000',
      latest_only: false,
      to: '2020',
    };
    const dataset = datasetOf(table, {
      dataset: 'gdp?view=real',
      note: 'In *international* dollars.',
      title: 'GDP <per> capita',
    });
    const { name } = await caller.stage(dataset, { columns: filters.columns, filters });

    const described = await describeTables(caller, { table: name });
    expect(described).not.toHaveProperty('notice');
    const [only, ...others] = described.tables;
    expect(others).toEqual([]);
    expect(only).toEqual({
      annotations: [
        {
          columns: ['GDP per capita'],
          entities: ['France'],
          from: '2010',
          text: 'New *survey* | since 2010',
          to: '2010',
        },
      ],
      columns: [
        { column: 'entity', type: 'VARCHAR' },
        { column: 'code', type: 'VARCHAR' },
        { column: 'kind', type: 'VARCHAR' },
        { column: 'is_former', type: 'BOOLEAN' },
        { column: 'time', type: 'VARCHAR' },
        { column: 'year', type: 'INTEGER' },
        {
          column: 'GDP_per_capita',
          isProjection: false,
          name: 'GDP per capita',
          title: 'GDP | per *capita*',
          type: 'DOUBLE',
          unit: '$ (2011)',
        },
        {
          column: 'gdp__projected',
          isProjection: true,
          name: 'gdp__projected',
          title: 'Projected GDP',
          type: 'DOUBLE',
        },
        {
          column: 'region',
          isProjection: false,
          name: 'region',
          title: 'World region',
          type: 'VARCHAR',
        },
      ],
      createdAt: '2026-12-22T12:00:00.000Z',
      credit: {
        citations: [
          {
            columns: ['GDP per capita'],
            text: 'Maddison (2023) – processed by Our World in Data',
          },
        ],
        license: 'CC BY 4.0',
        publisher: 'Our World in Data',
        url: 'https://ourworldindata.org/grapher/gdp?view=real',
      },
      dataset: 'gdp?view=real',
      expiresAt: '2026-12-22T13:00:00.000Z',
      filters,
      name,
      note: 'In *international* dollars.',
      rowCount: 3,
      title: 'GDP <per> capita',
      url: 'https://ourworldindata.org/grapher/gdp?view=real',
    });
  });

  it('has no more than there is to say', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(plainTable());
    const [table] = (await describeTables(caller, { table: name })).tables;
    expect(table).toMatchObject({ annotations: [], filters: {} });
    expect(table).not.toHaveProperty('note');
    expect(table?.columns.at(-1)).toEqual({
      column: 'n',
      isProjection: false,
      name: 'n',
      title: 'n',
      type: 'DOUBLE',
    });
  });
});

describe('without a table', () => {
  it.each([{}, { table: '' }, { table: '  ' }])(
    'given %j, every one is listed, newest first',
    async (input) => {
      const caller = openCanvas().caller();
      const first = await caller.stage(plainTable());
      vi.setSystemTime(NOW + 1000);
      const second = await caller.stage(plainTable());
      const { notice, tables } = await describeTables(caller, input);
      expect(tables.map(({ name }) => name)).toEqual([second.name, first.name]);
      expect(notice).toBeUndefined();
    },
  );

  it('says how to make one when there is none', async () => {
    const { notice, tables } = await describeTables(openCanvas().caller());
    expect(tables).toEqual([]);
    expect(notice).toMatch(
      /^No table is staged\. Call globalstats_get_data with stage set to true/,
    );
  });
});

describe('an error', () => {
  const recoveryOf = (reason: string) =>
    dataframeDescribeTool.errors?.find((entry) => entry.reason === reason)?.recovery;

  it('says the table has to be named where strangers share one canvas', async () => {
    const caller = openCanvas({ canListTables: false }).caller();
    const { name } = await caller.stage(plainTable());
    const { error, text } = await caller.refusal(dataframeDescribeTool, {});
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data).toMatchObject({
      reason: 'table_required',
      recovery: { hint: recoveryOf('table_required') },
    });
    expect(readText(text)).toContain(error.message);
    expect(readText(text)).toContain(recoveryOf('table_required'));
    expect(`${text}${JSON.stringify(error)}`).not.toContain(name);

    const { tables } = await describeTables(caller, { table: name });
    expect(tables.map((table) => table.name)).toEqual([name]);
  });

  it('is the same for a table that never was and for another tenant’s', async () => {
    const { caller } = openCanvas();
    const { name } = await caller('owner').stage(plainTable());
    const stranger = caller('stranger');
    await stranger.stage(plainTable());
    const seen = [];
    for (const table of [name, 'df_AAAAA_BBBBB']) {
      const { error, text } = await stranger.refusal(dataframeDescribeTool, { table });
      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data).toMatchObject({
        reason: 'missing_table',
        recovery: { hint: recoveryOf('missing_table') },
      });
      expect(readText(text)).toContain(recoveryOf('missing_table'));
      expect(text).toContain(table);
      expectNoEngineText(`${text}${JSON.stringify(error)}`);
      seen.push(`${text}${JSON.stringify(error)}`.replaceAll(table, 'TABLE'));
    }
    expect(seen[0]).toBe(seen[1]);
  });

  it('is of the input for a name over 200 characters', async () => {
    const caller = openCanvas().caller();
    const failWith = async (length: number) =>
      (await caller.refusal(dataframeDescribeTool, { table: 'x'.repeat(length) })).error.code;
    expect(await failWith(200)).toBe(JsonRpcErrorCode.NotFound);
    expect(await failWith(201)).toBe(JsonRpcErrorCode.InvalidParams);
  });

  it('is declared for these reasons and no other', () => {
    expect(dataframeDescribeTool.errors?.map(({ reason }) => reason)).toEqual([
      'missing_table',
      'table_required',
    ]);
  });
});
