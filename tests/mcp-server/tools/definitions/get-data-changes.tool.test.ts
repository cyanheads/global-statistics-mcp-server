/**
 * @fileoverview Tests for what globalstats_get_data says when entities are named: the change in each,
 * the period the changes share, and the breaks in method inside it.
 * @module tests/mcp-server/tools/definitions/get-data-changes.tool.test
 */

import { describe, expect, it } from 'vitest';
import { getDataTool } from '@/mcp-server/tools/definitions/get-data.tool.js';
import {
  answer,
  noticeOf,
  serveChart,
  type ToolInput,
  withOwid,
} from '../../../helpers/dataset-tool.js';
import {
  type ChangeResult,
  type DataResult,
  readData,
  rowNames,
} from '../../../helpers/expected-data.js';
import { csv, json } from '../../../helpers/fake-upstream.js';
import {
  csvFixture,
  csvPath,
  fixtureJson,
  fixtureText,
  jsonFixture,
  lookupPath,
  metadataPath,
  SOLAR,
} from '../../../helpers/owid-site.js';
import { COUNTED, COWS, EXPECTED, serveCows, serveHerds } from '../../../helpers/small-chart.js';
import { failOnUnhandledRejections } from '../../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

const LIFE = 'life-expectancy';
const VS_GDP = 'life-expectancy-vs-gdp-per-capita';
const DAILY = 'daily-covid-cases-deaths-7-day-ra';
const POPULATION = 'population-with-un-projections';
const ESTIMATES = 'population__sex_all__age_all__variant_estimates';
const PROJECTED = 'population__sex_all__age_all__variant_medium__projected';
const Q2 = 'q2-gdp-growth-vs-confirmed-deaths-due-to-covid-19-per-million-people';
const PINNED = 'gdp_growth_from_previous_year__2020_q2__in_2020';
const LESS_DEVELOPED = 'Less developed regions, excluding China';

/** Serves the life expectancy chart with other values. Each line is `entity,code,year,value`. */
function serveValues(lines: readonly string[], column: object = {}): void {
  const metadata = fixtureJson('life-expectancy.metadata.json');
  Object.assign(metadata.columns.life_expectancy_0, column);
  serveChart(upstream(), LIFE, {
    csv: csv([['entity,code,year,life_expectancy_0', ...lines].join('\n')]),
    metadata: json(metadata),
  });
}

/** Serves one view of the poverty chart, and gives the `dataset` value for it. */
function servePoverty(breaks: 'no_spells' | 'spells', file: string, text = fixtureText): string {
  upstream()
    .on(metadataPath('poverty'), jsonFixture(`${file}.metadata.json`))
    .on(csvPath('poverty'), csv([text(`${file}.csv`)]))
    .on(lookupPath('poverty'), jsonFixture('poverty.dimensions.json'));
  return `poverty?indicator=headcount_ratio&poverty_line=_300&survey_comparability=${breaks}`;
}

/** The only change in the result. */
async function onlyChange(input: ToolInput) {
  const { changes } = await readData(input);
  expect(changes).toHaveLength(1);
  const [item] = changes ?? [];
  expect(item?.results).toHaveLength(1);
  const [result] = item?.results ?? [];
  const { code: _, entity: __, kind: ___, ...change } = result as ChangeResult;
  return { ...change, changeUnit: item?.changeUnit };
}

describe('the change in each named entity', () => {
  it('runs from its first value in the period to its last', async () => {
    const page = await readData({ dataset: LIFE, entities: ['World', 'France'], from: '1900' });
    expect(page.changes).toEqual([
      {
        column: 'life_expectancy_0',
        results: [
          {
            change: 38.2253,
            code: 'FRA',
            end: { time: '2023', value: 83.3253 },
            entity: 'France',
            kind: 'country',
            percentChange: 84.7567627494,
            start: { time: '1900', value: 45.1 },
          },
          {
            change: 41.1694,
            code: 'OWID_WRL',
            end: { time: '2023', value: 73.1694 },
            entity: 'World',
            kind: 'aggregate',
            percentChange: 128.654375,
            start: { time: '1900', value: 32 },
          },
        ],
      },
    ]);
    expect(page).not.toHaveProperty('sharedPeriod');
    expect(page.notice).toBeUndefined();
  });

  it('in a percentage is in percentage points', async () => {
    expect(await onlyChange({ dataset: SOLAR, entities: ['World'] })).toEqual({
      change: 8.7387890744,
      changeUnit: 'percentage points',
      end: { time: '2025', value: 8.745465 },
      percentChangeOmitted: 'percentage_unit',
      start: { time: '2000', value: 0.0066759256 },
    });
  });

  it('from zero has no percentage', async () => {
    serveChart(upstream(), DAILY);
    const input = { columns: ['Deaths'], dataset: DAILY, entities: ['France'] };
    expect(await onlyChange(input)).toEqual({
      change: 438.42856,
      end: { time: '2021-02-13', value: 438.42856 },
      percentChangeOmitted: 'zero_base',
      start: { time: '2020-01-09', value: 0 },
    });
  });

  it('from below zero has no percentage', async () => {
    serveValues(['France,FRA,1990,-1.5', 'France,FRA,2020,0.6']);
    expect(await onlyChange({ dataset: LIFE, entities: ['France'] })).toEqual({
      change: 2.1,
      end: { time: '2020', value: 0.6 },
      percentChangeOmitted: 'negative_base',
      start: { time: '1990', value: -1.5 },
    });
  });

  it('has no percentage where the values go as far below zero as the start is above it', async () => {
    serveValues(['France,FRA,1990,-1.5', 'France,FRA,2000,1.2', 'France,FRA,2020,1.8']);
    const input = { dataset: LIFE, entities: ['France'], from: '2000' };
    expect(await onlyChange(input)).toEqual({
      change: 0.6,
      end: { time: '2020', value: 1.8 },
      percentChangeOmitted: 'crosses_zero',
      start: { time: '2000', value: 1.2 },
    });
  });

  it('has no percentage in a score that is below zero anywhere', async () => {
    const lines = ['France,FRA,2000,2', 'France,FRA,2020,3', 'Peru,PER,2000,-1'];
    serveValues(lines, { shortUnit: '', unit: '' });
    expect(await onlyChange({ dataset: LIFE, entities: ['France'] })).toEqual({
      change: 1,
      end: { time: '2020', value: 3 },
      percentChangeOmitted: 'no_true_zero',
      start: { time: '2000', value: 2 },
    });
  });

  it('in a text column shows both labels and no change', async () => {
    serveValues(['France,FRA,1990,Closed autocracy', 'France,FRA,2020,3'], {
      type: 'Ordinal',
      unit: '',
    });
    expect(await onlyChange({ dataset: LIFE, entities: ['France'] })).toEqual({
      end: { time: '2020', value: '3' },
      percentChangeOmitted: 'not_numeric',
      start: { time: '1990', value: 'Closed autocracy' },
    });
  });

  it('with one time has no change', async () => {
    const input = { dataset: LIFE, entities: ['France'], from: '2023' };
    expect(await onlyChange(input)).toEqual({
      end: { time: '2023', value: 83.3253 },
      percentChangeOmitted: 'single_time',
      start: { time: '2023', value: 83.3253 },
    });
  });

  it('covers the whole period however short the page, and comes with the first page only', async () => {
    serveChart(upstream(), VS_GDP);
    const input = { dataset: VS_GDP, entities: ['France'], limit: 1 };
    const first = await readData(input);
    expect(rowNames(first)).toEqual(['France 1']);
    const [life] = first.changes ?? [];
    expect(life?.results[0]).toMatchObject({
      end: { time: '2023', value: 83.3253 },
      start: { time: '1820', value: 39.28 },
    });
    expect(first).toHaveProperty('sharedPeriod');

    const second = await readData({ ...input, offset: 1 });
    expect(rowNames(second)).toEqual(['France 1276']);
    expect(second).not.toHaveProperty('changes');
    expect(second).not.toHaveProperty('sharedPeriod');
    expect(second.notice).not.toContain('differ');
  });

  it('is not given with the latest value, or when no entity is named', async () => {
    serveChart(upstream(), VS_GDP);
    for (const input of [{ entities: ['France', 'World'], latest_only: true }, {}]) {
      const page = await readData({ dataset: VS_GDP, ...input });
      expect(page).not.toHaveProperty('changes');
      expect(page).not.toHaveProperty('sharedPeriod');
      expect(page.notice ?? '').not.toMatch(/change|times differ/);
    }
  });

  it('is an empty list for a named column that none of them has a value in', async () => {
    serveChart(upstream(), VS_GDP);
    const columns = ['life_expectancy_0', 'gdp_per_capita', 'population_historical'];
    const page = await readData({ columns, dataset: VS_GDP, entities: [LESS_DEVELOPED] });
    expect(page.changes?.map(({ column, results }) => [column, results.length])).toEqual([
      ['life_expectancy_0', 1],
      ['gdp_per_capita', 0],
      ['population_historical', 0],
    ]);
    expect(page.notice ?? '').not.toContain('left out');
  });
});

describe('a former state', () => {
  /** Who a row or a change says it is about. */
  const whoIs = ({ code, entity, isFormer, kind }: ChangeResult | DataResult['rows'][number]) => ({
    ...(code !== undefined && { code }),
    entity,
    ...(isFormer !== undefined && { isFormer }),
    kind,
  });

  it('is marked in each of its rows and changes, and nothing else is', async () => {
    serveCows(upstream(), [
      ...['USSR,OWID_USS,1980,27', 'USSR,OWID_USS,1990,29', 'Russia,RUS,1980,14'],
      ...['World,OWID_WRL,1980,450', 'Scotland,,1980,4', 'South Yemen,,1980,3'],
    ]);
    const entities = ['USSR', 'Russia', 'World', 'Scotland', 'South Yemen'];
    const page = await readData({ dataset: COWS, entities });
    const [russia, scotland, yemen, world] = [
      { code: 'RUS', entity: 'Russia', kind: 'country' },
      { entity: 'Scotland', kind: 'other' },
      { entity: 'South Yemen', kind: 'other' },
      { code: 'OWID_WRL', entity: 'World', kind: 'aggregate' },
    ];
    const ussr = { code: 'OWID_USS', entity: 'USSR', isFormer: true, kind: 'country' };
    expect(page.rows.map(whoIs)).toEqual([russia, scotland, yemen, ussr, ussr, world]);
    const results = page.changes?.flatMap((item) => item.results.map(whoIs)) ?? [];
    expect(results).toHaveLength(5);
    expect(results).toEqual(expect.arrayContaining([russia, scotland, yemen, ussr, world]));
  });

  it('is marked on the real chart when no entity is named, too', async () => {
    serveChart(upstream(), VS_GDP);
    const { rows } = await readData({ dataset: VS_GDP });
    const marked = rows.filter((row) => 'isFormer' in row);
    expect(rowNames({ rows: marked })).toEqual(['USSR 1950', 'USSR 2022']);
  });
});

describe('a column none of the named entities ever has a value in', () => {
  it('is left out, which the notice says', async () => {
    serveChart(upstream(), VS_GDP);
    const input = { dataset: VS_GDP, entities: [LESS_DEVELOPED] };
    const page = await readData(input);
    expect(page.columns.map(({ name }) => name)).toEqual(['life_expectancy_0']);
    expect(page.changes?.map(({ column }) => column)).toEqual(['life_expectancy_0']);
    expect(page.notice).toBe(
      'These columns have no value for any of the named entities and were left out: gdp_per_capita, population_historical.',
    );

    // It stays out on every page and in the latest value, so rows read in parts line up.
    for (const more of [{ offset: 1 }, { latest_only: true }]) {
      const other = await readData({ ...input, ...more });
      expect(other.columns.map(({ name }) => name)).toEqual(['life_expectancy_0']);
    }
  });

  it('is told of in the singular when there is one', async () => {
    const dataset = servePoverty('spells', 'poverty-comparable-surveys');
    const page = await readData({ dataset, entities: ['Chile'] });
    expect(page.columns).toHaveLength(3);
    expect(page.notice).toMatch(
      /This column has no value for any of the named entities and was left out: headcount_ratio\S+consumption\S+_9\./,
    );
  });

  it('is only counted when there are more than three', async () => {
    const names = ['cows', 'goats', 'hens', 'pigs', 'sheep'];
    const columns = Object.fromEntries(names.map((name) => [name, {}]));
    serveCows(upstream(), ['Chad,TCD,2000,1,,,,', 'Peru,PER,2000,1,2,3,4,5'], { columns });
    const page = await readData({ dataset: COWS, entities: ['Chad'] });
    expect(page.columns.map(({ name }) => name)).toEqual(['cows']);
    expect(page.notice).toBe(
      '4 of the 5 columns have no value for any of the named entities and were left out. globalstats_describe_dataset lists them.',
    );
  });

  it('is kept when it has one outside the period, or when all of them are like it', async () => {
    serveChart(upstream(), VS_GDP);
    const later = await readData({ dataset: VS_GDP, entities: ['France'], from: '2023' });
    expect(later.columns).toHaveLength(3);
    expect(later.notice ?? '').not.toContain('left out');

    serveValues(['Chad,TCD,2000,', 'Peru,PER,2000,70']);
    const none = await readData({ dataset: LIFE, entities: ['Chad'] });
    expect(none.columns).toHaveLength(1);
    expect(none.notice).toContain('None of the named entities has a value');
    expect(none.notice).not.toContain('left out');
  });
});

describe('the period that changes share', () => {
  it('is given when columns start and end at different times', async () => {
    serveChart(upstream(), VS_GDP);
    const input = { columns: ['life_expectancy_0', 'gdp_per_capita'], dataset: VS_GDP };
    const page = await readData({ ...input, entities: ['France'] });
    expect(page.sharedPeriod).toEqual({ from: '1820', to: '2022' });
    expect(page.notice).toBe(
      'Start and end times differ. Pass from 1820 and to 2022 to measure every change over the same period.',
    );

    // Following the notice does what it says.
    const same = await readData({ ...input, entities: ['France'], ...page.sharedPeriod });
    expect(same.changes?.flatMap(({ results }) => results)).toMatchObject([
      { end: { time: '2022', value: 82.4753 }, start: { time: '1820', value: 39.28 } },
      { end: { time: '2022', value: 39065.71 }, start: { time: '1820', value: 1809.1045 } },
    ]);
    expect(same).not.toHaveProperty('sharedPeriod');
    expect(same.notice).toBeUndefined();
  });

  it('is given when entities start and end at different times', async () => {
    const page = await readData({ dataset: LIFE, entities: ['France', 'World', 'Africa'] });
    expect(page.sharedPeriod).toEqual({ from: '1950', to: '2023' });
    expect(page.notice).toContain('Pass from 1950 and to 2023');
  });

  it('of one time is no period to measure over', async () => {
    serveChart(upstream(), VS_GDP);
    const input = { columns: ['life_expectancy_0', 'gdp_per_capita'], dataset: VS_GDP };
    const page = await readData({ ...input, entities: ['France', 'Georgia'] });
    expect(page.sharedPeriod).toEqual({ from: '2022', to: '2022' });
    expect(page.notice).toMatch(/2022 is the only time .* no period in common/);
    expect(page.notice).not.toContain('Pass from');
  });

  it('is none when an entity has no value in one of the columns, which is named', async () => {
    serveChart(upstream(), VS_GDP);
    const page = await readData({ dataset: VS_GDP, entities: ['World', LESS_DEVELOPED] });
    expect(page).not.toHaveProperty('sharedPeriod');
    expect(page.notice).toContain('no time has a value in every one');
    expect(page.notice).toContain(`${LESS_DEVELOPED} has no value for gdp_per_capita`);
    expect(page.notice).toContain('1 other pair of entity and column');
  });

  it('is none when one column ends before another starts, which are named', async () => {
    serveChart(upstream(), VS_GDP, {
      csv: csv([
        [
          'entity,code,year,life_expectancy_0,gdp_per_capita,population_historical,owid_region',
          'Chad,TCD,1950,36,900,,',
          'Chad,TCD,1960,38,950,,',
          'Chad,TCD,1980,45,,4500000,',
          'Chad,TCD,1990,47,,6000000,',
        ].join('\n'),
      ]),
    });
    const page = await readData({ dataset: VS_GDP, entities: ['Chad'] });
    expect(page).not.toHaveProperty('sharedPeriod');
    expect(page.notice).toContain(
      'gdp_per_capita ends at 1960, before population_historical starts at 1980.',
    );
    expect(page.notice).not.toContain('Chad');
  });

  it('is none when no row fills two columns, and naming one of them compares the entities', async () => {
    const dataset = servePoverty('spells', 'poverty-comparable-surveys');
    const entities = ['Argentina (urban)', 'Chile', 'India'];
    const page = await readData({ dataset, entities });
    expect(page).not.toHaveProperty('sharedPeriod');
    expect(page.notice).toContain('no row has a value in more than one of these columns');
    expect(page.notice).toContain('name one of them in columns');
    expect(page.notice).not.toMatch(/has no value for|Leave out/);

    const [first] = page.changes ?? [];
    const one = await readData({ columns: [first?.column ?? ''], dataset, entities });
    expect(one.notice).toContain('Argentina (urban) ends at 1991, before Chile starts at 1996.');
  });

  it('is none when each entity has columns of its own, and no column is offered', async () => {
    const dataset = servePoverty('spells', 'poverty-comparable-surveys');
    const page = await readData({ dataset, entities: ['Chile', 'India'] });
    expect(page.notice).toContain('no row has a value in more than one of these columns');
    expect(page.notice).not.toContain('name one of them');
  });

  it('is not held back by a column with no value for any of the entities', async () => {
    serveChart(upstream(), VS_GDP);
    const page = await readData({
      columns: ['life_expectancy_0', 'gdp_per_capita'],
      dataset: VS_GDP,
      entities: ['USSR', 'Western offshoots (Maddison)'],
      to: '2022',
    });
    expect(page.changes?.map(({ results }) => results.length)).toEqual([0, 2]);
    expect(page.sharedPeriod).toEqual({ from: '2022', to: '2022' });
  });

  it('is none when one entity ends before another starts, which are named', async () => {
    serveValues([
      'USSR,OWID_USS,1950,60',
      'USSR,OWID_USS,1990,69',
      'Russia,RUS,1992,68',
      'Russia,RUS,2020,71',
    ]);
    const page = await readData({ dataset: LIFE, entities: ['USSR', 'Russia'] });
    expect(page).not.toHaveProperty('sharedPeriod');
    expect(page.notice).toContain('USSR ends at 1990, before Russia starts at 1992.');
  });

  it('is none when two entities never have a value at one time, which are named', async () => {
    serveValues(['Chad,TCD,2000,50', 'Chad,TCD,2004,51', 'Peru,PER,2002,70', 'Peru,PER,2006,72']);
    const page = await readData({ dataset: LIFE, entities: ['Chad', 'Peru'] });
    expect(page).not.toHaveProperty('sharedPeriod');
    expect(page.notice).toMatch(
      /(Chad and Peru|Peru and Chad) never have a value at the same time/,
    );
  });

  it('is none when each two share a time and all three share none, and one is named', async () => {
    const lines = ['A,,2000,1', 'A,,2004,1', 'B,,2000,1', 'B,,2008,1', 'C,,2004,1', 'C,,2008,1'];
    serveValues(lines);
    const page = await readData({ dataset: LIFE, entities: ['A', 'B', 'C'] });
    expect(page).not.toHaveProperty('sharedPeriod');
    expect(page.notice).toMatch(/[ABC] has no value at the times the others share/);
  });

  it('ignores an entity with nothing in the period, which withoutRows lists', async () => {
    serveValues(['A,,2000,1', 'A,,2010,1', 'A,,2020,1', 'B,,2010,1', 'B,,2020,1', 'C,,1900,1']);
    const page = await readData({ dataset: LIFE, entities: ['A', 'B', 'C'], from: '2000' });
    expect(page.sharedPeriod).toEqual({ from: '2010', to: '2020' });
    expect(page.withoutRows).toEqual([
      { entity: 'C', first: '1900', last: '1900', nearestBefore: '1900' },
    ]);
  });
});

describe('a projection', () => {
  it('is measured only when it is named, and the notice says how', async () => {
    serveChart(upstream(), POPULATION);
    const page = await readData({ dataset: POPULATION, entities: ['France'] });
    expect(page.columns.map(({ isProjection }) => isProjection)).toEqual([false, true]);
    expect(page.changes).toMatchObject([
      {
        column: ESTIMATES,
        results: [{ change: 24555706, end: { time: '2023' }, percentChange: 58.6291203411 }],
      },
    ]);
    expect(page.notice).toContain(`named in columns: ${PROJECTED}.`);
  });

  it('is measured by itself, never against the observed values', async () => {
    serveChart(upstream(), POPULATION);
    const columns = [PROJECTED, ESTIMATES];
    const page = await readData({ columns, dataset: POPULATION, entities: ['France'] });
    const changes = Object.fromEntries(
      (page.changes ?? []).map(({ column, results }) => [column, results[0]]),
    );
    expect(changes).toMatchObject({
      [ESTIMATES]: { change: 24555706, end: { time: '2023' }, start: { time: '1950' } },
      [PROJECTED]: { change: 102272, end: { time: '2025' }, start: { time: '2024' } },
    });
    expect(changes[PROJECTED]?.percentChange).toBe(0.153680324609);
    expect(page.notice).not.toContain('No change is given');
    expect(page.notice).toBe(
      'Start and end times differ, and no row has a value in more than one of these columns, so their changes have no period in common.',
    );
  });

  it('has no change in a period without one, whatever was observed then', async () => {
    serveChart(upstream(), POPULATION);
    const input = { dataset: POPULATION, entities: ['France'], from: '1950', to: '2022' };
    const alone = await readData({ ...input, columns: [PROJECTED] });
    expect(alone.changes).toEqual([{ column: PROJECTED, results: [] }]);
    expect(alone.columns.map(({ name }) => name)).toEqual([PROJECTED]);
    expect(alone).toMatchObject({ rows: [], totalCount: 0 });
    const both = await readData({ ...input, columns: [ESTIMATES, PROJECTED] });
    expect(both.changes).toMatchObject([
      { column: ESTIMATES, results: [{ change: 24394290 }] },
      { column: PROJECTED, results: [] },
    ]);
    expect(both).not.toHaveProperty('sharedPeriod');
    expect(both.notice).toBeUndefined();
  });

  it('starts at its own value when the period starts among the projections', async () => {
    serveChart(upstream(), POPULATION);
    const input = { dataset: POPULATION, entities: ['France'], from: '2024' };
    const page = await readData({ ...input, columns: [PROJECTED] });
    expect(page.changes?.[0]?.results[0]).toEqual({
      change: 102272,
      code: 'FRA',
      end: { time: '2025', value: 66650804 },
      entity: 'France',
      kind: 'country',
      percentChange: 0.153680324609,
      start: { time: '2024', value: 66548532 },
    });
    expect(page.columns.map(({ name }) => name)).toEqual([PROJECTED]);
    expect(page.credit.citations.flatMap(({ columns }) => columns)).toEqual([PROJECTED]);
  });
});

describe('a projection with the observed column it continues', () => {
  const names = ({ columns }: DataResult) => columns.map(({ name }) => name);
  const credited = ({ credit }: DataResult) => credit.citations.flatMap(({ columns }) => columns);
  const since2022 = { dataset: POPULATION, from: '2022' };
  const FRANCE_FROM_ESTIMATE = {
    change: 373392,
    code: 'FRA',
    end: { time: '2025', value: 66650804 },
    entity: 'France',
    kind: 'country',
    percentChange: 0.563377459579,
    start: { column: ESTIMATES, time: '2022', value: 66277412 },
  };

  it('is measured from the first value in the period, which can be observed', async () => {
    serveChart(upstream(), POPULATION);
    const columns = [ESTIMATES, PROJECTED];
    const page = await readData({ ...since2022, columns, entities: ['France'] });
    expect(page.changes).toEqual([
      {
        column: ESTIMATES,
        results: [
          {
            change: 161416,
            code: 'FRA',
            end: { time: '2023', value: 66438828 },
            entity: 'France',
            kind: 'country',
            percentChange: 0.243546021381,
            start: { time: '2022', value: 66277412 },
          },
        ],
      },
      { column: PROJECTED, results: [FRANCE_FROM_ESTIMATE] },
    ]);
    // The estimates are a part of that change, not another period to compare it with.
    expect(page).not.toHaveProperty('sharedPeriod');
    expect(page.notice).toBeUndefined();
    expect(names(page)).toEqual(columns);
    expect(page.rows.map(({ time, values }) => [time, Object.keys(values)])).toEqual([
      ['2022', [ESTIMATES]],
      ['2023', [ESTIMATES]],
      ['2024', [PROJECTED]],
      ['2025', [PROJECTED]],
    ]);
  });

  it('is described and credited with it when only the projection was asked for', async () => {
    serveChart(upstream(), POPULATION);
    const input = { ...since2022, columns: [PROJECTED], entities: ['France'] };
    // `readData` checks that the table of rows has no column for the estimates.
    const page = await readData(input);
    expect(page.changes).toEqual([{ column: PROJECTED, results: [FRANCE_FROM_ESTIMATE] }]);
    expect(page.rows.map(({ time, values }) => [time, values])).toEqual([
      ['2024', { [PROJECTED]: 66548532 }],
      ['2025', { [PROJECTED]: 66650804 }],
    ]);
    expect(page.totalCount).toBe(2);
    expect(page.columns.map(({ isProjection, name }) => [name, isProjection])).toEqual([
      [ESTIMATES, false],
      [PROJECTED, true],
    ]);
    expect(credited(page).sort()).toEqual([ESTIMATES, PROJECTED].sort());

    // The second page has no changes, and so nothing from the other column.
    const next = await readData({ ...input, limit: 1, offset: 1 });
    expect(names(next)).toEqual([PROJECTED]);
    expect(credited(next)).toEqual([PROJECTED]);
  });

  it('is compared between entities over both columns', async () => {
    serveHerds(upstream(), [
      ...['Chad,TCD,2000,10,', 'Chad,TCD,2010,11,', 'Chad,TCD,2030,,12', 'Chad,TCD,2050,,14'],
      ...['Peru,PER,2010,20,', 'Peru,PER,2030,,22', 'Peru,PER,2060,,25'],
    ]);
    const columns = [COUNTED, EXPECTED];
    const input = { columns, dataset: COWS, entities: ['Chad', 'Peru'] };
    const page = await readData({ ...input, from: '2000' });
    expect(page.sharedPeriod).toEqual({ from: '2010', to: '2030' });
    expect(page.notice).toBe(
      'Start and end times differ. Pass from 2010 and to 2030 to measure every change over the same period.',
    );
    const same = await readData({ ...input, ...page.sharedPeriod });
    expect(same.changes?.[1]?.results).toMatchObject([
      { end: { time: '2030', value: 12 }, start: { column: COUNTED, time: '2010', value: 11 } },
      { end: { time: '2030', value: 22 }, start: { column: COUNTED, time: '2010', value: 20 } },
    ]);
    expect(same).not.toHaveProperty('sharedPeriod');
    expect(same.notice).toBeUndefined();
  });

  it('says so when no time could end the change of every entity', async () => {
    serveHerds(upstream(), [
      ...['Chad,TCD,2000,1,', 'Chad,TCD,2030,,2'],
      ...['Peru,PER,2000,3,', 'Peru,PER,2040,,4'],
    ]);
    const input = { columns: [EXPECTED], dataset: COWS, entities: ['Chad', 'Peru'] };
    const page = await readData({ ...input, from: '2000' });
    expect(page).not.toHaveProperty('sharedPeriod');
    expect(page.notice).toBe(
      'Start and end times differ, and there is no time at which every change could end, since one in a projection ends at a projected value. Leave out what does not overlap to compare the rest over one period.',
    );
  });

  it('shows the observed column among the rows when it was asked for, filled or not', async () => {
    const rows = ['Chad,TCD,2030,,2', 'Peru,PER,2000,3,', 'Peru,PER,2030,,4'];
    serveHerds(upstream(), rows);
    const input = { dataset: COWS, entities: ['Chad', 'Peru'], from: '2000', limit: 1 };
    // The one row is Chad's, which was never counted. `readData` checks the headings of the table.
    const both = await readData({ ...input, columns: [COUNTED, EXPECTED] });
    expect(rowNames(both)).toEqual(['Chad 2030']);
    expect(both.changes?.[1]?.results[1]?.start.column).toBe(COUNTED);
    const one = await readData({ ...input, columns: [EXPECTED] });
    expect(names(one)).toEqual(names(both));
  });

  it('starts at its own value where both columns have one', async () => {
    serveHerds(upstream(), ['Chad,TCD,2010,1,', 'Chad,TCD,2019,2,3', 'Chad,TCD,2050,,6']);
    const input = { columns: [EXPECTED], dataset: COWS, entities: ['Chad'] };
    const own = await readData({ ...input, from: '2019' });
    expect(own.changes?.[0]?.results[0]?.start).toEqual({ time: '2019', value: 3 });
    expect(names(own)).toEqual([EXPECTED]);
    const observed = await readData({ ...input, from: '2010' });
    expect(observed.changes?.[0]?.results[0]?.start).toEqual({
      column: COUNTED,
      time: '2010',
      value: 1,
    });
  });

  it('starts at the first projection when the period has no start', async () => {
    serveHerds(upstream(), ['Chad,TCD,2010,1,', 'Chad,TCD,2030,,3', 'Chad,TCD,2050,,6']);
    const input = { columns: [EXPECTED], dataset: COWS, entities: ['Chad'], to: '2050' };
    const page = await readData(input);
    expect(page.changes?.[0]?.results[0]).toMatchObject({
      change: 3,
      start: { time: '2030', value: 3 },
    });
    expect(page.changes?.[0]?.results[0]?.start).not.toHaveProperty('column');
    expect(names(page)).toEqual([EXPECTED]);
  });

  it('has no percentage where the values of either go too far below zero', async () => {
    const input = { columns: [EXPECTED], dataset: COWS, entities: ['Chad'] };
    const start = 'Chad,TCD,2000,9,';
    // The projection reaches as far below zero as the start is above it, and the counts never do.
    serveHerds(upstream(), [start, 'Chad,TCD,2030,,-9', 'Chad,TCD,2050,,2']);
    const page = await readData({ ...input, from: '2000' });
    expect(page.changes?.[0]?.results[0]).toMatchObject({
      change: -7,
      percentChangeOmitted: 'crosses_zero',
      start: { column: COUNTED },
    });
  });

  it('has none where only the observed values do, unless it starts at a projection', async () => {
    const input = { columns: [EXPECTED], dataset: COWS, entities: ['Chad'] };
    const rows = ['Chad,TCD,1990,-30,', 'Chad,TCD,2000,9,', 'Chad,TCD,2030,,4', 'Chad,TCD,2050,,6'];
    serveHerds(upstream(), rows);
    const joined = await readData({ ...input, from: '2000' });
    expect(joined.changes?.[0]?.results[0]).toMatchObject({
      change: -3,
      percentChangeOmitted: 'crosses_zero',
    });
    const own = await readData({ ...input, from: '2030' });
    expect(own.changes?.[0]?.results[0]).toMatchObject({ change: 2, percentChange: 50 });
  });

  it('brings the notes of both columns, and warns of a break in either', async () => {
    const note = { entities: ['Chad'], text: 'New census.', time: 2005 };
    serveHerds(upstream(), ['Chad,TCD,2000,1,', 'Chad,TCD,2010,2,', 'Chad,TCD,2030,,3'], {
      [COUNTED]: { annotations: [note] },
    });
    const input = { columns: [EXPECTED], dataset: COWS, entities: ['Chad'] };
    const page = await readData({ ...input, from: '2000' });
    expect(page.annotations).toEqual([
      { columns: [COUNTED], entities: ['Chad'], from: '2005', text: 'New census.', to: '2005' },
    ]);
    expect(page.notice).toMatch(/^The change for Chad crosses a break in method/);
    // Neither bears on a change that starts after the census.
    const after = await readData({ ...input, from: '2010' });
    expect(after.changes?.[0]?.results[0]?.start.column).toBe(COUNTED);
    expect(after.annotations).toEqual([]);
    expect(after.notice).toBeUndefined();
  });

  it('compares the seasons of the times it joins', async () => {
    serveHerds(
      upstream(),
      ['Chad,TCD,2000-01,1,', 'Chad,TCD,2000-06,2,', 'Chad,TCD,2030-06,,3'],
      {},
      'month',
    );
    const input = { columns: [EXPECTED], dataset: COWS, entities: ['Chad'] };
    expect((await readData({ ...input, from: '2000' })).notice).toBe(
      'A change here runs from 2000-01 to 2030-06, two different parts of the year, so the seasons can account for some of it. Pass from 2000-06 to compare the same month.',
    );
    expect((await readData({ ...input, from: '2000-06' })).notice).toBeUndefined();
  });

  it.each([{ titleShort: 'Cattle' }, { unit: 'herds' }])(
    'is measured alone where the observed column is of something else: %j',
    async (other) => {
      const rows = ['Chad,TCD,2000,1,', 'Chad,TCD,2030,,3', 'Chad,TCD,2050,,6'];
      serveHerds(upstream(), rows, { [COUNTED]: other });
      const input = { columns: [EXPECTED], dataset: COWS, entities: ['Chad'], from: '2000' };
      const page = await readData(input);
      expect(page.changes?.[0]?.results[0]?.start).toEqual({ time: '2030', value: 3 });
      expect(names(page)).toEqual([EXPECTED]);
    },
  );

  it('is not measured when only the latest value is read', async () => {
    serveHerds(upstream(), ['Chad,TCD,2000,1,', 'Chad,TCD,2030,,3', 'Chad,TCD,2050,,6']);
    const input = { columns: [EXPECTED], dataset: COWS, entities: ['Chad'], from: '2000' };
    const latest = await readData({ ...input, latest_only: true });
    expect(latest).not.toHaveProperty('changes');
    expect(names(latest)).toEqual([EXPECTED]);
  });
});

describe('a column pinned to one time', () => {
  const ORIGINAL = `${PINNED}__original_year`;

  it('has no change, and the notice says where its real time is', async () => {
    serveChart(upstream(), Q2);
    const page = await readData({ dataset: Q2, entities: ['Austria'] });
    expect(page.columns.map(({ name }) => name).sort()).toEqual([
      PINNED,
      'total_deaths_per_million',
    ]);
    expect(page.rows.map(({ values }) => values[PINNED])).toEqual([-13.3, -13.3, -13.3]);
    expect(page.changes).toMatchObject([
      { column: 'total_deaths_per_million', results: [{ change: 2485.9128 }] },
    ]);
    expect(page.notice).toContain(`Values in ${PINNED} can be from another time`);
    expect(page.notice).toContain(`add to columns: ${ORIGINAL}.`);
  });

  it('has none when it is named either, and shows its real time when that is asked for', async () => {
    serveChart(upstream(), Q2);
    const columns = [PINNED, ORIGINAL];
    const page = await readData({ columns, dataset: Q2, entities: ['Austria'] });
    expect(page.changes).toEqual([]);
    expect(page.rows.map(({ values }) => values[ORIGINAL])).toEqual(['2020', '2020', undefined]);
    expect(page.notice).toContain(`Values in ${PINNED} can be from another time`);
    expect(page.notice).not.toContain('add to columns');
  });

  it('is explained when no entity is named too', async () => {
    serveChart(upstream(), Q2);
    const page = await readData({ dataset: Q2, limit: 1 });
    expect(page.notice).toContain(`add to columns: ${ORIGINAL}.`);
    const deaths = { columns: ['total_deaths_per_million'], limit: 100 };
    expect((await readData({ dataset: Q2, ...deaths })).notice).toBeUndefined();
  });
});

describe('a note on comparability', () => {
  describe('for 2003 to 2017 in the United States', () => {
    it.each<[string, ToolInput, boolean]>([
      ['the whole series', { entities: ['United States'] }, true],
      ['a period that ends as it starts', { entities: ['USA'], to: '2003' }, true],
      ['a period that starts as it ends', { entities: ['USA'], from: '2017' }, true],
      ['a period before it', { entities: ['USA'], to: '2002' }, false],
      ['a period after it', { entities: ['USA'], from: '2018' }, false],
      ['the latest value', { entities: ['USA'], latest_only: true }, false],
      ['another country', { entities: ['France'] }, false],
      ['every entity', {}, true],
      ['a page without the United States', { limit: 5 }, false],
      ['a page of one row, beside a change across it', { entities: ['USA'], limit: 1 }, true],
    ])('goes with %s when it bears on it', async (_, input, isKept) => {
      const page = await readData({ dataset: 'maternal-mortality', ...input });
      expect(page.annotations).toEqual(
        isKept
          ? [
              {
                columns: ['mmr'],
                entities: ['United States'],
                from: '2003',
                text: 'Values affected by a [change in measurement](https://ourworldindata.org/rise-us-maternal-mortality-rates-measurement).',
                to: '2017',
              },
            ]
          : [],
      );
    });
  });

  describe('dated at one survey', () => {
    const breaks = async (input: ToolInput) => {
      const { annotations } = await readData(input);
      return annotations.map(({ entities, from, to }) => [entities, from, to]);
    };

    it('is cut to the entities in the result', async () => {
      // The upstream lists 7 countries for 2011 and 14 for 2022.
      const dataset = servePoverty('no_spells', 'poverty');
      expect(await breaks({ dataset, entities: ['India', 'Spain'] })).toEqual([
        [['India'], '2011', '2011'],
        [['India'], '2022', '2022'],
      ]);
    });

    it('goes with a row of its own year and not with later ones', async () => {
      const dataset = servePoverty('no_spells', 'poverty');
      const ofIndia = [[['India'], '2022', '2022']];
      expect(await breaks({ dataset, entities: ['India'], from: '2022' })).toEqual(ofIndia);
      expect(await breaks({ dataset, entities: ['India'], from: '2023' })).toEqual([]);
    });

    it('goes with a change that crosses it, whatever rows are on the page', async () => {
      const dataset = servePoverty('no_spells', 'poverty');
      const input = { dataset, entities: ['India'], from: '2012', limit: 1 };
      expect(await breaks({ ...input, from: '2011' })).toEqual([
        [['India'], '2011', '2011'],
        [['India'], '2022', '2022'],
      ]);
    });

    it('does not go with a change that starts at it, when no row shows that year', async () => {
      const dataset = servePoverty('no_spells', 'poverty', (file) =>
        fixtureText(file).replace(
          'India,IND,2009',
          'Chile,CHL,2024,0.39967475458979607,\nIndia,IND,2009',
        ),
      );
      const page = await readData({
        dataset,
        entities: ['Chile', 'India'],
        from: '2022',
        limit: 1,
      });
      expect(rowNames(page)).toEqual(['Chile 2024']);
      expect(page.changes?.[0]?.results[1]?.start.time).toBe('2022');
      expect(page.annotations).toEqual([]);
    });
  });

  it('without a time goes with its entity at any, and only with its own column', async () => {
    serveChart(upstream(), VS_GDP);
    const input = { dataset: VS_GDP, entities: ['Western offshoots (Maddison)', 'World'] };
    expect((await readData(input)).annotations).toEqual([
      {
        columns: ['gdp_per_capita'],
        entities: ['Western offshoots (Maddison)'],
        text: 'United States, Canada, Australia and New Zealand',
      },
    ]);
    const other = await readData({ ...input, columns: ['population_historical'] });
    expect(other.annotations).toEqual([]);
  });

  it('without an entity goes with all of them, in the dataset’s own spelling of time', async () => {
    const metadata = fixtureJson(`${DAILY}.metadata.json`);
    for (const column of Object.values<{ annotations?: object[] }>(metadata.columns)) {
      column.annotations = [{ text: 'Testing changed.', time: '2021-02-13' }];
    }
    serveChart(upstream(), DAILY, { csv: csvFixture(`${DAILY}.csv`), metadata: json(metadata) });
    const { annotations } = await readData({ dataset: DAILY });
    expect(annotations).toEqual([
      {
        columns: ['Deaths', 'Cases'],
        from: '2021-02-13',
        text: 'Testing changed.',
        to: '2021-02-13',
      },
    ]);
    expect((await readData({ dataset: DAILY, to: '2021-02-12' })).annotations).toEqual([]);
  });
});

describe('a change that is not all real', () => {
  it('because it crosses breaks in method is named in the notice', async () => {
    const dataset = servePoverty('no_spells', 'poverty');
    const page = await readData({ dataset, entities: ['India', 'Ethiopia'] });
    expect(page.notice).toContain(
      'The change for India crosses a break in method, so part of it can come from the new method and not from real change. annotations says when each break was.',
    );
    expect(page.annotations).toMatchObject([
      { entities: ['India'], from: '2011' },
      { entities: ['India'], from: '2022' },
    ]);
  });

  it('because it runs from one season to another says how to compare the same month', async () => {
    const rows = ['Chad,TCD,2015-01,1', 'Chad,TCD,2015-06,30', 'Chad,TCD,2026-06,35'];
    serveCows(upstream(), rows, { kind: 'month' });
    const input = { dataset: COWS, entities: ['Chad'] };
    expect((await readData(input)).notice).toBe(
      'A change here runs from 2015-01 to 2026-06, two different parts of the year, so the seasons can account for some of it. Pass from 2015-06 to compare the same month.',
    );
    expect((await readData({ ...input, from: '2015-06' })).notice).toBeUndefined();
  });

  it.each([
    ['that month is the end', ['2026-01', '2026-06']],
    ['the series begins after it', ['2015-08', '2026-06']],
    ['it has no value', ['2015-01', '2015-08', '2026-06']],
  ])('because of the season names no month to start in when %s', async (_, months) => {
    // Peru has a value in every month asked about, so the dataset does write them.
    const others = ['2015-06', '2026-06'].map((month) => `Peru,PER,${month},1`);
    const rows = months.map((month, index) => `Chad,TCD,${month},${index}`);
    serveCows(upstream(), [...rows, ...others], { kind: 'month' });
    const { notice } = await readData({ dataset: COWS, entities: ['Chad'] });
    expect(notice).toContain('Choose times in the same month of their years to rule that out.');
    expect(notice).not.toContain('Pass from');
  });

  it('between places with other times advises on the month in general', async () => {
    const rows = ['Chad,TCD,2015-01,1', 'Chad,TCD,2026-06,35', 'Peru,PER,2015-06,1'];
    serveCows(upstream(), rows, { kind: 'month' });
    const { notice } = await readData({ dataset: COWS, entities: ['Chad', 'Peru'] });
    expect(notice).toContain('Choose times in the same month of their years to rule that out.');
  });

  it('renders copy-back column and entity names in content[] code spans without escaping', async () => {
    serveChart(upstream(), POPULATION);
    const unmeasured = await answer<DataResult>(getDataTool, {
      dataset: POPULATION,
      entities: ['France'],
    });
    expect(noticeOf(unmeasured)).toContain(`named in columns: ${PROJECTED}.`);
    const [, trailer = ''] = unmeasured.text.split('\n\n\n');
    expect(trailer).toContain(`named in columns: \`${PROJECTED}\`.`);
    expect(trailer).not.toContain('\\_\\_');
    // Copying the exact identifier out of the content[] code span succeeds.
    const copied = /named in columns: `([^`]+)`\./.exec(trailer)?.[1];
    expect(copied).toBe(PROJECTED);
    const rerun = await readData({
      columns: [copied as string],
      dataset: POPULATION,
      entities: ['France'],
    });
    expect(rerun.changes?.[0]?.column).toBe(PROJECTED);

    serveChart(upstream(), Q2);
    const pinned = await answer<DataResult>(getDataTool, {
      dataset: Q2,
      entities: ['Austria'],
    });
    const [, pinnedTrailer = ''] = pinned.text.split('\n\n\n');
    expect(pinnedTrailer).toContain(`Values in \`${PINNED}\` can be`);
    expect(pinnedTrailer).toContain(`add to columns: \`${PINNED}__original_year\`.`);
    expect(pinnedTrailer).not.toContain('\\_\\_');
  });
});
