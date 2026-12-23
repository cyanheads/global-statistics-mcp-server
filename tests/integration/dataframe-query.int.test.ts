/**
 * @fileoverview Tests for globalstats_dataframe_query as a caller sees it: both surfaces of a
 * result, the credit in it, its limits, and every declared error.
 * @module tests/integration/dataframe-query.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { buildTable, numberColumn } from '../helpers/build-table.js';
import { type CreditResult, creditPart, labeled, part } from '../helpers/expected-parts.js';
import { readParts, readText } from '../helpers/markdown-reader.js';
import {
  type Caller,
  datasetOf,
  expectNoEngineText,
  holdDeadline,
  openCanvas,
  whenBegun,
} from '../helpers/sql-canvas.js';
import { failOnUnhandledRejections } from '../helpers/virtual-time.js';

/** What `structuredContent` holds when the query succeeds. */
interface Queried {
  readonly cap: number;
  readonly columns: string[];
  readonly notice?: string;
  readonly rowCount: number;
  readonly rows: Record<string, unknown>[];
  readonly shown: number;
  readonly sources: {
    readonly credit: CreditResult;
    readonly dataset: string;
    readonly table: string;
    readonly title: string;
    readonly url: string;
  }[];
  readonly truncated: boolean;
}

const UN = 'UN, World Population Prospects (2024) – processed by Our World in Data';
const MADDISON = 'Bolt and van Zanden (2023) – with minor processing by Our World in Data';

// Most tests here only read, and share these two tables. One that needs another canvas opens it.
const caller = openCanvas({}, afterAll).caller();
let life: string;
let gdp: string;

async function stageBoth(who: Caller): Promise<[life: string, gdp: string]> {
  const lifeTable = buildTable(
    [numberColumn('life', { citation: UN })],
    [
      ['France', '2000', 79],
      ['France', '2020', 82],
      ['Kenya', '2000', 52],
      ['Kenya', '2020', 62],
      ['World', '2000', 66],
    ],
  );
  const gdpTable = buildTable(
    [numberColumn('gdp', { citation: MADDISON })],
    [
      ['France', '2000', 30_000],
      ['Kenya', '2000', 3000],
      ['Kenya', '2020', 4500],
    ],
  );
  const staged = [
    await who.stage(datasetOf(lifeTable, { dataset: 'life', title: 'Life *expectancy*' })),
    await who.stage(datasetOf(gdpTable, { dataset: 'gdp?view=real', title: 'GDP per capita' })),
  ] as const;
  return [staged[0].name, staged[1].name];
}

beforeAll(async () => {
  [life, gdp] = await stageBoth(caller);
});

failOnUnhandledRejections();

/** Every cell of a result that holds nothing but numbers, plain text and nulls. */
const plainCell = (value: unknown): string => (value === null ? '' : String(value));

/** Runs a query that must succeed, and checks that both surfaces hold the same. */
async function query(
  input: Record<string, unknown>,
  showCell: (value: unknown) => string = plainCell,
): Promise<Queried> {
  const { result, text } = await caller.answer<Queried>(dataframeQueryTool, input);
  const [body = '', trailer = ''] = text.split('\n\n\n');
  const [head = '', ...sources] = body.split(/^(?=## Source of )/m);
  const { columns, notice, rows } = result;

  expect(readParts(`# Result\n${head}`)).toEqual({
    Result: part({
      fields: labeled(['Rows', result.rowCount]),
      paragraphs: [
        rows.length === 0
          ? `No rows. Columns: ${columns.join(', ')}`
          : "A blank cell is null, and '' is an empty text.",
      ],
      table:
        rows.length === 0
          ? []
          : [columns, ...rows.map((row) => columns.map((column) => showCell(row[column])))],
    }),
  });
  expect(sources).toHaveLength(result.sources.length);
  for (const [index, { credit, dataset, table, title, url }] of result.sources.entries()) {
    expect(readParts(sources[index] ?? '')).toEqual({
      [`Source of ${table}`]: part({
        fields: labeled(['Title', title], ['Dataset', dataset], ['URL', url]),
      }),
      ...creditPart(credit),
    });
  }
  expect(trailer).toContain(`**More rows matched:** ${result.truncated}`);
  expect(trailer).toContain(`**Rows shown:** ${result.shown}`);
  expect(trailer).toContain(`**Row limit:** ${result.cap}`);
  if (notice === undefined) expect(trailer).not.toMatch(/^> /m);
  else expect(readText(trailer)).toContain(`> ${notice}`);
  return result;
}

describe('a result', () => {
  it('joins and aggregates, and credits every table it read', async () => {
    const result = await query({
      sql: `SELECT l.entity, avg(l.life) AS life, sum(g.gdp) AS gdp, count(*) AS n
        FROM ${life} l JOIN ${gdp} g USING (code, year) GROUP BY l.entity ORDER BY l.entity`,
    });
    const url = (dataset: string) => `https://ourworldindata.org/grapher/${dataset}`;
    const credit = (dataset: string, column: string, text: string) => ({
      citations: [{ columns: [column], text }],
      license: 'CC BY 4.0',
      publisher: 'Our World in Data',
      url: url(dataset),
    });
    expect(result).toEqual({
      cap: 100,
      columns: ['entity', 'life', 'gdp', 'n'],
      rowCount: 2,
      rows: [
        { entity: 'France', gdp: 30_000, life: 79, n: '1' },
        { entity: 'Kenya', gdp: 7500, life: 57, n: '2' },
      ],
      shown: 2,
      sources: expect.arrayContaining([
        {
          credit: credit('life', 'life', UN),
          dataset: 'life',
          table: life,
          title: 'Life *expectancy*',
          url: url('life'),
        },
        {
          credit: credit('gdp?view=real', 'gdp', MADDISON),
          dataset: 'gdp?view=real',
          table: gdp,
          title: 'GDP per capita',
          url: url('gdp?view=real'),
        },
      ]),
      truncated: false,
    });
    expect(result.sources).toHaveLength(2);
  });

  it('credits no table that is only mentioned', async () => {
    const { sources } = await query({ sql: `SELECT '${gdp}' AS name FROM ${life} -- ${gdp}` });
    expect(sources.map(({ table }) => table)).toEqual([life]);
    expect((await query({ sql: 'SELECT 1 AS one' })).sources).toEqual([]);
  });

  it('numbers a column name that comes twice', async () => {
    const sql = `SELECT l.year, g.year, l.life, g.year FROM ${life} l JOIN ${gdp} g USING (code)
      WHERE code = 'FRA' ORDER BY ALL`;
    const { columns, rows } = await query({ sql });
    expect(columns).toEqual(['year', 'year:1', 'life', 'year:2']);
    expect(rows).toEqual([
      { life: 79, year: 2000, 'year:1': 2000, 'year:2': 2000 },
      { life: 82, year: 2020, 'year:1': 2000, 'year:2': 2000 },
    ]);
  });

  it('shows every kind of value, and none as Markdown', async () => {
    const show = (value: unknown): string => {
      if (value === '') return "''";
      return typeof value === 'object' && value !== null ? JSON.stringify(value) : plainCell(value);
    };
    const sql = `SELECT 'a|b' AS "x|y", E'one\ntwo' AS breaks, '*bold* [link](https://example.com)' AS marks,
      '\`code\`' AS ticks, '' AS empty, NULL AS missing, true AS yes, 1e300 AS big, [1, 2] AS list,
      {'k': 'a|b'} AS struct, DATE '2020-01-02' AS day, 9007199254740993 AS whole`;
    const { rows } = await query({ sql }, show);
    expect(rows).toEqual([
      {
        big: 1e300,
        breaks: 'one\ntwo',
        day: '2020-01-02',
        empty: '',
        list: [1, 2],
        marks: '*bold* [link](https://example.com)',
        missing: null,
        struct: { k: 'a|b' },
        ticks: '`code`',
        whole: '9007199254740993',
        'x|y': 'a|b',
        yes: true,
      },
    ]);
  });
});

describe('a former state', () => {
  let people: string;

  beforeAll(async () => {
    const table = buildTable(
      [numberColumn('population')],
      [
        // Of the countries that replaced the USSR, only Russia has a value for 1950.
        ...([
          ['USSR', '1950', 90],
          ['Russia', '1950', 50],
          ['Germany', '1950', 28],
          ['World', '1950', 118],
        ] as const),
        ...([
          ['USSR', '1980', 100],
          ['Russia', '1980', 60],
          ['Ukraine', '1980', 40],
          ['Germany', '1980', 30],
          ['Scotland', '1980', 5],
          ['World', '1980', 130],
        ] as const),
      ],
    );
    people = (await caller.stage(table)).name;
  });

  it('is left out by the example in the description of sql, which so agrees with World', async () => {
    const { description = '' } = dataframeQueryTool.input.shape.sql;
    const [example = ''] = /SELECT year.*?GROUP BY year/.exec(description) ?? [];
    const sql = `${example.replace('df_AB12C_DE34F', people)} ORDER BY year`;
    const { rows } = await query({ sql });
    // Without the mark, 1980 would come to 230. For 1950 it is short of World, as the text says.
    expect(rows).toEqual([
      { 'sum(population)': 78, year: 1950 },
      { 'sum(population)': 130, year: 1980 },
    ]);
    expect(description).toContain(
      "Former states such as the USSR have kind country too, often for the same years as the countries that replaced them, so leave them out of a sum. Compare the sum with World's row: it falls short for years when a successor has no value yet.",
    );
  });

  it('is told apart by a value that is true or false on both surfaces, and never null', async () => {
    const marks = await query({
      sql: `SELECT entity, kind, is_former FROM ${people} WHERE year = 1980 ORDER BY entity`,
    });
    expect(marks.rows).toEqual([
      { entity: 'Germany', is_former: false, kind: 'country' },
      { entity: 'Russia', is_former: false, kind: 'country' },
      { entity: 'Scotland', is_former: false, kind: 'other' },
      { entity: 'USSR', is_former: true, kind: 'country' },
      { entity: 'Ukraine', is_former: false, kind: 'country' },
      { entity: 'World', is_former: false, kind: 'aggregate' },
    ]);
    const others = await query({
      sql: `SELECT entity FROM ${people} WHERE NOT is_former AND kind <> 'country' ORDER BY ALL`,
    });
    expect(others.rows.map(({ entity }) => entity)).toEqual(['Scotland', 'World', 'World']);
    const only = await query({ sql: `SELECT DISTINCT entity FROM ${people} WHERE is_former` });
    expect(only.rows).toEqual([{ entity: 'USSR' }]);
  });

  it('can be grouped by and counted', async () => {
    const grouped = await query({
      sql: `SELECT is_former, count(*) AS n, sum(population) AS people FROM ${people}
        WHERE kind = 'country' GROUP BY is_former ORDER BY is_former`,
    });
    expect(grouped.rows).toEqual([
      { is_former: false, n: '5', people: 208 },
      { is_former: true, n: '2', people: 190 },
    ]);
    const counted = await query({
      sql: `SELECT count(*) FILTER (WHERE is_former) AS former, count(is_former) AS marked,
        bool_or(is_former) AS any_former, count(*) AS n FROM ${people}`,
    });
    expect(counted.rows).toEqual([{ any_former: true, former: '2', marked: '10', n: '10' }]);
  });
});

describe('the number of rows', () => {
  it('is cut to the limit with a notice, and the rest can be read', async () => {
    const sql = `SELECT entity, year FROM ${life} ORDER BY entity, year`;
    const first = await query({ limit: 2, sql });
    expect(first).toMatchObject({ cap: 2, rowCount: 2, shown: 2, truncated: true });
    expect(first.notice).toBe(
      'More rows matched. Raise limit, or read on with ORDER BY, LIMIT and OFFSET in the SQL.',
    );
    const rest = await query({ sql: `${sql} LIMIT 10 OFFSET 2` });
    expect(rest).toMatchObject({ rowCount: 3, truncated: false });
    expect([...first.rows, ...rest.rows].map(({ entity, year }) => `${entity} ${year}`)).toEqual([
      ...['France 2000', 'France 2020', 'Kenya 2000', 'Kenya 2020', 'World 2000'],
    ]);
  });

  it('is not cut when it equals the limit', async () => {
    const result = await query({ limit: 5, sql: `FROM ${life}` });
    expect(result).toMatchObject({ cap: 5, rowCount: 5, shown: 5, truncated: false });
    expect(result).not.toHaveProperty('notice');
  });

  it('defaults to 100', async () => {
    const result = await query({ sql: 'SELECT range AS n FROM range(101)' });
    expect(result).toMatchObject({ cap: 100, rowCount: 100, truncated: true });
  });

  it('is at most 5,000, whatever is asked for', async () => {
    const sql = 'SELECT 1 AS n FROM range(5001)';
    const { result } = await caller.answer<Queried>(dataframeQueryTool, { limit: 1e20, sql });
    expect(result).toMatchObject({ cap: 5000, rowCount: 5000, shown: 5000, truncated: true });
    expect(result.rows).toHaveLength(5000);
    expect(result.notice).toBe(
      'limit 100000000000000000000 is above the maximum of 5000, so 5000 was used. More rows matched. Read on with ORDER BY, LIMIT and OFFSET in the SQL.',
    );
  });

  it('is refused above 5,000 when the operator turned the clamp off', async () => {
    vi.resetModules();
    vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', 'false');
    try {
      const strict = await import('@/mcp-server/tools/definitions/dataframe-query.tool.js');
      for (const limit of [5001, 1e20]) {
        const { error } = await caller.refusal(strict.dataframeQueryTool, {
          limit,
          sql: 'SELECT 1',
        });
        expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      }
      expect(strict.dataframeQueryTool.input.parse({ limit: 5000, sql: 'SELECT 1' }).limit).toBe(
        5000,
      );
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('can be none, which still names the columns and the source', async () => {
    const sql = `SELECT entity, life FROM ${life} WHERE year = 1900`;
    const result = await query({ sql });
    expect(result).toMatchObject({
      columns: ['entity', 'life'],
      rowCount: 0,
      rows: [],
      shown: 0,
      truncated: false,
    });
    expect(result.sources.map(({ table }) => table)).toEqual([life]);
    expect(result.notice).toMatch(/^The query ran and no row matched\./);
  });
});

describe('the input', () => {
  it.each([
    ['no SQL', {}],
    ['empty SQL', { sql: '' }],
    ['SQL over 10,000 characters', { sql: `SELECT 1 ${' '.repeat(9992)}` }],
    ['a limit of 0', { limit: 0, sql: 'SELECT 1' }],
    ['half a row', { limit: 1.5, sql: 'SELECT 1' }],
  ])('is refused with %s', async (_, input) => {
    const { error } = await caller.refusal(dataframeQueryTool, input);
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
  });

  it('takes SQL of 10,000 characters', async () => {
    const sql = `SELECT 1 AS n ${' '.repeat(9986)}`;
    expect(sql).toHaveLength(10_000);
    expect((await query({ sql })).rows).toEqual([{ n: 1 }]);
  });
});

describe('an error', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ENDLESS = 'SELECT count(*) FROM range(1000000000000) r WHERE hash(r.range) = 1';

  /** What leads to each reason, on a canvas that is set up for it. */
  const CAUSES: Record<
    string,
    {
      code: number;
      message: RegExp;
      /** Runs once the tables are staged. */
      prepare?: () => void;
      setup?: Parameters<typeof openCanvas>[0];
      sql: string;
    }
  > = {
    missing_table: {
      code: JsonRpcErrorCode.NotFound,
      message: /No table named df_AAAAA_BBBBB is staged/,
      sql: 'SELECT * FROM df_AAAAA_BBBBB',
    },
    sql_not_allowed: {
      code: JsonRpcErrorCode.ValidationError,
      message: /not a SELECT/,
      sql: 'DROP TABLE {life}',
    },
    invalid_sql: {
      code: JsonRpcErrorCode.ValidationError,
      message: /no column lief\. df_\w+ has entity, code, kind, is_former, time, year, life\./,
      sql: 'SELECT lief FROM {life}',
    },
    sql_execution_error: {
      code: JsonRpcErrorCode.ValidationError,
      message: /column entity could not be converted/,
      sql: 'SELECT entity::DATE FROM {life}',
    },
    query_timeout: {
      code: JsonRpcErrorCode.Timeout,
      message: /did not finish within 30 seconds/,
      prepare: () => whenBegun(holdDeadline().pass),
      sql: ENDLESS,
    },
    result_too_large: {
      code: JsonRpcErrorCode.ValidationError,
      message: /more than 0\.0005 MB of memory/,
      setup: { limits: { resultBytes: 500 } },
      sql: 'SELECT entity, kind, life FROM {life}',
    },
    sql_busy: {
      code: JsonRpcErrorCode.RateLimited,
      message: /Other queries are running/,
      setup: { limits: { concurrentQueries: 0, queuedQueries: 0 } },
      sql: 'SELECT entity FROM {life}',
    },
    query_out_of_memory: {
      code: JsonRpcErrorCode.DatabaseError,
      message: /more memory/,
      setup: { memoryLimitMb: 40 },
      sql: 'SELECT list(range ORDER BY hash(range)) FROM range(20000000)',
    },
  };

  it('is one of those with a cause here', () => {
    const declared = dataframeQueryTool.errors?.map(({ reason }) => reason);
    expect(Object.keys(CAUSES).sort()).toEqual(declared?.toSorted());
  });

  it.each(Object.keys(CAUSES))(
    'of %s says the same on both surfaces, in this server’s words',
    async (reason) => {
      const { code, message, prepare, setup = {}, sql } = CAUSES[reason] ?? expect.fail();
      const own = openCanvas(setup).caller();
      const [table] = await stageBoth(own);
      prepare?.();
      const { error, text } = await own.refusal(dataframeQueryTool, {
        sql: sql.replace('{life}', table),
      });
      const recovery = dataframeQueryTool.errors?.find(
        (entry) => entry.reason === reason,
      )?.recovery;
      expect(error.code).toBe(code);
      expect(error.data).toMatchObject({ reason, recovery: { hint: recovery } });
      expect(error.message).toMatch(message);
      const shown = readText(text);
      expect(shown).toContain(error.message);
      expect(shown).toContain(recovery);
      expectNoEngineText(`${JSON.stringify(error)} ${text}`);
    },
  );

  it('is none of them when the caller cancelled', async () => {
    const own = openCanvas().caller();
    await stageBoth(own);
    const { error } = await own.refusal(dataframeQueryTool, { sql: ENDLESS }, AbortSignal.abort());
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(error.data?.reason).toBeUndefined();
  });

  it('comes from the tool itself when nothing was ever staged', async () => {
    const own = openCanvas().caller();
    const { error } = await own.refusal(dataframeQueryTool, { sql: 'SELECT 1' });
    expect(error.data).toMatchObject({ reason: 'missing_table', tables: [] });
    expect(error.message).toMatch(/^No table is staged/);
  });
});
