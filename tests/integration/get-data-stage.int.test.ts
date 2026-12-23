/**
 * @fileoverview Tests for the `stage` input of globalstats_get_data: what gets into the table, what
 * the result says about it, and that nothing else in the result changes.
 * @module tests/integration/get-data-stage.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataframeDescribeTool } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getDataTool } from '@/mcp-server/tools/definitions/get-data.tool.js';
import { initChartService } from '@/services/owid/chart-service.js';
import { initDatasetService } from '@/services/owid/dataset-service.js';
import { initIndicatorService } from '@/services/owid/indicator-service.js';
import { OwidClient } from '@/services/owid/owid-client.js';
import { noticeOf, serveChart } from '../helpers/dataset-tool.js';
import { type DataResult, expectSameData } from '../helpers/expected-data.js';
import { labeled, part } from '../helpers/expected-parts.js';
import { FakeUpstream, json } from '../helpers/fake-upstream.js';
import { readParts, readText } from '../helpers/markdown-reader.js';
import { fixtureJson, recordPath, serveOwid } from '../helpers/owid-site.js';
import { COWS, serveCows } from '../helpers/small-chart.js';
import { type Caller, expectNoEngineText, openCanvas } from '../helpers/sql-canvas.js';
import { failOnUnhandledRejections } from '../helpers/virtual-time.js';

/** What `structuredContent` holds, with the table a call can stage. */
interface StagedResult extends DataResult {
  readonly table?: {
    readonly columns: { readonly column: string; readonly name: string }[];
    readonly expiresAt: string;
    readonly name: string;
    readonly rowCount: number;
  };
}

const VS_GDP = 'life-expectancy-vs-gdp-per-capita';
const POPULATION = 'population-with-un-projections';
const ESTIMATES = 'population__sex_all__age_all__variant_estimates';
const PROJECTED = 'population__sex_all__age_all__variant_medium__projected';

let upstream: FakeUpstream;

beforeEach(() => {
  // Only the clock is faked. The engine works on real threads.
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12), toFake: ['Date'] });
  upstream = serveOwid(new FakeUpstream().install());
  const client = new OwidClient({ version: '1.2.3' });
  initDatasetService(initChartService(client), initIndicatorService(client));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

failOnUnhandledRejections();

/** Reads data, and checks that both surfaces hold the same, the table included. */
async function getData(caller: Caller, input: Record<string, unknown>): Promise<StagedResult> {
  const { result, text } = await caller.answer<StagedResult>(getDataTool, input);
  const { table, ...rest } = result;
  const [, section = ''] = /^(### Table [\s\S]*?)(?=^#)/m.exec(text) ?? [];
  expectSameData({ result: rest, text: text.replace(section, '') });
  expect(noticeOf({ result, text })).toBe(result.notice);
  if (!table) expect(section).toBe('');
  else {
    expect(readParts(section)).toEqual({
      [`Table ${table.name}`]: part({
        fields: labeled(['Rows', table.rowCount], ['Expires at', table.expiresAt]),
        table: [
          ['SQL column', 'Dataset column'],
          ...table.columns.map(({ column, name }) => [column, name]),
        ],
      }),
    });
  }
  return result;
}

/** Stages rows that must be there, and gives the table with the rest of the result. */
async function stage(caller: Caller, input: Record<string, unknown>) {
  const { table, ...result } = await getData(caller, { ...input, stage: true });
  if (!table) throw new Error(`No table was staged: ${result.notice}`);
  return { result, table };
}

describe('staging', () => {
  it('loads every row that matches, whatever the page holds', async () => {
    const caller = openCanvas().caller();
    const { result, table } = await stage(caller, { dataset: 'life-expectancy', limit: 3 });
    expect(result).toMatchObject({ nextOffset: 3, totalCount: 20 });
    expect(result.rows).toHaveLength(3);
    expect(table).toEqual({
      columns: [{ column: 'life_expectancy_0', name: 'life_expectancy_0' }],
      expiresAt: '2026-12-22T13:00:00.000Z',
      name: expect.stringMatching(/^df_[A-Z0-9]{5}_[A-Z0-9]{5}$/),
      rowCount: 20,
    });
    expect(result.notice).toBe(
      `All 20 rows are in table ${table.name}. Call globalstats_dataframe_describe for its columns, then globalstats_dataframe_query.`,
    );
    const sql = `SELECT entity, code, kind, time, life_expectancy_0 AS years FROM ${table.name}
      WHERE year <= 1816 ORDER BY entity`;
    expect(await caller.rows(sql)).toEqual([
      { code: 'OWID_AFR', entity: 'Africa', kind: 'aggregate', time: '1770', years: 26.4 },
      { code: 'FRA', entity: 'France', kind: 'country', time: '1816', years: 40.1 },
      { code: 'OWID_WRL', entity: 'World', kind: 'aggregate', time: '1770', years: 28.5 },
    ]);
  });

  it('is offered while there are more rows than the page, and only then', async () => {
    const caller = openCanvas().caller();
    const short = await getData(caller, { dataset: 'life-expectancy', limit: 3 });
    expect(short).not.toHaveProperty('table');
    expect(short.notice).toBe(
      '20 rows match. Continue with offset 3, or set stage to query all of them with SQL.',
    );
    expect(await getData(caller, { dataset: 'life-expectancy', stage: false })).not.toHaveProperty(
      'notice',
    );
    expect(await caller.heldTables()).toEqual([]);
  });

  it.each([
    ['a later page', 18, /^All 20 rows are in table/],
    [
      'a page past the end',
      99,
      /^20 rows match, and offset 99 is past the last one\. .*All 20 rows are in table/,
    ],
  ])('loads all of them from %s too', async (_, offset, notice) => {
    const caller = openCanvas().caller();
    const { result, table } = await stage(caller, { dataset: 'life-expectancy', offset });
    expect(table.rowCount).toBe(20);
    expect(result.notice).toMatch(notice);
  });

  it('of one row is in the singular', async () => {
    const caller = openCanvas().caller();
    const input = { dataset: 'life-expectancy', entities: ['France'], from: '1900', to: '1900' };
    const { result, table } = await stage(caller, input);
    expect(result.notice).toContain(`The 1 row is in table ${table.name}.`);
  });

  it('makes no table of nothing', async () => {
    const caller = openCanvas().caller();
    const input = { dataset: 'life-expectancy', from: '2500', stage: true };
    const result = await getData(caller, input);
    expect(result).toMatchObject({ rows: [], totalCount: 0 });
    expect(result).not.toHaveProperty('table');
    expect(result.notice).toMatch(/^No row matched, so no table was staged\./);
    expect(await caller.heldTables()).toEqual([]);
  });
});

describe('the table', () => {
  it('has the rows and columns that were asked for, and says so when described', async () => {
    const caller = openCanvas().caller();
    const input = {
      columns: ['owid_region', 'mmr'],
      dataset: 'maternal-mortality',
      entities: ['USA', 'France'],
      from: '2003',
      to: '2010',
    };
    const { result, table } = await stage(caller, { ...input, limit: 1 });
    expect(result.totalCount).toBe(4);
    expect(table.columns).toEqual([
      { column: 'mmr', name: 'mmr' },
      { column: 'owid_region', name: 'owid_region' },
    ]);
    expect(
      await caller.rows(`SELECT entity, year, mmr, owid_region AS region FROM ${table.name}`),
    ).toEqual([
      { entity: 'France', mmr: 9.1977825, region: 'Europe', year: 2003 },
      { entity: 'France', mmr: 9.256813, region: 'Europe', year: 2010 },
      { entity: 'United States', mmr: 13.174967, region: 'North America', year: 2003 },
      { entity: 'United States', mmr: 14.075043, region: 'North America', year: 2010 },
    ]);

    const described = await caller.answer<{ tables: Record<string, unknown>[] }>(
      dataframeDescribeTool,
      { table: table.name },
    );
    const { dataset: _, ...filters } = input;
    expect(described.result.tables).toHaveLength(1);
    expect(described.result.tables[0]).toMatchObject({
      credit: result.credit,
      dataset: 'maternal-mortality',
      expiresAt: table.expiresAt,
      filters: { ...filters, latest_only: false },
      note: result.note,
      rowCount: 4,
      title: result.title,
      url: result.url,
    });
  });

  it('has the notes on all of its rows, and the page those on its own', async () => {
    const caller = openCanvas().caller();
    const { result, table } = await stage(caller, { dataset: 'maternal-mortality', limit: 1 });
    expect(result.rows[0]?.entity).toBe('France');
    expect(result.annotations).toEqual([]);
    const [described] = await caller.describe(table.name);
    expect(described?.annotations).toEqual([
      {
        columns: ['mmr'],
        entities: ['United States'],
        from: '2003',
        text: expect.stringContaining('change in measurement'),
        to: '2017',
      },
    ]);
  });

  it('has one row for each entity with latest_only, a projection if nothing was observed', async () => {
    serveChart(upstream, POPULATION);
    const caller = openCanvas().caller();
    const input = { dataset: POPULATION, from: '2024', latest_only: true };
    const { result, table } = await stage(caller, { ...input, limit: 1 });
    expect(result.totalCount).toBe(3);
    expect(table.columns.map(({ name }) => name)).toEqual([ESTIMATES, PROJECTED]);
    const [seen, expected] = table.columns.map(({ column }) => column);
    expect(
      await caller.rows(
        `SELECT entity, year, ${seen} seen, ${expected} expected FROM ${table.name}`,
      ),
    ).toEqual([
      { entity: 'France', expected: 66_650_804, seen: null, year: 2025 },
      {
        entity: 'Less developed regions, excluding China',
        expected: 5_497_029_461,
        seen: null,
        year: 2025,
      },
      { entity: 'World', expected: 8_231_613_067, seen: null, year: 2025 },
    ]);
  });

  it('of daily data has the first day of each period', async () => {
    const slug = 'daily-covid-cases-deaths-7-day-ra';
    serveChart(upstream, slug);
    const caller = openCanvas().caller();
    const { table } = await stage(caller, { dataset: slug, entities: ['France'] });
    const sql = `SELECT period_start, time, year, Cases FROM ${table.name} WHERE period_start > DATE '2021-01-01'`;
    expect(await caller.rows(sql)).toEqual([
      { Cases: 18_350.143, period_start: '2021-02-12', time: '2021-02-12', year: 2021 },
      { Cases: 18_350.143, period_start: '2021-02-13', time: '2021-02-13', year: 2021 },
    ]);
  });

  it('tells apart columns whose long names begin alike', async () => {
    const slug = 'poverty-comparable-surveys';
    serveChart(upstream, slug);
    const caller = openCanvas().caller();
    const { table } = await stage(caller, { dataset: slug });
    expect(table.rowCount).toBe(13);
    expect(new Set(table.columns.map(({ column }) => column))).toHaveProperty('size', 4);
    const counts = table.columns.map(
      ({ column, name }) => `count(${column}) AS "${name.slice(-1)}"`,
    );
    expect(await caller.rows(`SELECT ${counts.join(', ')} FROM ${table.name}`)).toEqual([
      { 0: '4', 1: '4', 2: '3', 9: '2' },
    ]);
  });

  it('starts with the same columns whatever was staged, and says which states are former', async () => {
    const daily = 'daily-covid-cases-deaths-7-day-ra';
    serveChart(upstream, VS_GDP);
    serveChart(upstream, daily);
    const record = fixtureJson('indicator-1118466.metadata.json');
    const [africa] = record.dimensions.entities.values;
    Object.assign(africa, { code: 'OWID_USS', name: 'USSR' });
    upstream.on(recordPath(1118466), json(record));
    const caller = openCanvas().caller();
    const startOf = async (input: Record<string, unknown>) => {
      const { table } = await stage(caller, input);
      const [described] = await caller.describe(table.name);
      const former = await caller.rows(
        `SELECT DISTINCT entity FROM ${table.name} WHERE is_former IS DISTINCT FROM false`,
      );
      return {
        former: former.map(({ entity }) => entity),
        start: described?.columns.flatMap(({ column, name, type }) =>
          name === undefined ? [`${column} ${type}`] : [],
        ),
      };
    };
    const start = [
      ...['entity VARCHAR', 'code VARCHAR', 'kind VARCHAR', 'is_former BOOLEAN'],
      ...['time VARCHAR', 'year INTEGER'],
    ];
    const whole = { former: ['USSR'], start };
    expect(await startOf({ dataset: VS_GDP })).toEqual(whole);
    expect(await startOf({ dataset: VS_GDP })).toEqual(whole);
    expect(await startOf({ columns: ['gdp_per_capita'], dataset: VS_GDP })).toEqual(whole);
    expect(await startOf({ dataset: VS_GDP, latest_only: true })).toEqual(whole);
    expect(await startOf({ dataset: 'indicator:1118466' })).toEqual(whole);
    expect(await startOf({ dataset: VS_GDP, entities: ['France'] })).toEqual({ former: [], start });
    expect(await startOf({ dataset: daily })).toEqual({
      former: [],
      start: [...start, 'period_start DATE'],
    });
  });

  it('gives a dataset column that is called is_former another name in SQL', async () => {
    const rows = ['USSR,OWID_USS,1980,1,9', 'Russia,RUS,1980,0,6'];
    serveCows(upstream, rows, { columns: { cows: {}, is_former: {} } });
    const caller = openCanvas().caller();
    // The rows spell it as the dataset does, and `getData` compares both surfaces.
    const { result, table } = await stage(caller, { dataset: COWS });
    expect(result.rows[0]?.values).toEqual({ cows: 0, is_former: 6 });
    expect(table.columns).toEqual([
      { column: 'cows', name: 'cows' },
      { column: 'is_former_2', name: 'is_former' },
    ]);
    expect(
      await caller.rows(`SELECT entity, is_former, is_former_2 FROM ${table.name} ORDER BY entity`),
    ).toEqual([
      { entity: 'Russia', is_former: false, is_former_2: 6 },
      { entity: 'USSR', is_former: true, is_former_2: 9 },
    ]);
  });

  it('of an indicator joins with one of a chart, and both are credited', async () => {
    const caller = openCanvas().caller();
    const life = await stage(caller, { dataset: 'indicator:1118466' });
    const deaths = await stage(caller, { dataset: 'maternal-mortality' });
    const [column] = life.table.columns.map((item) => item.column);
    const { result } = await caller.answer<{
      rows: object[];
      sources: { credit: object; dataset: string }[];
    }>(dataframeQueryTool, {
      sql: `SELECT entity, year, l.${column} AS years, mmr FROM ${life.table.name} l
        JOIN ${deaths.table.name} m USING (entity, code, year)`,
    });
    expect(result.rows).toEqual([{ entity: 'France', mmr: 9.361387, year: 2000, years: 79.0438 }]);
    expect(result.sources.map(({ dataset }) => dataset).sort()).toEqual([
      'indicator:1118466',
      'maternal-mortality',
    ]);
    for (const { result: read } of [life, deaths]) {
      expect(result.sources).toContainEqual(
        expect.objectContaining({ credit: read.credit, dataset: read.dataset }),
      );
    }
  });
});

describe('a table that can’t be staged', () => {
  const recoveryOf = (reason: string) =>
    getDataTool.errors?.find((entry) => entry.reason === reason)?.recovery;

  async function expectRefusal(caller: Caller, input: object, reason: string, code: number) {
    const { error, text } = await caller.refusal(getDataTool, { ...input, stage: true });
    const hint = recoveryOf(reason);
    expect(hint).toBeDefined();
    expect(error.code).toBe(code);
    expect(error.data).toMatchObject({ reason, recovery: { hint }, retryable: true });
    expect(readText(text)).toContain(error.message);
    expect(readText(text)).toContain(hint);
    expectNoEngineText(`${text}${JSON.stringify(error)}`);
    return error;
  }

  it('for want of room fails the call, which works for fewer rows or without stage', async () => {
    const caller = openCanvas({ limits: { rows: 12 } }).caller();
    await stage(caller, { dataset: 'maternal-mortality' });
    const input = { dataset: 'life-expectancy' };
    const { RateLimited } = JsonRpcErrorCode;
    const error = await expectRefusal(caller, input, 'stage_budget_exceeded', RateLimited);
    expect(error.data).toMatchObject({ inUse: 10, limit: 12, needed: 20 });
    expect((await getData(caller, input)).totalCount).toBe(20);
    const fewer = { ...input, entities: ['France'], from: '2000' };
    expect((await stage(caller, fewer)).table.rowCount).toBe(2);
  });

  it('for a fault fails the call and leaves nothing', async () => {
    const caller = openCanvas().caller();
    const set = caller.state.set.bind(caller.state);
    vi.spyOn(caller.state, 'set').mockImplementation(async (key, ...rest) => {
      if (key.startsWith('df-meta/')) throw new Error(`EACCES: ${process.cwd()}`);
      await set(key, ...rest);
    });
    const { ServiceUnavailable } = JsonRpcErrorCode;
    const input = { dataset: 'life-expectancy' };
    await expectRefusal(caller, input, 'staging_failed', ServiceUnavailable);
    expect(await caller.heldTables()).toEqual([]);
  });
});
