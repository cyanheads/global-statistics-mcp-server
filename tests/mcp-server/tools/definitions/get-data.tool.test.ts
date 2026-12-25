/**
 * @fileoverview Tests for the rows of globalstats_get_data: paging, periods, entities, columns and
 * the latest value, on datasets as Our World in Data serves them.
 * @module tests/mcp-server/tools/definitions/get-data.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDataTool } from '@/mcp-server/tools/definitions/get-data.tool.js';
import * as canvasBridge from '@/services/canvas/canvas-bridge.js';
import { currentCountries } from '@/services/owid/regions.js';
import {
  answer,
  noticeOf,
  refusal,
  serveChart,
  type ToolInput,
  withOwid,
} from '../../../helpers/dataset-tool.js';
import { type DataResult, readData, rowNames } from '../../../helpers/expected-data.js';
import { csv, status } from '../../../helpers/fake-upstream.js';
import { readText } from '../../../helpers/markdown-reader.js';
import {
  csvFixture,
  csvPath,
  fixtureText,
  jsonFixture,
  lookupPath,
  metadataPath,
  SOLAR,
} from '../../../helpers/owid-site.js';
import { COWS, serveCows } from '../../../helpers/small-chart.js';
import { failOnUnhandledRejections } from '../../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

/** A CSV fixture's lines as cells. Only entity names are ever quoted in these files. */
const csvCells = (file: string) =>
  fixtureText(file)
    .trim()
    .split('\n')
    .map((line) => {
      const [, quoted, rest = ''] = /^"([^"]*)",(.*)$/.exec(line) ?? [];
      return quoted === undefined ? line.split(',') : [quoted, ...rest.split(',')];
    });

const VS_GDP = 'life-expectancy-vs-gdp-per-capita';
const POPULATION = 'population-with-un-projections';
const ESTIMATES = 'population__sex_all__age_all__variant_estimates';
const PROJECTED = 'population__sex_all__age_all__variant_medium__projected';
const DAILY = 'daily-covid-cases-deaths-7-day-ra';

describe('a page of rows', () => {
  /** Follows `nextOffset` to the end. */
  async function readAll(input: ToolInput, limit: number) {
    const rows: DataResult['rows'] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page: DataResult = await readData({ ...input, limit, offset });
      expect(page.rows.length).toBeLessThanOrEqual(limit);
      rows.push(...page.rows);
      offset = page.nextOffset;
    }
    return rows;
  }

  it('and those after it hold every value of the file once, in its order', async () => {
    const [, ...lines] = csvCells('life-expectancy.csv');
    expect(lines).toHaveLength(20);
    for (const limit of [7, 10, 20, 100]) {
      const rows = await readAll({ dataset: 'life-expectancy' }, limit);
      expect(
        rows.map(({ code = '', entity, time, values }) => [
          ...[entity, code, time],
          String(values.life_expectancy_0),
        ]),
      ).toEqual(lines);
    }
    // One download, however many pages.
    expect(upstream().requests).toHaveLength(4);
  });

  it('and those after it hold the named entities’ rows once, by name whatever the order', async () => {
    const rows = await readAll({ dataset: 'life-expectancy', entities: ['World', 'FRA'] }, 3);
    expect(rowNames({ rows })).toEqual([
      ...['France 1816', 'France 1900', 'France 1950', 'France 2000', 'France 2023'],
      ...['World 1770', 'World 1900', 'World 1950', 'World 2000', 'World 2023'],
    ]);
  });

  it('says how many rows match and where the next page starts', async () => {
    const page = await readData({ dataset: 'life-expectancy', limit: 4 });
    expect(page).toMatchObject({ nextOffset: 4, totalCount: 20 });
    expect(page.notice).toMatch(/^20 rows match\. Continue with offset 4/);

    const middle = await readData({ dataset: 'life-expectancy', limit: 4, offset: 12 });
    expect(middle).toMatchObject({ nextOffset: 16, totalCount: 20 });
    expect(middle.notice).toMatch(/^20 rows match\. Continue with offset 16/);
  });

  it('that ends with the last row offers no other', async () => {
    const page = await readData({ dataset: 'life-expectancy', limit: 4, offset: 16 });
    expect(rowNames(page)).toEqual(['World 1900', 'World 1950', 'World 2000', 'World 2023']);
    expect(page).not.toHaveProperty('nextOffset');
    expect(page.notice).toBeUndefined();
  });

  it.each([20, 5000])('past the end gives the row count: offset %i', async (offset) => {
    const page = await readData({ dataset: 'life-expectancy', offset });
    expect(page).toMatchObject({ rows: [], totalCount: 20 });
    expect(page).not.toHaveProperty('nextOffset');
    expect(page.notice).toMatch(/^20 rows match, and offset \d+ is past the last one/);
    expect(page.notice).toContain(`offset ${offset} `);
  });

  it('defaults to 100 rows, and serves a limit over 5,000 at 5,000 with a notice', async () => {
    const lines = Array.from({ length: 5003 }, (_, index) => `Aruba,ABW,${index - 3000},${index}`);
    const file = ['entity,code,year,life_expectancy_0', ...lines].join('\n');
    upstream().on(csvPath('life-expectancy'), csv([file]));
    const ask = async (limit?: number) => {
      const data = await answer<DataResult>(getDataTool, { dataset: 'life-expectancy', limit });
      const { nextOffset, rows, totalCount } = data.result;
      expect(totalCount).toBe(5003);
      expect(nextOffset).toBe(rows.length);
      return { count: rows.length, last: rows.at(-1)?.time, notice: noticeOf(data) };
    };
    expect(await ask()).toMatchObject({ count: 100, last: '-2901' });
    const clamped = await ask(6000);
    expect(clamped).toMatchObject({ count: 5000, last: '1999' });
    expect(clamped.notice).toContain('6000');
    expect(clamped.notice).toMatch(/\b5000\b/);
    const exact = await ask(5000);
    expect(exact.count).toBe(5000);
    expect(exact.notice).toMatch(/^5003 rows match\. Continue with offset 5000/);
  });

  it('is refused over 5,000 rows when the operator turned the clamp off', async () => {
    vi.resetModules();
    vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', 'false');
    try {
      const strict = await import('@/mcp-server/tools/definitions/get-data.tool.js');
      const input = { dataset: 'life-expectancy', limit: 5001 };
      const { structuredContent } = await runToolContract(strict.getDataTool, input);
      expect(structuredContent).toMatchObject({ error: { code: JsonRpcErrorCode.InvalidParams } });
      expect(upstream().requests).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it.each([
    [{ limit: 0 }],
    [{ limit: 1.5 }],
    [{ offset: -1 }],
    [{ offset: 0.5 }],
    [{ entities: Array(501).fill('France') }],
    [{ from: 'last year' }],
    [{ to: '2020-1' }],
    [{ from: '2020-01-01T00:00' }],
  ])('is refused for %j before any request', async (input) => {
    const { error } = await refusal(getDataTool, { dataset: 'life-expectancy', ...input });
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(upstream().requests).toHaveLength(0);
  });

  it('takes blank and empty inputs as unset', async () => {
    const input = { columns: [], dataset: 'life-expectancy', entities: [], from: '', to: ' ' };
    const page = await readData(input);
    expect(page.totalCount).toBe(20);
    expect(page).not.toHaveProperty('changes');
  });
});

describe('a period', () => {
  const years = (input: ToolInput) =>
    readData({ dataset: 'life-expectancy', entities: ['France'], ...input }).then((page) =>
      page.rows.map(({ time }) => time),
    );

  it('includes both ends', async () => {
    expect(await years({ from: '1900', to: '2000' })).toEqual(['1900', '1950', '2000']);
    expect(await years({ from: '1901' })).toEqual(['1950', '2000', '2023']);
    expect(await years({ to: '1899' })).toEqual(['1816']);
    expect(await years({ from: '1950', to: '1950' })).toEqual(['1950']);
  });

  it('reaches back before year 1', async () => {
    const lines = ['-10000', '-5000', '1', '2023'].map((year) => `France,FRA,${year},30`);
    const file = ['entity,code,year,life_expectancy_0', ...lines].join('\n');
    upstream().on(csvPath('life-expectancy'), csv([file]));
    expect(await years({ from: '-5000', to: '1' })).toEqual(['-5000', '1']);
    expect(await years({ to: '-1' })).toEqual(['-10000', '-5000']);
  });

  describe('of daily data', () => {
    const [JANUARY, FRIDAY, SATURDAY] = ['2020-01-09', '2021-02-12', '2021-02-13'];

    it.each([
      ['a day', { from: '2021-02-13' }, [SATURDAY]],
      ['a day at each end', { from: '2020-01-09', to: '2021-02-12' }, [JANUARY, FRIDAY]],
      ['a year, to its last day', { to: '2020' }, [JANUARY]],
      ['a year, from its first day', { from: '2021' }, [FRIDAY, SATURDAY]],
      ['a quarter', { from: '2020-Q1', to: '2020-Q1' }, [JANUARY]],
      ['a month', { from: '2021-02', to: '2021-02' }, [FRIDAY, SATURDAY]],
      ['a week, Monday to Sunday', { from: '2021-W06', to: '2021-W06' }, [FRIDAY, SATURDAY]],
      ['the week before', { to: '2021-W05' }, [JANUARY]],
      ['spellings of two kinds', { from: '2020', to: '2021-02-12' }, [JANUARY, FRIDAY]],
    ])('can be %s', async (_, input, days) => {
      serveChart(upstream(), DAILY);
      const page = await readData({ dataset: DAILY, entities: ['France'], ...input });
      expect(page.timeKind).toBe('day');
      expect(page.rows.map(({ time }) => time)).toEqual(days);
    });
  });

  describe.each([
    {
      cases: [
        [{ from: '2014-Q3', to: '2015-Q1' }, ['2014-Q4', '2015-Q1']],
        [{ from: '2014', to: '2014' }, ['2014-Q2', '2014-Q4']],
      ],
      finer: '2014-05',
      kind: 'quarter',
      times: ['2014-Q2', '2014-Q4', '2015-Q1'],
    },
    {
      cases: [
        [{ from: '2019-12', to: '2020-01' }, ['2019-12', '2020-01']],
        [{ from: '2019-Q4', to: '2019' }, ['2019-12']],
      ],
      finer: '2019-W01',
      kind: 'month',
      times: ['2019-01', '2019-12', '2020-01'],
    },
    {
      // Week 53 runs to 3 January 2010, and belongs to 2009 with its Thursday.
      cases: [
        [{ from: '2009-W53' }, ['2009-W53', '2010-W01']],
        [{ from: '2009', to: '2009' }, ['2009-W40', '2009-W53']],
        [{ from: '2010-01' }, ['2010-W01']],
      ],
      finer: '2009-12-31',
      kind: 'week',
      times: ['2009-W40', '2009-W53', '2010-W01'],
    },
    {
      cases: [
        [{ from: '1990', to: '1990' }, ['1990']],
        [{ from: '1995', to: '1995' }, []],
      ],
      finer: '1990-01',
      kind: 'decade',
      times: ['1980', '1990', '2000'],
    },
  ])('of data by $kind', ({ cases, finer, kind, times }) => {
    const input = { dataset: 'life-expectancy' };
    const serve = () => {
      const lines = times.map((time, index) => `France,FRA,${time},${index}`);
      const file = [`entity,code,${kind},life_expectancy_0`, ...lines].join('\n');
      upstream().on(csvPath('life-expectancy'), csv([file]));
    };

    it('takes its own spelling and coarser ones', async () => {
      serve();
      for (const [range, expected] of cases) {
        const page = await readData({ ...input, ...range });
        expect(page.timeKind).toBe(kind);
        expect(page.rows.map(({ time }) => time)).toEqual(expected);
      }
    });

    it('refuses a finer one, and shows how it writes a time', async () => {
      serve();
      const { error, text } = await refusal(getDataTool, { ...input, to: finer });
      expect(error.data).toMatchObject({ example: times[2], reason: 'invalid_time' });
      expect(readText(text)).toContain(
        `"${finer}" is finer than this dataset. This dataset writes times like ${times[2]}.`,
      );
    });
  });

  it('without a value anywhere names the nearest times and does not use them', async () => {
    const gap = await readData({ dataset: 'life-expectancy', from: '2001', to: '2001' });
    expect(gap).toMatchObject({ rows: [], totalCount: 0, withoutRows: [] });
    expect(gap.notice).toBe(
      'No entity has a value in this period. Values run from 1770 to 2023. The nearest times with values are 2000 and 2023.',
    );
    const early = await readData({ dataset: 'life-expectancy', to: '1700' });
    expect(early.notice).toBe(
      'No entity has a value in this period. Values run from 1770 to 2023.',
    );
  });

  it('without a value for a named entity gives that entity’s own times', async () => {
    const input = { dataset: 'life-expectancy', entities: ['World', 'France', 'Africa'] };
    const page = await readData({ ...input, from: '1800', to: '1820' });
    expect(rowNames(page)).toEqual(['France 1816']);
    expect(page.withoutRows).toEqual([
      {
        entity: 'Africa',
        first: '1770',
        last: '2023',
        nearestAfter: '1950',
        nearestBefore: '1770',
      },
      { entity: 'World', first: '1770', last: '2023', nearestAfter: '1900', nearestBefore: '1770' },
    ]);

    const france = { ...input, entities: ['France'] };
    const before = await readData({ ...france, to: '1800' });
    expect(before.withoutRows).toEqual([
      { entity: 'France', first: '1816', last: '2023', nearestAfter: '1816' },
    ]);
    expect(before.notice).toContain('withoutRows');
    const after = await readData({ ...france, from: '2024' });
    expect(after.withoutRows).toEqual([
      { entity: 'France', first: '1816', last: '2023', nearestBefore: '2023' },
    ]);
  });
});

describe('named entities', () => {
  it('are found by name, code or both, and read once', async () => {
    const page = await readData({
      dataset: 'life-expectancy',
      entities: ['france', 'FRA', 'fr', 'Less developed regions, excluding China'],
      from: '2023',
    });
    expect(page.rows).toEqual([
      {
        code: 'FRA',
        entity: 'France',
        kind: 'country',
        time: '2023',
        values: { life_expectancy_0: 83.3253 },
      },
      {
        entity: 'Less developed regions, excluding China',
        kind: 'aggregate',
        time: '2023',
        values: { life_expectancy_0: 70.2206 },
      },
    ]);
    expect(page.changes?.[0]?.results).toHaveLength(2);
    expect(page.unmatched).toEqual([]);
  });

  it('that are not there are listed beside the ones that are', async () => {
    const page = await readData({
      dataset: 'life-expectancy',
      entities: ['Wrld', 'Peru', 'France'],
    });
    expect(page.totalCount).toBe(5);
    expect(page.unmatched).toEqual([
      { input: 'Wrld', reason: 'unknown', suggestions: ['World'] },
      { input: 'Peru', reason: 'not_in_dataset', suggestions: [] },
    ]);
  });
});

describe('the columns', () => {
  const show = ({ columns }: DataResult) => columns.map(({ name }) => name).sort();

  it('are all of them but labels, and a row lacks the ones it has no value in', async () => {
    serveChart(upstream(), VS_GDP);
    const page = await readData({ dataset: VS_GDP });
    expect(show(page)).toEqual(['gdp_per_capita', 'life_expectancy_0', 'population_historical']);
    expect(page.totalCount).toBe(22);
    expect(page.rows[0]?.values).toEqual({
      gdp_per_capita: 1659,
      life_expectancy_0: 30.8325,
      population_historical: 2735187,
    });
    expect(page.rows[1]?.values).toEqual({
      life_expectancy_0: 61.9438,
      population_historical: 31165653,
    });
  });

  it('that are named are the only ones that make a row', async () => {
    serveChart(upstream(), VS_GDP);
    const page = await readData({ columns: ['gdp_per_capita', 'gdp_per_capita'], dataset: VS_GDP });
    expect(show(page)).toEqual(['gdp_per_capita']);
    const withGdp = csvCells(`${VS_GDP}.csv`)
      .slice(1)
      .filter((cells) => cells[4] !== '');
    expect(withGdp).toHaveLength(14);
    expect(rowNames(page)).toEqual(withGdp.map(([entity, , year]) => `${entity} ${year}`));
    expect(page.credit.citations.map(({ text }) => text)).toEqual([
      'Bolt and van Zanden – Maddison Project Database 2023 – with minor processing by Our World in Data',
    ]);
  });

  it('can be a label, which shows on rows and makes none', async () => {
    serveChart(upstream(), VS_GDP);
    const input = { columns: ['owid_region', 'life_expectancy_0'], dataset: VS_GDP };
    const page = await readData({ ...input, entities: ['USSR', 'France', 'World'], from: '1950' });
    expect(rowNames(page)).toEqual([
      ...['France 1950', 'France 2022', 'France 2023', 'World 1950', 'World 2022', 'World 2023'],
    ]);
    expect(page.rows[0]?.values).toEqual({ life_expectancy_0: 66.3819, owid_region: 'Europe' });
    expect(page.rows[3]?.values).toEqual({ life_expectancy_0: 46.3944 });
    expect(page.columns.find(({ name }) => name === 'owid_region')?.type).toBe('text');
    // It has a region, and no life expectancy at any time.
    expect(page.withoutRows).toEqual([{ entity: 'USSR' }]);
  });

  it('that are only labels give no row, and the notice names the ones with values', async () => {
    serveChart(upstream(), VS_GDP);
    for (const entities of [undefined, ['France']]) {
      const page = await readData({ columns: ['owid_region'], dataset: VS_GDP, entities });
      expect(page).toMatchObject({ rows: [], totalCount: 0 });
      expect(page.notice).toContain('life_expectancy_0, gdp_per_capita, population_historical');
    }
  });

  it('that no named entity has a value in say so', async () => {
    serveChart(upstream(), VS_GDP);
    const input = {
      columns: ['gdp_per_capita'],
      entities: ['Less developed regions, excluding China'],
    };
    const page = await readData({ dataset: VS_GDP, ...input });
    expect(page.withoutRows).toEqual([{ entity: 'Less developed regions, excluding China' }]);
    expect(page.notice).toMatch(/at any time/);
    expect(page.notice).not.toContain('withoutRows');
  });

  it('can share a title, and are told apart by name', async () => {
    const view = 'indicator=headcount_ratio&poverty_line=_300&survey_comparability=spells';
    upstream()
      .on(metadataPath('poverty'), jsonFixture('poverty-comparable-surveys.metadata.json'))
      .on(csvPath('poverty'), csvFixture('poverty-comparable-surveys.csv'))
      .on(lookupPath('poverty'), jsonFixture('poverty.dimensions.json'));
    const page = await readData({ dataset: `poverty?${view}`, entities: ['Chile'], from: '1998' });
    expect(new Set(page.columns.map(({ title }) => title))).toEqual(
      new Set(['Share of population in poverty ($3 a day)']),
    );
    // The last column has the consumption surveys, and Chile has none.
    const names = csvCells('poverty-comparable-surveys.csv')[0]?.slice(3, -1) ?? [];
    expect(names).toHaveLength(3);
    expect(show(page)).toEqual([...names].sort());
    expect(page.rows.map(({ time, values }) => [time, values])).toEqual([
      ['1998', { [`${names[0]}`]: 7.396566867828369 }],
      ['2000', { [`${names[1]}`]: 8.604806661605835 }],
      ['2003', { [`${names[1]}`]: 7.94084295630455 }],
      ['2022', { [`${names[2]}`]: 0.6472909357398748 }],
      ['2024', { [`${names[2]}`]: 0.39967475458979607 }],
    ]);
    expect(page.credit.citations).toHaveLength(1);
    expect(page.credit.citations[0]?.columns).toEqual(names);
  });
});

describe('what the values mean', () => {
  it('comes with every column, and with no request beyond the load', async () => {
    serveChart(upstream(), VS_GDP);
    const { columns, credit } = await readData({ dataset: VS_GDP });
    expect(columns.map(({ description, unit }) => [description?.slice(0, 24), unit])).toEqual([
      ['Period life expectancy i', 'years'],
      ['Average economic output ', 'international-$ in 2011 prices'],
      ['Population by country, a', 'people'],
    ]);
    expect(columns.map(({ indicator, timespan }) => [indicator, timespan])).toEqual([
      ['indicator:1118466', '1543-2023'],
      ['indicator:900793', '1-2022'],
      ['indicator:953903', '-10000-2023'],
    ]);
    expect(credit.citations.flatMap((citation) => citation.columns)).toEqual(
      columns.map(({ name }) => name),
    );
    const slug = `/grapher/${VS_GDP}`;
    expect(
      upstream()
        .requests.map(({ url }) => url.pathname)
        .sort(),
    ).toEqual([
      ...[`${slug}.config.json`, `${slug}.csv`, `${slug}.metadata.json`, lookupPath(VS_GDP)],
    ]);
  });

  it('comes with an indicator read on its own, whose rows are those of its chart', async () => {
    const indicator = await readData({ dataset: 'indicator:1118466' });
    expect(upstream().requests).toHaveLength(2);
    const chart = await readData({ dataset: 'life-expectancy' });
    expect(indicator.rows).toEqual(chart.rows);
    expect(indicator.columns[0]).toMatchObject({
      indicator: 'indicator:1118466',
      name: 'life_expectancy_0',
      timespan: '1543-2023',
      unit: 'years',
    });
    expect(indicator.columns[0]?.description).toMatch(/is the number of years the average person/);
    expect(indicator.credit.citations).toEqual(chart.credit.citations);
  });

  it('includes the caution about the whole chart, and when the copy was fetched', async () => {
    const page = await readData({ dataset: 'maternal-mortality' });
    expect(page).toMatchObject({
      dataset: 'maternal-mortality',
      retrievedAt: '2026-12-22T12:00:00.000Z',
      title: 'Maternal mortality ratio',
      url: 'https://ourworldindata.org/grapher/maternal-mortality',
    });
    expect(page.note).toMatch(/^Prior to 1985, only reported data are available/);
    expect(page.subtitle).toMatch(/^Estimated number of women who die/);
  });
});

describe('the latest value', () => {
  it('has its own time in each entity, whatever a region label says', async () => {
    serveChart(upstream(), VS_GDP);
    const input = { dataset: VS_GDP, latest_only: true };
    const gdp = await readData({ ...input, columns: ['gdp_per_capita', 'owid_region'] });
    expect(rowNames(gdp)).toEqual([
      ...["Cote d'Ivoire 1950", 'France 2022', 'Georgia 2022', 'USSR 2022'],
      ...['Western offshoots (Maddison) 2022', 'World 2022'],
    ]);
    expect(gdp.rows[1]?.values).toEqual({ gdp_per_capita: 39065.71, owid_region: 'Europe' });

    const any = await readData(input);
    expect(rowNames(any).slice(0, 3)).toEqual([
      "Cote d'Ivoire 2023",
      'France 2023',
      'Georgia 2023',
    ]);
    expect(any.totalCount).toBe(7);
  });

  it('is the last in the period, and pages like any rows', async () => {
    const input = { dataset: 'life-expectancy', latest_only: true, to: '1999' };
    const first = await readData({ ...input, limit: 2 });
    expect(rowNames(first)).toEqual(['Africa 1950', 'France 1950']);
    expect(first).toMatchObject({ nextOffset: 2, totalCount: 5 });
    expect(rowNames(await readData({ ...input, limit: 5, offset: 2 }))).toEqual([
      'Less developed regions, excluding China 1950',
      'Less developed regions, excluding least developed countries 1950',
      'World 1950',
    ]);
  });

  it('is the observed one, though there are projections for later years', async () => {
    serveChart(upstream(), POPULATION);
    const page = await readData({ dataset: POPULATION, latest_only: true });
    expect(page.rows.map(({ entity, time, values }) => [entity, time, values])).toEqual([
      ['France', '2023', { [ESTIMATES]: 66438828 }],
      ['Less developed regions, excluding China', '2023', { [ESTIMATES]: 5353175688 }],
      ['World', '2023', { [ESTIMATES]: 8091734933 }],
    ]);
    expect(page.notice).toBe(
      'These are the last observed values, and projections continue to 2025. To read them, set from and to to later times.',
    );

    // Following the notice does what it says.
    const later = await readData({ dataset: POPULATION, from: '2025', to: '2025' });
    expect(rowNames(later)[0]).toBe('France 2025');
  });

  it('says nothing of projections after the period', async () => {
    serveChart(upstream(), POPULATION);
    const page = await readData({ dataset: POPULATION, latest_only: true, to: '2023' });
    expect(rowNames(page)[0]).toBe('France 2023');
    expect(page.notice).toBeUndefined();
  });

  it('is the last projection for an entity with nothing observed, which a notice says', async () => {
    const file = csv([
      `${fixtureText(`${POPULATION}.csv`).trim()}\nKosovo,OWID_KOS,2030,,1700000\n`,
    ]);
    serveChart(upstream(), POPULATION, { csv: file });
    const PROJECTIONS = /projections, because nothing was observed/;
    const mixed = await readData({ dataset: POPULATION, latest_only: true });
    expect(rowNames(mixed)).toEqual([
      ...['France 2023', 'Kosovo 2030', 'Less developed regions, excluding China 2023'],
      'World 2023',
    ]);
    expect(mixed.notice).toMatch(PROJECTIONS);

    const later = await readData({
      dataset: POPULATION,
      from: '2024',
      latest_only: true,
      to: '2025',
    });
    expect(later.rows.map(({ time, values }) => [time, Object.keys(values)])).toEqual([
      ['2025', [PROJECTED]],
      ['2025', [PROJECTED]],
      ['2025', [PROJECTED]],
    ]);
    expect(later.notice).toMatch(PROJECTIONS);

    // Someone who asks for the projections by name knows what they are.
    const asked = await readData({ columns: [PROJECTED], dataset: POPULATION, latest_only: true });
    expect(rowNames(asked)[0]).toBe('France 2025');
    expect(asked.notice).toBeUndefined();
  });

  describe('of several columns', () => {
    const LEFT_OUT = /earlier values are left out/;
    const BOTH = { columns: ['life_expectancy_0', 'gdp_per_capita'], latest_only: true };
    beforeEach(() => serveChart(upstream(), VS_GDP));

    it('says which end sooner, in how many rows, and how to read them', async () => {
      const input = { dataset: VS_GDP, entities: ['France', 'Georgia'], ...BOTH };
      const page = await readData(input);
      expect(page.rows.map(({ entity, time, values }) => [entity, time, values])).toEqual([
        ['France', '2023', { life_expectancy_0: 83.3253 }],
        ['Georgia', '2023', { life_expectancy_0: 74.4965 }],
      ]);
      expect(page.notice).toBe(
        'Each row shows one time, so earlier values are left out: gdp_per_capita in 2 of these rows (up to 2022). Name it alone in columns to read its own latest values.',
      );

      // Following the notice gives every value it counted.
      const alone = await readData({ ...input, columns: ['gdp_per_capita'] });
      expect(alone.rows.map(({ time, values }) => [time, values.gdp_per_capita])).toEqual([
        ['2022', 39065.71],
        ['2022', 14360.359],
      ]);
      expect(alone.notice).toBeUndefined();
    });

    it('says so when it is one row of many, and of the rows on the page alone', async () => {
      const input = { dataset: VS_GDP, ...BOTH };
      // Côte d'Ivoire, France, Georgia and World have an older one. Three entities have only one of
      // the two, whatever the time.
      expect((await readData(input)).notice).toContain('gdp_per_capita in 4 of these rows');
      const last = await readData({ ...input, limit: 5, offset: 4 });
      expect(rowNames(last)).toEqual([
        ...['USSR 2022', 'Western offshoots (Maddison) 2022', 'World 2023'],
      ]);
      expect(last.notice).toContain('gdp_per_capita in 1 of these rows (up to 2022)');
    });

    it('speaks of one row as one row', async () => {
      const page = await readData({ dataset: VS_GDP, entities: ['France'], ...BOTH });
      expect(page.notice).toBe(
        'The row shows one time, so earlier values are left out: gdp_per_capita (up to 2022). Name it alone in columns to read its own latest values.',
      );
    });

    it.each<[string, ToolInput]>([
      ['both values are in the row', { ...BOTH, to: '2022' }],
      ['the period has only one of them', { ...BOTH, from: '2023' }],
      ['one column was asked for', { ...BOTH, columns: ['gdp_per_capita'] }],
      ['every row was asked for', { ...BOTH, latest_only: false }],
      ['the page is past the end', { ...BOTH, offset: 9 }],
      ['the other column is a label', { ...BOTH, columns: ['gdp_per_capita', 'owid_region'] }],
    ])('says nothing of it when %s', async (_, input) => {
      const page = await readData({ dataset: VS_GDP, entities: ['France', 'Georgia'], ...input });
      expect(page.notice ?? '').not.toMatch(LEFT_OUT);
    });

    it('names three columns and counts the rest', async () => {
      const columns = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((name) => [name, {}]));
      serveCows(upstream(), ['Chad,TCD,2000,1,1,1,1,1,', 'Chad,TCD,2001,,,,,,2'], { columns });
      const { notice } = await readData({ dataset: COWS, latest_only: true });
      expect(notice).toBe(
        'The row shows one time, so earlier values are left out: a (up to 2000), b (up to 2000), c (up to 2000) and 2 more columns. Name one of these columns alone in columns to read its own latest values.',
      );
    });
  });

  describe('for a time still to come', () => {
    const row = (entity: string, year: number) => `${entity},,${year},${year}`;

    it('is called a projection, though the column is not marked as one', async () => {
      serveCows(upstream(), [row('Chad', 2020), row('Chad', 2100), row('Peru', 2100)]);
      const page = await readData({ dataset: COWS, latest_only: true });
      expect(rowNames(page)).toEqual(['Chad 2100', 'Peru 2100']);
      expect(page.notice).toBe(
        'These rows are for times still to come (up to 2100), so their values are projections, although the column names do not say so. Pass to 2020 to leave such times out.',
      );
      expect(rowNames(await readData({ dataset: COWS, latest_only: true, to: '2020' }))).toEqual([
        'Chad 2020',
      ]);
    });

    it('is told from the rest of the page', async () => {
      const rows = [row('Chad', 2026), row('Peru', 2027), row('Togo', 1990)];
      serveCows(upstream(), rows);
      const { notice } = await readData({ dataset: COWS, latest_only: true });
      expect(notice).toBe(
        '1 of these rows is for a time still to come (2027), so its values are projections, although the column names do not say so. Pass to 2026 to leave such times out.',
      );
    });

    it('gives no earlier time when there is none', async () => {
      serveCows(upstream(), [row('Chad', 2050)]);
      const { notice } = await readData({ dataset: COWS, latest_only: true });
      expect(notice).toBe(
        'The row is for a time still to come (2050), so its values are projections, although the column names do not say so.',
      );
    });

    it('gives the last earlier time that has a value to read', async () => {
      const goats = ['Chad,TCD,2024,,1', 'Peru,PER,2024,,1'];
      const cows = ['Chad,TCD,2020,5,', 'Chad,TCD,2100,9,', 'Peru,PER,2100,8,'];
      serveCows(upstream(), [...cows, ...goats], { columns: { cows: {}, goats: {} } });
      const input = { columns: ['cows'], dataset: COWS, latest_only: true };
      expect((await readData(input)).notice).toContain('Pass to 2020 to leave such times out.');
      const peru = await readData({ ...input, entities: ['Peru'] });
      expect(peru.notice).toContain('still to come (2100)');
      expect(peru.notice).not.toContain('to leave such times out');
    });

    it.each<[string, string, string, boolean]>([
      ['the year that is under way', 'year', '2026', false],
      ['a month that is under way', 'month', '2026-12', false],
      ['the next month', 'month', '2027-01', true],
      ['today', 'day', '2026-12-22', false],
      ['tomorrow', 'day', '2026-12-23', true],
      ['the decade that is under way', 'decade', '2020', false],
    ])('or not: %s', async (_, kind, time, isFuture) => {
      serveCows(upstream(), [`Chad,TCD,${time},5`], { kind });
      const { notice = '' } = await readData({ dataset: COWS, latest_only: true });
      expect(notice.includes('still to come')).toBe(isFuture);
    });
  });
});

describe('the dataset', () => {
  it('that was renamed is served under its new name, with the old one beside it', async () => {
    const page = await readData({ dataset: 'share-electricity-solar', entities: ['World'] });
    expect(page).toMatchObject({ dataset: SOLAR, redirectedFrom: 'share-electricity-solar' });
    expect(page.rows.at(-1)?.values).toEqual({ solar_share_of_electricity__pct: 8.745465 });
  });

  it('can be a link, whose places and times are not applied', async () => {
    const link = 'https://ourworldindata.org/grapher/life-expectancy?country=~FRA&time=2000';
    const page = await readData({ dataset: link });
    expect(page).toMatchObject({ dataset: 'life-expectancy', totalCount: 20 });
    expect(page).not.toHaveProperty('redirectedFrom');
    expect(page.notice).toContain('The country and time selection in the link was not applied.');
  });

  it('says when its view could not be checked', async () => {
    upstream().on(lookupPath('electricity-mix'), status(503));
    const page = await readData({ dataset: SOLAR, limit: 1 });
    expect(page.notice).toMatch(/^The view could not be checked for completeness\./);
    expect(page.notice).toMatch(/9 rows match/);
  });

  it('renders copy-back column names in content[] code spans without underscore escaping', async () => {
    serveCows(upstream(), ['Chad,TCD,2000,1,2', 'Chad,TCD,2001,,3'], {
      columns: {
        value__metric_a__estimates: {},
        value__metric_b__estimates: {},
      },
    });
    const latest = await answer<DataResult>(getDataTool, { dataset: COWS, latest_only: true });
    expect(noticeOf(latest)).toContain('value__metric_a__estimates (up to 2000)');
    const [, latestTrailer = ''] = latest.text.split('\n\n\n');
    expect(latestTrailer).toContain('`value__metric_a__estimates` (up to 2000)');
    expect(latestTrailer).not.toContain('value\\_\\_metric_a');

    serveChart(upstream(), VS_GDP);
    const onlyLabels = await answer<DataResult>(getDataTool, {
      columns: ['owid_region'],
      dataset: VS_GDP,
    });
    expect(noticeOf(onlyLabels)).toContain(
      'life_expectancy_0, gdp_per_capita, population_historical',
    );
    const [, labelsTrailer = ''] = onlyLabels.text.split('\n\n\n');
    expect(labelsTrailer).toContain(
      '`life_expectancy_0`, `gdp_per_capita`, `population_historical`.',
    );
  });
});

describe('blank list items (#19) and over-cap place clamping (#15)', () => {
  const PLACES = currentCountries.slice(0, 105).map(({ name }) => name);

  it('drops blank and invisible items in entities and columns, normalizing empty/all-blank lists to unset', async () => {
    const omitted = await answer<DataResult>(getDataTool, {
      dataset: 'life-expectancy',
      limit: 5,
    });
    for (const input of [
      { columns: [''], entities: [''] },
      { columns: ['  '], entities: ['  '] },
      { columns: [' \t '], entities: ['\u200b', ' \u00ad '] },
    ]) {
      const page = await answer<DataResult>(getDataTool, {
        dataset: 'life-expectancy',
        limit: 5,
        ...input,
      });
      expect(page).toEqual(omitted);
    }

    const mixed = await answer<DataResult>(getDataTool, {
      columns: ['', '  ', 'life_expectancy_0'],
      dataset: 'life-expectancy',
      entities: ['', '\u200b', 'France', ' \u00ad '],
      from: '2023',
    });
    expect(mixed.result.rows.map(({ entity }) => entity)).toEqual(['France']);
    expect(mixed.result.unmatched).toEqual([]);
  });

  it('omits filters.entities and filters.columns when staging with empty or all-blank lists', async () => {
    const stageSpy = vi.fn().mockResolvedValue({
      columns: [{ column: 'life_expectancy_0', name: 'life_expectancy_0' }],
      expiresAt: '2026-12-22T13:00:00.000Z',
      name: 'df_AAAAA_BBBBB',
      rowCount: 20,
    });
    vi.spyOn(canvasBridge, 'getCanvasBridge').mockReturnValue({
      stage: stageSpy,
    } as unknown as canvasBridge.CanvasBridge);

    for (const lists of [
      { columns: ['', '  '], entities: ['', '\u200b'] },
      { columns: [], entities: [] },
    ]) {
      stageSpy.mockClear();
      await answer<DataResult>(getDataTool, {
        ...lists,
        dataset: 'life-expectancy',
        stage: true,
      });
      expect(stageSpy).toHaveBeenCalledOnce();
      const request = stageSpy.mock.calls[0]?.[0] as canvasBridge.StageRequest;
      expect(request.filters.entities).toBeUndefined();
      expect(request.filters.columns).toBeUndefined();
    }
  });

  it('counts only non-blank places against the cap and clamps >100 up to 500 with a notice and clamped stage filters', async () => {
    const rows = PLACES.map((name, index) => `${name},,2020,${index + 1}`);
    serveCows(upstream(), rows);

    const exact = await answer<DataResult>(getDataTool, {
      dataset: COWS,
      entities: ['', '  ', '\u200b', ...PLACES.slice(0, 100), ' ', '\u00ad'],
    });
    expect(exact.result.rows).toHaveLength(100);
    expect(noticeOf(exact)).toBeUndefined();

    const stageSpy = vi.fn().mockResolvedValue({
      columns: [{ column: 'cows', name: 'cows' }],
      expiresAt: '2026-12-22T13:00:00.000Z',
      name: 'df_CCCCC_DDDDD',
      rowCount: 100,
    });
    vi.spyOn(canvasBridge, 'getCanvasBridge').mockReturnValue({
      stage: stageSpy,
    } as unknown as canvasBridge.CanvasBridge);

    const droppedName = PLACES[100] as string;
    const clamped = await answer<DataResult>(getDataTool, {
      dataset: COWS,
      entities: ['', ...PLACES.slice(0, 101), '  ', '\u200b', '\t', ' \u00ad '],
      stage: true,
    });
    expect(clamped.result.rows).toHaveLength(100);
    expect(clamped.result.rows.map(({ entity }) => entity)).not.toContain(droppedName);
    const notice = noticeOf(clamped);
    expect(notice).toContain('101');
    expect(notice).toContain('100');
    expect(notice).toContain(droppedName);
    expect(notice).toContain('changes, sharedPeriod, and any staged table');
    const [, trailer = ''] = clamped.text.split('\n\n\n');
    expect(trailer).toContain(`\`${droppedName}\``);
    expect(trailer).not.toContain('&#32;');
    expect(stageSpy).toHaveBeenCalledOnce();
    const request = stageSpy.mock.calls[0]?.[0] as canvasBridge.StageRequest;
    expect(request.filters.entities).toEqual(PLACES.slice(0, 100));
  });

  it('never mentions staged tables or SQL in the clamping notice when canvas is off', async () => {
    vi.resetModules();
    vi.stubEnv('CANVAS_PROVIDER_TYPE', 'none');
    try {
      const noCanvas = await import('@/mcp-server/tools/definitions/get-data.tool.js');
      const { initChartService } = await import('@/services/owid/chart-service.js');
      const { initDatasetService } = await import('@/services/owid/dataset-service.js');
      const { initIndicatorService } = await import('@/services/owid/indicator-service.js');
      const { OwidClient } = await import('@/services/owid/owid-client.js');
      const client = new OwidClient({ version: '1.2.3' });
      initDatasetService(initChartService(client), initIndicatorService(client));

      const rows = PLACES.map((name, index) => `${name},,2020,${index + 1}`);
      serveCows(upstream(), rows);

      const clamped = await answer<DataResult>(noCanvas.getDataTool, {
        dataset: COWS,
        entities: PLACES.slice(0, 101),
      });
      const notice = noticeOf(clamped);
      expect(notice).toContain(PLACES[100] as string);
      expect(notice).toContain('changes and sharedPeriod');
      expect(`${notice ?? ''}\n${clamped.text}`).not.toMatch(
        /dataframe|\bSQL\b|\bstag(?:e|ed|es|ing)\b|\bdf_|duckdb|canvas/i,
      );
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('enforces the 100-place cap at schema level when GLOBALSTATS_CLAMP_LIMITS=false', async () => {
    vi.resetModules();
    vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', 'false');
    try {
      const strict = await import('@/mcp-server/tools/definitions/get-data.tool.js');
      const refused = await runToolContract(strict.getDataTool, {
        dataset: 'life-expectancy',
        entities: PLACES.slice(0, 101),
      });
      expect(refused.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
      expect(upstream().requests).toHaveLength(0);
      expect(
        strict.getDataTool.input.safeParse({
          dataset: 'life-expectancy',
          entities: ['', '  ', '\u200b', ...PLACES.slice(0, 100)],
        }).success,
      ).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
