/**
 * @fileoverview Tests for what globalstats_rank_entities ranks: the time it settles on, the order,
 * change since an earlier time, older values, the column, pages and notes on comparability.
 * @module tests/mcp-server/tools/definitions/rank-entities.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import { rankEntitiesTool } from '@/mcp-server/tools/definitions/rank-entities.tool.js';
import { currentCountries } from '@/services/owid/regions.js';
import {
  answer,
  noticeOf,
  refusal,
  serveChart,
  type ToolInput,
  withOwid,
} from '../../../helpers/dataset-tool.js';
import { type RankingResult, ranksOf, readRanking } from '../../../helpers/expected-ranking.js';
import {
  csvFixture,
  csvPath,
  jsonFixture,
  lookupPath,
  metadataPath,
  SOLAR,
} from '../../../helpers/owid-site.js';
import {
  COUNTED,
  COWS,
  EXPECTED,
  type SmallColumn,
  serveCows,
  serveHerds,
} from '../../../helpers/small-chart.js';
import { failOnUnhandledRejections } from '../../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

const MATERNAL = 'maternal-mortality';
const DAILY = 'daily-covid-cases-deaths-7-day-ra';
const POPULATION = 'population-with-un-projections';
const VS_GDP = 'life-expectancy-vs-gdp-per-capita';
const Q2 = 'q2-gdp-growth-vs-confirmed-deaths-due-to-covid-19-per-million-people';

/** Ranks the chart of cows. */
const rankCows = (input: ToolInput = {}) => readRanking({ dataset: COWS, ...input });

/** Rows as `rank entity value (time)`. */
const valuesOf = ({ rows }: RankingResult) =>
  rows.map(({ entity, rank, time, value }) => `${rank} ${entity} ${value} (${time})`);

/** What a row says of a change, and nothing else. */
const changesOf = ({ rows }: RankingResult) =>
  Object.fromEntries(
    rows.map(({ change, entity, percentChange, percentChangeOmitted, start }) => [
      entity,
      {
        change,
        percentChange,
        percentChangeOmitted,
        start: start && `${start.value} (${start.time})`,
      },
    ]),
  );

/** One country grows, one shrinks, two start at zero or below, one has no start and one no end. */
const HERDS = [
  ...['Chad,TCD,2000,10', 'Chad,TCD,2020,15'],
  ...['Cuba,CUB,2000,100', 'Cuba,CUB,2020,90'],
  ...['Fiji,FJI,2000,0', 'Fiji,FJI,2020,4'],
  'Mali,MLI,2020,50',
  ...['Peru,PER,2000,-2', 'Peru,PER,2020,1'],
  'Togo,TGO,2000,7',
  ...['World,OWID_WRL,2000,200', 'World,OWID_WRL,2020,300'],
];

/** 2019 has all four countries, 2020 two of them and 2021 one. */
const THINNING = [
  ...['Chad,TCD,2019,1', 'Chad,TCD,2020,2'],
  ...['Fiji,FJI,2019,3', 'Fiji,FJI,2020,4'],
  'Mali,MLI,2019,5',
  ...['Peru,PER,2019,6', 'Peru,PER,2021,7'],
  'World,OWID_WRL,2022,8',
];

describe('the time', () => {
  it('is by default the latest with values for half of the countries, and a newer one is named', async () => {
    serveCows(upstream(), THINNING);
    const ranking = await rankCows();
    expect(ranking).toMatchObject({ group: 'countries', order: 'highest', rankBy: 'value' });
    expect(ranking.time).toBe('2020');
    expect(valuesOf(ranking)).toEqual(['1 Fiji 4 (2020)', '2 Chad 2 (2020)']);
    expect(ranking.notice).toContain(
      '2021 has values for 1 of the 4 countries that ever have one, so 2020 was used; pass time 2021 to rank it anyway. A higher max_age_years also ranks countries by older values, which can make a later time the one used.',
    );

    // Following the notice does what it says.
    const newest = await rankCows({ time: '2021' });
    expect(valuesOf(newest)).toEqual(['1 Peru 7 (2021)']);
    expect(newest.notice).not.toContain('was used');
    const older = await rankCows({ max_age_years: 2 });
    expect(valuesOf(older)).toEqual([
      ...['1 Peru 7 (2021)', '2 Mali 5 (2019)', '3 Fiji 4 (2020)', '4 Chad 2 (2020)'],
    ]);
  });

  it('goes further back when just under half have a value', async () => {
    serveCows(upstream(), [...THINNING, 'Togo,TGO,2019,9']);
    const ranking = await rankCows();
    expect(ranking.time).toBe('2019');
    expect(ranksOf(ranking)).toEqual(['1 Togo', '2 Peru', '3 Mali', '4 Fiji', '5 Chad']);
    expect(ranking.notice).toContain('2021 has values for 1 of the 5 countries that ever have one');
  });

  it('is the best covered when none has half, which the notice says', async () => {
    serveCows(upstream(), [
      ...['Chad,TCD,2015,1', 'Cuba,CUB,2016,2', 'Fiji,FJI,2017,3', 'Mali,MLI,2018,4'],
      ...['Peru,PER,2018,5', 'Togo,TGO,2020,6'],
    ]);
    const ranking = await rankCows();
    expect(ranking.time).toBe('2018');
    expect(ranksOf(ranking)).toEqual(['1 Peru', '2 Mali']);
    expect(ranking.notice).toContain(
      'No time has values for half of the 6 countries that ever have one. 2018 has the most, 2, and was used. 2020 has 1; pass time 2020 to rank it anyway. A higher max_age_years also ranks entities by older values.',
    );
  });

  it('is not explained when the last one is well covered', async () => {
    const ranking = await readRanking({ dataset: MATERNAL, within: 'North America (EI)' });
    expect(ranking).toMatchObject({ time: '2020', timeKind: 'year' });
    expect(ranking.notice).not.toMatch(/used|anyway/);
  });

  describe('of daily data', () => {
    const daily = (input: ToolInput) => {
      serveChart(upstream(), DAILY);
      return readRanking({ column: 'Deaths', dataset: DAILY, ...input });
    };

    it('can be a day', async () => {
      const ranking = await daily({ time: '2021-02-12' });
      expect(ranking.timeKind).toBe('day');
      expect(valuesOf(ranking)).toEqual([
        '1 France 438.42856 (2021-02-12)',
        '2 Afghanistan 2.4285715 (2021-02-12)',
      ]);
    });

    it.each([
      ['2021', '2021-02-13'],
      ['2021-Q1', '2021-02-13'],
      ['2021-02', '2021-02-13'],
      ['2021-W06', '2021-02-13'],
      ['2020', '2020-01-09'],
    ])('can be a longer period, in which it is picked: %s', async (period, day) => {
      const ranking = await daily({ time: period });
      expect(ranking.time).toBe(day);
      expect(ranking.rows).toHaveLength(2);
    });

    it('follows the rule of half inside that period too', async () => {
      const lines = ['Chad,TCD,2020-05-01,1', 'Peru,PER,2020-05-01,2', 'Fiji,FJI,2020-05-01,3'];
      const later = ['Chad,TCD,2020-05-20,4', 'Peru,PER,2021-01-01,5', 'Fiji,FJI,2021-01-01,6'];
      serveCows(upstream(), [...lines, ...later], { kind: 'day' });
      const may = await rankCows({ time: '2020-05' });
      expect(may.time).toBe('2020-05-01');
      expect(may.notice).toContain(
        '2020-05-20 has values for 1 of the 3 countries that ever have one, so 2020-05-01 was used; pass time 2020-05-20 to rank it anyway.',
      );
      const week = await rankCows({ time: '2020-W21' });
      expect(week.time).toBe('2020-05-20');
      expect(week.notice).toContain(
        'No time in 2020-W21 has values for half of the 3 countries that ever have one. 2020-05-20 has the most, 1, and was used.',
      );
    });
  });

  describe('without any value', () => {
    it('gives no rows, and the nearest times that have some', async () => {
      const ranking = await readRanking({ dataset: MATERNAL, time: '2005' });
      expect(ranking).toMatchObject({ eligibleCount: 2, rankedCount: 0, rows: [], time: '2005' });
      expect(ranking.notice).toMatch(
        /^No country has a value at 2005\. The nearest times with values are 2003 and 2010\./,
      );
    });

    it.each([
      ['1990', 'The nearest time with values is 2000.'],
      ['2024', 'The nearest time with values is 2020.'],
    ])('has one nearest time outside the data: %s', async (time, nearest) => {
      const ranking = await readRanking({ dataset: MATERNAL, time });
      expect(ranking.rows).toEqual([]);
      expect(ranking.notice).toContain(`No country has a value at ${time}. ${nearest}`);
    });

    it('is said of a longer period as it was written', async () => {
      serveChart(upstream(), DAILY);
      const input = { column: 'Deaths', dataset: DAILY, time: '2020-Q3' };
      const ranking = await readRanking(input);
      expect(ranking).toMatchObject({ rows: [], time: '2020-Q3' });
      expect(ranking.notice).toContain(
        'No country has a value at 2020-Q3. The nearest times with values are 2020-01-09 and 2021-02-12.',
      );
    });

    it('is a decade the data does not have, though 1995 is a year', async () => {
      serveCows(upstream(), ['Chad,TCD,1990,1', 'Chad,TCD,2000,2'], { kind: 'decade' });
      expect(await rankCows({ time: '1990' })).toMatchObject({ rankedCount: 1, time: '1990' });
      const none = await rankCows({ time: '1995' });
      expect(none).toMatchObject({ rankedCount: 0, time: '1995' });
      expect(none.notice).toContain('The nearest times with values are 1990 and 2000.');
    });

    it('leads to the projections that do have some', async () => {
      serveChart(upstream(), POPULATION);
      const ranking = await readRanking({ dataset: POPULATION, time: '2024' });
      expect(ranking.rows).toEqual([]);
      expect(ranking.notice).toContain(
        'No country has a value at 2024. The nearest time with values is 2023. Other columns do have values then: population__sex_all__age_all__variant_medium__projected.',
      );
      const observed = await readRanking({ dataset: POPULATION, time: '2000' });
      expect(observed.notice).not.toContain('Other columns');
    });

    it('is absent when nothing in the group ever has one', async () => {
      serveCows(upstream(), ['Chad,TCD,2020,', 'World,OWID_WRL,2020,5']);
      const ranking = await rankCows();
      expect(ranking).not.toHaveProperty('time');
      expect(ranking).toMatchObject({ eligibleCount: 1, rankedCount: 0, rows: [] });
      expect(ranking.notice).toMatch(/^No country has a value in this column at any time\./);
      // One that was asked for is still shown.
      expect((await rankCows({ time: '2020' })).time).toBe('2020');
    });
  });
});

describe('a time still to come', () => {
  const ROWS = ['Chad,TCD,2020,5', 'Chad,TCD,2100,9', 'Peru,PER,2020,7', 'Peru,PER,2100,8'];
  const FUTURE =
    '2100 is still to come, so the values for it are projections, although the column name does not say so. Set time to an earlier one, such as 2020, to avoid that.';

  it('is said to hold projections, whether it was picked or asked for', async () => {
    serveCows(upstream(), ROWS);
    for (const input of [{}, { time: '2100' }]) {
      const ranking = await rankCows(input);
      expect(ranking).toMatchObject({ rankedCount: 2, time: '2100' });
      expect(ranking.notice).toContain(FUTURE);
    }
    expect((await rankCows({ time: '2020' })).notice ?? '').not.toContain('still to come');
  });

  it('needs no word in a column that is marked as a projection', async () => {
    serveHerds(upstream(), ['Chad,TCD,2020,5,', 'Chad,TCD,2100,,9']);
    const { isProjection } = (await rankCows({ column: EXPECTED })).columns[0] ?? {};
    expect(isProjection).toBe(true);
    expect((await rankCows({ column: EXPECTED })).notice ?? '').not.toContain('still to come');
  });

  it('needs no word when every value let in is from before it', async () => {
    serveHerds(upstream(), ['Chad,TCD,2020,5,', 'Chad,TCD,2100,,9']);
    const ranking = await rankCows({ column: COUNTED, max_age_years: 90, time: '2100' });
    expect(ranking).toMatchObject({ rankedCount: 1, rows: [{ time: '2020' }] });
    expect(ranking.notice ?? '').not.toContain('still to come');
  });

  it('needs a word when only some of the values let in are from before it', async () => {
    serveCows(upstream(), ['Chad,TCD,2020,5', 'Peru,PER,2100,9']);
    const ranking = await rankCows({ max_age_years: 90, time: '2100' });
    expect(ranking.rankedCount).toBe(2);
    expect(ranking.notice).toContain('2100 is still to come');
  });

  it('is advised against with a time that ranks somebody, if there is one', async () => {
    const goats = ['Chad,TCD,2024,,1', 'Peru,PER,2024,,1'];
    const cows = ['Chad,TCD,2020,5,', 'Chad,TCD,2100,9,', 'Peru,PER,2100,8,'];
    serveCows(upstream(), [...cows, ...goats], { columns: { cows: {}, goats: {} } });
    const { notice } = await rankCows({ column: 'cows' });
    expect(notice).toContain('Set time to an earlier one, such as 2020, to avoid that.');
    const peru = await rankCows({ column: 'cows', within: 'South America' });
    expect(peru.notice).toContain('2100 is still to come');
    expect(peru.notice).not.toContain('Set time to an earlier one');
  });

  it('is not advised against with a time that the change could not start before', async () => {
    serveCows(upstream(), [...ROWS, 'Chad,TCD,2050,6', 'Peru,PER,2050,6']);
    for (const change_from of ['2020', '2050']) {
      const { notice } = await rankCows({ change_from, rank_by: 'change' });
      expect(notice).toContain('2100 is still to come, so the values for it are projections');
      expect(notice).not.toContain('Set time to an earlier one');
    }
  });

  it('says nothing of values when there are none', async () => {
    serveHerds(upstream(), ['Chad,TCD,2020,5,', 'Chad,TCD,2100,,9']);
    const { notice, rankedCount } = await rankCows({ column: COUNTED, time: '2100' });
    expect(rankedCount).toBe(0);
    expect(notice ?? '').not.toContain('still to come');
  });
});

describe('the order', () => {
  it('starts at either end', async () => {
    serveCows(upstream(), HERDS);
    const highest = await rankCows();
    expect(ranksOf(highest)).toEqual(['1 Cuba', '2 Mali', '3 Chad', '4 Fiji', '5 Peru']);
    const lowest = await rankCows({ order: 'lowest' });
    expect(ranksOf(lowest)).toEqual(['1 Peru', '2 Fiji', '3 Chad', '4 Mali', '5 Cuba']);
    expect(lowest.order).toBe('lowest');
  });

  const TIES = [
    ...['Peru,PER,2020,5', 'Chad,TCD,2020,9', 'Mali,MLI,2020,5', 'Cuba,CUB,2020,5'],
    ...['Fiji,FJI,2020,2', 'Togo,TGO,2020,9'],
  ];

  it('gives equal values one rank, lists them by name and skips the ranks after', async () => {
    serveCows(upstream(), TIES);
    expect(ranksOf(await rankCows())).toEqual([
      ...['1 Chad', '1 Togo', '3 Cuba', '3 Mali', '3 Peru', '6 Fiji'],
    ]);
    expect(ranksOf(await rankCows({ order: 'lowest' }))).toEqual([
      ...['1 Fiji', '2 Cuba', '2 Mali', '2 Peru', '5 Chad', '5 Togo'],
    ]);
  });

  it('is the same on every page, through the middle of a tie', async () => {
    serveCows(upstream(), TIES);
    const first = await rankCows({ limit: 4 });
    expect(ranksOf(first)).toEqual(['1 Chad', '1 Togo', '3 Cuba', '3 Mali']);
    expect(first).toMatchObject({ nextOffset: 4, rankedCount: 6 });
    const second = await rankCows({ limit: 4, offset: 4 });
    expect(ranksOf(second)).toEqual(['3 Peru', '6 Fiji']);
    expect(second).not.toHaveProperty('nextOffset');
  });
});

describe('change since an earlier time', () => {
  it('is shown beside the value when the ranking is by value', async () => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows({ change_from: '2000' });
    expect(ranking).toMatchObject({ changeFrom: '2000', rankBy: 'value', time: '2020' });
    expect(ranking).not.toHaveProperty('changeUnit');
    expect(ranksOf(ranking)).toEqual(['1 Cuba', '2 Mali', '3 Chad', '4 Fiji', '5 Peru']);
    expect(changesOf(ranking)).toEqual({
      Chad: { change: 5, percentChange: 50, start: '10 (2000)' },
      Cuba: { change: -10, percentChange: -10, start: '100 (2000)' },
      Fiji: { change: 4, percentChangeOmitted: 'zero_base', start: '0 (2000)' },
      // It has a value for 2020 and none for 2000.
      Mali: {},
      Peru: { change: 3, percentChangeOmitted: 'negative_base', start: '-2 (2000)' },
    });
    expect(ranking.notice).toBe(
      "1 country has no value at 2020, no change since 2000 can be given for 1 country, and the dataset does not cover 242 of today's countries and territories. Set include_missing to name them.",
    );
  });

  it('can be what is ranked', async () => {
    serveCows(upstream(), HERDS);
    const risen = await rankCows({ change_from: '2000', rank_by: 'change' });
    expect(ranksOf(risen)).toEqual(['1 Chad', '2 Fiji', '3 Peru', '4 Cuba']);
    expect(risen).toMatchObject({ eligibleCount: 6, rankBy: 'change', rankedCount: 4 });
    const fallen = await rankCows({ change_from: '2000', order: 'lowest', rank_by: 'change' });
    expect(ranksOf(fallen)).toEqual(['1 Cuba', '2 Peru', '3 Fiji', '4 Chad']);
  });

  it('can be ranked as a percentage, where a start of zero or less has none', async () => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows({ change_from: '2000', rank_by: 'percent_change' });
    expect(ranksOf(ranking)).toEqual(['1 Chad', '2 Cuba']);
    expect(ranking).toMatchObject({ eligibleCount: 6, rankedCount: 2 });
    expect(ranking.leftOut).toMatchObject({ withoutChangeCount: 3, withoutValueCount: 1 });
    expect(ranking.notice).toContain('no percent change since 2000 can be given for 3 countries');
  });

  it('is read off real figures with their own digits', async () => {
    const input = { change_from: '2000', dataset: MATERNAL, rank_by: 'percent_change' };
    expect((await readRanking(input)).rows).toEqual([
      {
        change: 9.25949,
        code: 'USA',
        entity: 'United States',
        kind: 'country',
        percentChange: 78.3016005526,
        rank: 1,
        start: { time: '2000', value: 11.825416 },
        time: '2020',
        value: 21.084906,
      },
      {
        change: -1.4523084,
        code: 'FRA',
        entity: 'France',
        kind: 'country',
        percentChange: -15.5138164889,
        rank: 2,
        start: { time: '2000', value: 9.361387 },
        time: '2020',
        value: 7.9090786,
      },
    ]);
  });

  it('is exact to the last digit of long figures', async () => {
    const [start, end] = ['1.2902318499982357', '0.8134083822369576'];
    serveCows(upstream(), [`Spain,ESP,2011,${start}`, `Spain,ESP,2023,${end}`]);
    const { rows } = await rankCows({ change_from: '2011' });
    expect(rows[0]?.change).toBe(-0.4768234677612781);
  });

  describe('in a percentage', () => {
    const SHARES = ['Chad,TCD,2000,40', 'Chad,TCD,2020,60', 'Peru,PER,2000,10', 'Peru,PER,2020,5'];

    it.each<SmallColumn>([
      { unit: '%' },
      { unit: 'percent of cows' },
      { shortUnit: '%', unit: 'x' },
    ])('is in percentage points: %j', async (column) => {
      serveCows(upstream(), SHARES, { columns: { share: column } });
      const ranking = await rankCows({ change_from: '2000', rank_by: 'change' });
      expect(ranking.changeUnit).toBe('percentage points');
      expect(ranksOf(ranking)).toEqual(['1 Chad', '2 Peru']);
      expect(changesOf(ranking)).toEqual({
        Chad: { change: 20, percentChangeOmitted: 'percentage_unit', start: '40 (2000)' },
        Peru: { change: -5, percentChangeOmitted: 'percentage_unit', start: '10 (2000)' },
      });
    });

    it('has no percentage to rank by, and the notice points to change', async () => {
      serveCows(upstream(), SHARES, { columns: { share: { unit: '%' } } });
      const input = { change_from: '2000', rank_by: 'percent_change' };
      const ranking = await rankCows(input);
      expect(ranking).toMatchObject({ eligibleCount: 2, rankedCount: 0, rows: [] });
      expect(ranking.leftOut.withoutChangeCount).toBe(2);
      expect(ranking.notice).toMatch(/^No percent change is given for a column of percentages/);
      expect(ranking.notice).toContain('Set rank_by to change');
      expect(ranking.notice).not.toContain('can be given for');
    });

    it('has no unit of change when none is measured', async () => {
      serveCows(upstream(), SHARES, { columns: { share: { unit: '%' } } });
      expect(await rankCows()).not.toHaveProperty('changeUnit');
    });
  });

  describe('in degrees', () => {
    it('has no percentage to rank by, and the notice points to change', async () => {
      const rows = ['Chad,TCD,2000,20', 'Chad,TCD,2020,22', 'Peru,PER,2000,0.1', 'Peru,PER,2020,1'];
      serveCows(upstream(), rows, { columns: { warmth: { shortUnit: '°C', unit: '°C' } } });
      const ranking = await rankCows({ change_from: '2000', rank_by: 'percent_change' });
      expect(ranking).toMatchObject({ rankedCount: 0, rows: [] });
      expect(ranking.notice).toBe(
        "No percent change is given for temperatures in °C or °F, because their zero is not an absence of heat. Set rank_by to change to rank by degrees. The dataset does not cover 246 of today's countries and territories. Set include_missing to name them.",
      );
      const byChange = await rankCows({ change_from: '2000', rank_by: 'change' });
      expect(byChange).not.toHaveProperty('changeUnit');
      expect(changesOf(byChange)).toEqual({
        Chad: { change: 2, percentChangeOmitted: 'no_true_zero', start: '20 (2000)' },
        Peru: { change: 0.9, percentChangeOmitted: 'no_true_zero', start: '0.1 (2000)' },
      });
    });
  });

  describe('in a measure that goes below zero', () => {
    /** Chad starts well above zero, Fiji as far above it as it was below, and Peru below it. */
    const BALANCES = [
      ...['Chad,TCD,1990,-1', 'Chad,TCD,2000,10', 'Chad,TCD,2020,15'],
      ...['Fiji,FJI,1990,-2', 'Fiji,FJI,2000,2', 'Fiji,FJI,2020,90'],
      ...['Peru,PER,2000,-3', 'Peru,PER,2020,4'],
    ];
    const BELOW_ZERO =
      '2 countries are left out because their values go below 0, where a percent change would mislead. Set rank_by to change to rank them too.';
    const since = { change_from: '2000', include_missing: true, within: 'World' };

    it('leaves out who starts too close to zero, says why, and counts them in the notice', async () => {
      serveCows(upstream(), BALANCES);
      const input = { ...since, entities: ['Fiji'], rank_by: 'percent_change' };
      const ranking = await rankCows(input);
      expect(ranksOf(ranking)).toEqual(['1 Chad']);
      expect(ranking.leftOut.missing?.slice(0, 2)).toEqual([
        {
          code: 'FJI',
          entity: 'Fiji',
          percentChangeOmitted: 'crosses_zero',
          reason: 'no_change',
        },
        {
          code: 'PER',
          entity: 'Peru',
          percentChangeOmitted: 'negative_base',
          reason: 'no_change',
        },
      ]);
      expect(ranking.positions).toEqual([
        {
          change: 88,
          code: 'FJI',
          entity: 'Fiji',
          kind: 'country',
          percentChangeOmitted: 'crosses_zero',
          reason: 'no_change',
          start: { time: '2000', value: 2 },
          time: '2020',
          value: 90,
        },
      ]);
      expect(ranking.notice).toBe(BELOW_ZERO);
      const counted = await rankCows({ ...input, include_missing: false });
      expect(counted.notice).toContain(BELOW_ZERO);
      expect(counted.notice).toContain('No percent change since 2000 can be given for 2 countries');
    });

    it('says the same when nobody is left to rank', async () => {
      serveCows(upstream(), BALANCES.slice(3));
      const ranking = await rankCows({ ...since, rank_by: 'percent_change' });
      expect(ranking).toMatchObject({ rankedCount: 0, rows: [] });
      expect(ranking.notice).toBe(BELOW_ZERO);
    });

    it.each(['change', 'value'])('ranks all of them by %s, without that sentence', async (by) => {
      serveCows(upstream(), BALANCES);
      const ranking = await rankCows({ ...since, rank_by: by });
      expect(ranking.rankedCount).toBe(3);
      expect(changesOf(ranking)).toEqual({
        Chad: { change: 5, percentChange: 50, start: '10 (2000)' },
        Fiji: { change: 88, percentChangeOmitted: 'crosses_zero', start: '2 (2000)' },
        Peru: { change: 7, percentChangeOmitted: 'negative_base', start: '-3 (2000)' },
      });
      expect(ranking.notice).toBeUndefined();
    });

    it('has no percentage for anyone in a score, and the notice points to change', async () => {
      serveCows(upstream(), BALANCES, { columns: { score: { unit: '' } } });
      const ranking = await rankCows({ ...since, rank_by: 'percent_change' });
      expect(ranking).toMatchObject({ rankedCount: 0, rows: [] });
      expect(ranking.leftOut.missing?.slice(0, 3)).toMatchObject(
        ['Chad', 'Fiji', 'Peru'].map((entity) => ({
          entity,
          percentChangeOmitted: 'no_true_zero',
        })),
      );
      expect(ranking.notice).toBe(
        'No percent change is given for a score that goes below 0, because its zero is a convention and not an absence of anything. Set rank_by to change to rank by points.',
      );
      expect(ranksOf(await rankCows({ ...since, rank_by: 'change' }))).toEqual([
        ...['1 Fiji', '2 Peru', '3 Chad'],
      ]);
    });
  });

  describe('across a break in method', () => {
    const note = (time: number, ...entities: string[]) => ({ entities, text: 'New survey.', time });
    const rows = ['Chad,TCD', 'Mali,MLI', 'Peru,PER', 'Fiji,FJI'].flatMap((place) => [
      `${place},2000,1`,
      `${place},2020,2`,
    ]);

    it('names who has one, and counts more than three', async () => {
      const annotations = [note(2010, 'Chad', 'Mali'), note(2000, 'Peru')];
      serveCows(upstream(), rows, { columns: { cows: { annotations } } });
      expect((await rankCows({ change_from: '2000' })).notice).toMatch(
        /^The changes for Chad and Mali cross a break in method, so part of each can come from the new method and not from real change\. annotations says when each break was\./,
      );
      // Only what is shown counts: the first page has Chad alone.
      expect((await rankCows({ change_from: '2000', limit: 1 })).notice).toMatch(
        /^The change for Chad crosses a break in method, so part of it can come/,
      );
      expect((await rankCows()).notice).not.toContain('break in method');
    });

    it('counts more than three', async () => {
      const annotations = [note(2010, 'Chad', 'Fiji', 'Mali', 'Peru')];
      serveCows(upstream(), rows, { columns: { cows: { annotations } } });
      expect((await rankCows({ change_from: '2000' })).notice).toMatch(
        /^The changes for 4 of these entities cross a break in method/,
      );
    });
  });

  describe('in months', () => {
    /** The herd grows by one each month of a year and starts over in January. */
    const months = ['2000', '2001'].flatMap((year) =>
      ['01', '06', '12'].flatMap((month) => [
        `Chad,TCD,${year}-${month},${month}`,
        `Peru,PER,${year}-${month},${month}`,
      ]),
    );
    const untilJune = months.filter((row) => !row.includes('2001-12'));

    it('since a year starts in the same month of it', async () => {
      serveCows(upstream(), untilJune, { kind: 'month' });
      const ranking = await rankCows({ change_from: '2000' });
      expect(ranking).toMatchObject({ changeFrom: '2000-06', time: '2001-06' });
      expect(changesOf(ranking).Chad?.change).toBe(0);
      expect(ranking.notice).not.toContain('parts of the year');
    });

    it('since another month warns of the seasons', async () => {
      serveCows(upstream(), untilJune, { kind: 'month' });
      const ranking = await rankCows({ change_from: '2000-12' });
      expect(ranking.notice).toMatch(
        /^A change here runs from 2000-12 to 2001-06, two different parts of the year, so the seasons can account for some of it\. Pass change_from 2000-06 to compare the same month\./,
      );
    });

    it.each([
      ['that month is the one ranked at', '2001-01'],
      ['nobody has a value in it', '2000-12'],
    ])('names no month to start in when %s', async (_, change_from) => {
      const rows = untilJune.filter((row) => !row.includes('2000-06'));
      serveCows(upstream(), rows, { kind: 'month' });
      const ranking = await rankCows({ change_from });
      expect(ranking).toMatchObject({ changeFrom: change_from, time: '2001-06' });
      expect(ranking.notice).toContain(
        'Choose times in the same month of their years to rule that out.',
      );
      expect(ranking.notice).not.toContain('Pass change_from');
    });

    it.each([
      [1, 'Choose times in the same month of their years to rule that out.'],
      [2, 'Pass change_from 2000-06 to compare the same month.'],
    ])(
      'names a month to start in once half of them have a value in it: %i of 3',
      async (count, advice) => {
        const places = ['Chad,TCD', 'Mali,MLI', 'Peru,PER'];
        serveCows(
          upstream(),
          places.flatMap((place, index) =>
            (index < count ? ['2000-06', '2000-12', '2001-06'] : ['2000-12', '2001-06']).map(
              (month) => `${place},${month},1`,
            ),
          ),
          { kind: 'month' },
        );
        expect((await rankCows({ change_from: '2000-12' })).notice).toContain(advice);
      },
    );

    it('since a month nobody has a value in says nothing of seasons', async () => {
      serveCows(upstream(), untilJune, { kind: 'month' });
      const ranking = await rankCows({ change_from: '2000-11' });
      expect(ranking.leftOut.withoutChangeCount).toBe(2);
      expect(ranking.notice).not.toContain('parts of the year');
    });
  });

  describe('from a time', () => {
    it('that is picked in a longer period, before the one ranked at', async () => {
      const days = ['2020-02-01', '2020-03-01', '2020-04-01'];
      const lines = ['Chad,TCD', 'Peru,PER'].flatMap((place, index) =>
        days.map((day, month) => `${place},${day},${(index + 1) * 10 ** month}`),
      );
      serveCows(upstream(), [...lines, 'Mali,MLI,2020-02-01,5'], { kind: 'day' });
      const ranking = await rankCows({ change_from: '2020', time: '2020-04-01' });
      expect(ranking.changeFrom).toBe('2020-03-01');
      expect(changesOf(ranking).Peru).toMatchObject({ change: 180, start: '20 (2020-03-01)' });

      // April is the end of the change, so its start is looked for before it.
      const same = await rankCows({ change_from: '2020', time: '2020' });
      expect(same).toMatchObject({ changeFrom: '2020-03-01', time: '2020-04-01' });
    });

    it('that a newer one was passed over for, which the notice says', async () => {
      const lines = [
        ...['Chad,TCD,2020-01-01,1', 'Peru,PER,2020-01-01,2', 'Mali,MLI,2020-01-01,3'],
        ...['Chad,TCD,2020-06-01,4', 'Chad,TCD,2021-01-02,5', 'Peru,PER,2021-01-02,6'],
      ];
      serveCows(upstream(), lines, { kind: 'day' });
      const ranking = await rankCows({ change_from: '2020', time: '2021-01-02' });
      expect(ranking.changeFrom).toBe('2020-01-01');
      expect(ranking.notice).toContain(
        '2020-06-01 has values for 1 of the 3 countries that ever have one, so 2020-01-01 was used; pass change_from 2020-06-01 to measure from it anyway.',
      );
    });

    it('that has no values keeps every rank by value, and names the nearest times', async () => {
      serveCows(upstream(), HERDS);
      const ranking = await rankCows({ change_from: '2010' });
      expect(ranking).toMatchObject({ changeFrom: '2010', rankedCount: 5 });
      expect(ranking.leftOut.withoutChangeCount).toBe(5);
      expect(changesOf(ranking)).toMatchObject({ Chad: {}, Cuba: {} });
      expect(ranking.notice).toContain(
        'No country has a value at 2010 to measure change from. The nearest times with values are 2000 and 2020.',
      );
      const byChange = await rankCows({ change_from: '2010', rank_by: 'change' });
      expect(byChange).toMatchObject({ eligibleCount: 6, rankedCount: 0, rows: [] });
    });
  });
});

describe('the change to a projection from an observed value', () => {
  /** Chad and Peru were counted until 2020. Mali was never counted, and Fiji has no projection. */
  const COUNTS = [
    ...['Chad,TCD,2000,10,', 'Chad,TCD,2020,20,', 'Chad,TCD,2030,,30', 'Chad,TCD,2050,,15'],
    ...['Peru,PER,2000,40,', 'Peru,PER,2020,50,', 'Peru,PER,2030,,60', 'Peru,PER,2050,,20'],
    ...['Mali,MLI,2030,,5', 'Mali,MLI,2050,,6'],
    'Fiji,FJI,2000,7,',
    ...['World,OWID_WRL,2000,57,', 'World,OWID_WRL,2050,,41'],
  ];
  const rankHerds = (input: ToolInput = {}) =>
    rankCows({ column: EXPECTED, time: '2050', ...input });
  const columnsOf = ({ columns, credit }: RankingResult) => [
    columns.map(({ isProjection, name }) => [name, isProjection]),
    credit.citations.flatMap(({ columns: names }) => names),
  ];

  it('is ranked, and each start names the column it is from', async () => {
    serveHerds(upstream(), COUNTS);
    const input = { change_from: '2000', entities: ['World', 'Mali'], include_missing: true };
    const ranking = await rankHerds({ ...input, order: 'lowest', rank_by: 'change' });
    expect(ranking).toMatchObject({ changeFrom: '2000', column: EXPECTED, time: '2050' });
    expect(ranksOf(ranking)).toEqual(['1 Peru', '2 Chad']);
    expect(ranking.rows.map(({ change, percentChange, start }) => [change, percentChange, start]))
      // -20 of 40, and 5 of 10
      .toEqual([
        [-20, -50, { column: COUNTED, time: '2000', value: 40 }],
        [5, 50, { column: COUNTED, time: '2000', value: 10 }],
      ]);
    expect(ranking.positions).toMatchObject([
      { change: -16, entity: 'World', start: { column: COUNTED, value: 57 } },
      // Its only values are projections, and the first of them is the nearest to 2000.
      { entity: 'Mali', nearestAfter: '2030', reason: 'no_change', value: 6 },
    ]);
    expect(ranking.leftOut.missing?.slice(0, 2)).toEqual([
      { code: 'FJI', entity: 'Fiji', reason: 'no_value' },
      { code: 'MLI', entity: 'Mali', nearestAfter: '2030', reason: 'no_change' },
    ]);
    expect(columnsOf(ranking)).toEqual([
      [
        [EXPECTED, true],
        [COUNTED, false],
      ],
      expect.arrayContaining([EXPECTED, COUNTED]),
    ]);
  });

  it('is shown beside the value when the ranking is by value, on every page', async () => {
    serveHerds(upstream(), COUNTS);
    const first = await rankHerds({ change_from: '2020', limit: 2 });
    expect(changesOf(first)).toMatchObject({
      Chad: { change: -5, start: '20 (2020)' },
      Peru: { change: -30, start: '50 (2020)' },
    });
    // Mali alone is on the second page, where the columns and the credit are still those of all.
    const second = await rankHerds({ change_from: '2020', limit: 2, offset: 2 });
    expect(changesOf(second)).toEqual({ Mali: {} });
    expect(columnsOf(second)).toEqual(columnsOf(first));
  });

  it('starts at a projection where there is one, and is then in one column', async () => {
    serveHerds(upstream(), COUNTS);
    const ranking = await rankHerds({ change_from: '2030', rank_by: 'change' });
    expect(changesOf(ranking)).toMatchObject({
      Chad: { change: -15, percentChange: -50 },
      Mali: { change: 1, percentChange: 20 },
      Peru: { change: -40 },
    });
    for (const { start } of ranking.rows) expect(start).not.toHaveProperty('column');
    expect(ranking.columns.map(({ name }) => name)).toEqual([EXPECTED]);
  });

  it('is nobody’s from before the first count, whose time the notice gives', async () => {
    serveHerds(upstream(), COUNTS);
    const input = { change_from: '1999', entities: ['Chad', 'Mali'], rank_by: 'change' };
    const ranking = await rankHerds(input);
    expect(ranking).toMatchObject({ rankedCount: 0, rows: [] });
    expect(ranking.notice).toContain(
      'No country has a value at 1999 to measure change from. The nearest time with values is 2000.',
    );
    expect(ranking.positions).toMatchObject([
      { entity: 'Chad', nearestAfter: '2000' },
      { entity: 'Mali', nearestAfter: '2030' },
    ]);
    expect(ranking.columns.map(({ name }) => name)).toEqual([EXPECTED]);
  });

  it('is not measured when the observed column is ranked, which leads to the projection', async () => {
    serveHerds(upstream(), COUNTS);
    const ranking = await rankCows({ change_from: '2000', rank_by: 'change', time: '2050' });
    expect(ranking).toMatchObject({ column: COUNTED, rankedCount: 0 });
    expect(ranking.notice).toContain(`Other columns do have values then: ${EXPECTED}.`);
  });

  it('counts both columns when it picks a time in a longer period', async () => {
    const rows = [
      ...['Chad,TCD,2020-01-01,1,', 'Peru,PER,2020-01-01,2,', 'Chad,TCD,2020-06-01,,3'],
      ...['Chad,TCD,2021-03-01,,4', 'Peru,PER,2021-03-01,,5', 'Mali,MLI,2021-03-01,,6'],
    ];
    serveHerds(upstream(), rows, {}, 'day');
    const ranking = await rankHerds({ change_from: '2020', time: '2021-03-01' });
    expect(ranking.changeFrom).toBe('2020-01-01');
    expect(ranking.notice).toContain(
      '2020-06-01 has values for 1 of the 3 countries that ever have one, so 2020-01-01 was used',
    );
  });

  it('starts at the latest value in reach of either column with max_age_years', async () => {
    serveHerds(upstream(), COUNTS);
    const ranking = await rankHerds({ change_from: '2031', max_age_years: 11 });
    expect(changesOf(ranking).Chad?.start).toBe('30 (2030)');
    const earlier = await rankHerds({ change_from: '2029', max_age_years: 9 });
    expect(earlier.rows.map(({ entity, start }) => [entity, start])).toEqual([
      ['Peru', { column: COUNTED, time: '2020', value: 50 }],
      ['Chad', { column: COUNTED, time: '2020', value: 20 }],
      ['Mali', undefined],
    ]);
  });

  it('never starts after the value it runs to', async () => {
    // The counts go on after the only projection, which is all there is to rank.
    serveHerds(upstream(), ['Chad,TCD,2010,,5', 'Chad,TCD,2012,9,', 'Peru,PER,2010,,6']);
    const input = { change_from: '2013', max_age_years: 10, time: '2014' };
    const ranking = await rankHerds({ ...input, entities: ['Chad'] });
    expect(ranking.positions).toEqual([
      {
        code: 'TCD',
        entity: 'Chad',
        kind: 'country',
        percentChangeOmitted: 'single_time',
        rank: 2,
        start: { time: '2010', value: 5 },
        time: '2010',
        value: 5,
      },
    ]);
  });

  it('has a percentage only where the values of both columns allow one', async () => {
    const rows = [
      ...['Chad,TCD,2000,10,', 'Chad,TCD,2030,,-10', 'Chad,TCD,2050,,15'],
      ...['Fiji,FJI,1990,-10,', 'Fiji,FJI,2000,10,', 'Fiji,FJI,2050,,15'],
      ...['Peru,PER,2000,10,', 'Peru,PER,2030,,-9', 'Peru,PER,2050,,15'],
    ];
    serveHerds(upstream(), rows);
    const input = { change_from: '2000', include_missing: true, rank_by: 'percent_change' };
    const ranking = await rankHerds(input);
    expect(ranksOf(ranking)).toEqual(['1 Peru']);
    expect(ranking.leftOut.missing?.slice(0, 2)).toMatchObject([
      { entity: 'Chad', percentChangeOmitted: 'crosses_zero' },
      { entity: 'Fiji', percentChangeOmitted: 'crosses_zero' },
    ]);
  });

  it('has none for anyone in a score that was ever counted below zero', async () => {
    const score = { [COUNTED]: { unit: '' }, [EXPECTED]: { unit: '' } };
    serveHerds(upstream(), ['Chad,TCD,1990,-1,', ...COUNTS], score);
    const ranking = await rankHerds({ change_from: '2000', rank_by: 'percent_change' });
    expect(ranking).toMatchObject({ rankedCount: 0, rows: [] });
    expect(ranking.notice).toMatch(/^No percent change is given for a score that goes below 0/);
  });

  it('is in percentage points for a percentage', async () => {
    const share = { [COUNTED]: { unit: '%' }, [EXPECTED]: { unit: '%' } };
    serveHerds(upstream(), COUNTS, share);
    const ranking = await rankHerds({ change_from: '2000', rank_by: 'change' });
    expect(ranking.changeUnit).toBe('percentage points');
    expect(changesOf(ranking).Chad).toEqual({
      change: 5,
      percentChangeOmitted: 'percentage_unit',
      start: '10 (2000)',
    });
  });

  it('brings the notes of both columns, and warns of a break in either', async () => {
    const annotations = [{ entities: ['Chad'], text: 'New census.', time: 2010 }];
    serveHerds(upstream(), COUNTS, { [COUNTED]: { annotations } });
    const across = await rankHerds({ change_from: '2000' });
    expect(across.annotations).toEqual([
      { columns: [COUNTED], entities: ['Chad'], from: '2010', text: 'New census.', to: '2010' },
    ]);
    expect(across.notice).toMatch(/^The change for Chad crosses a break in method/);
    const after = await rankHerds({ change_from: '2020' });
    expect(after.annotations).toEqual([]);
    expect(after.notice).not.toContain('break in method');
  });

  it('is measured for France on the real chart', async () => {
    serveChart(upstream(), POPULATION);
    const column = 'population__sex_all__age_all__variant_medium__projected';
    const observed = 'population__sex_all__age_all__variant_estimates';
    const input = { change_from: '2023', column, dataset: POPULATION, time: '2025' };
    expect((await readRanking(input)).rows).toEqual([
      {
        change: 211976,
        code: 'FRA',
        entity: 'France',
        kind: 'country',
        percentChange: 0.319054393916,
        rank: 1,
        start: { column: observed, time: '2023', value: 66438828 },
        time: '2025',
        value: 66650804,
      },
    ]);
  });
});

describe('max_age_years', () => {
  /** Surveys, the last of them in 2020. */
  const SURVEYS = [
    ...['Chad,TCD,2009,1', 'Chad,TCD,2015,2'],
    'Fiji,FJI,2014,3',
    ...['Mali,MLI,2010,4', 'Mali,MLI,2020,5'],
    ...['Peru,PER,2005,6', 'Peru,PER,2019,7'],
  ];

  it('ranks by the latest value up to that old, shown with its own time', async () => {
    serveCows(upstream(), SURVEYS);
    const ranking = await rankCows({ max_age_years: 5 });
    expect(ranking.time).toBe('2020');
    expect(valuesOf(ranking)).toEqual(['1 Peru 7 (2019)', '2 Mali 5 (2020)', '3 Chad 2 (2015)']);
    // Fiji’s is six years old.
    expect(ranking.leftOut.withoutValueCount).toBe(1);
    expect(ranking.notice).toContain('1 country has no value at 2020 or in the 5 years before it');

    const wider = await rankCows({ max_age_years: 6 });
    expect(valuesOf(wider)).toContain('3 Fiji 3 (2014)');
    const narrower = await rankCows({ max_age_years: 4, time: '2020' });
    expect(valuesOf(narrower)).toEqual(['1 Peru 7 (2019)', '2 Mali 5 (2020)']);
  });

  it('ranks only values from the time itself when left out', async () => {
    serveCows(upstream(), SURVEYS);
    expect(valuesOf(await rankCows({ time: '2020' }))).toEqual(['1 Mali 5 (2020)']);
  });

  it('applies to the start of a change too', async () => {
    serveCows(upstream(), SURVEYS);
    const input = { change_from: '2010', max_age_years: 5, time: '2020' };
    expect(changesOf(await rankCows(input))).toEqual({
      Chad: { change: 1, percentChange: 100, start: '1 (2009)' },
      Mali: { change: 1, percentChange: 25, start: '4 (2010)' },
      // 2005 is exactly five years before 2010.
      Peru: { change: 1, percentChange: 16.6666666667, start: '6 (2005)' },
    });
    const four = changesOf(await rankCows({ ...input, max_age_years: 4 }));
    expect(four.Peru).toEqual({});
  });

  it('reaches back from a longer period that has no value of its own', async () => {
    const rows = ['Chad,TCD,2020-06-01,1', 'Peru,PER,2019-12-31,2', 'World,OWID_WRL,2021-05-01,3'];
    serveCows(upstream(), rows, { kind: 'day' });
    // A year before 2021 begins is 2020-01-01.
    const ranking = await rankCows({ max_age_years: 1, time: '2021' });
    expect(ranking.time).toBe('2021');
    expect(valuesOf(ranking)).toEqual(['1 Chad 1 (2020-06-01)']);
  });

  it('does not measure an observation against itself', async () => {
    serveCows(upstream(), SURVEYS);
    const input = { change_from: '2016', max_age_years: 6, time: '2020' };
    const ranking = await rankCows({ ...input, entities: ['Fiji'], rank_by: 'change' });
    expect(ranksOf(ranking)).toEqual(['1 Mali']);
    expect(ranking.positions).toEqual([
      {
        code: 'FJI',
        entity: 'Fiji',
        kind: 'country',
        percentChangeOmitted: 'single_time',
        reason: 'no_change',
        start: { time: '2014', value: 3 },
        time: '2014',
        value: 3,
      },
    ]);
  });

  it('reaches surveys that no single year covers half of', async () => {
    const lines = ['Chad,TCD,2017,1', 'Fiji,FJI,2018,2', 'Mali,MLI,2019,3', 'Peru,PER,2020,4'];
    serveCows(upstream(), [...lines, 'World,OWID_WRL,2021,9']);
    const strict = await rankCows();
    expect(strict.notice).toContain('No time has values for half of the 4 countries');
    expect(strict.notice).toContain('A higher max_age_years also ranks entities by older values.');
    const lenient = await rankCows({ max_age_years: 3 });
    // Nothing but World has a value from 2021, so 2020 is as late as it goes.
    expect(lenient).toMatchObject({ rankedCount: 4, time: '2020' });
    expect(lenient.notice).not.toContain('was used');
  });

  it.each([-1, 101, 1.5])('is refused as %d', async (years) => {
    const { error } = await refusal(rankEntitiesTool, { dataset: COWS, max_age_years: years });
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
  });
});

describe('the column', () => {
  it('is the only numeric one when none is named, whatever labels there are', async () => {
    const ranking = await readRanking({ dataset: MATERNAL });
    expect(ranking.column).toBe('mmr');
    expect(ranking.columns).toHaveLength(1);
  });

  it('can be named, and the time follows its own coverage', async () => {
    serveChart(upstream(), VS_GDP);
    const gdp = await readRanking({ column: 'gdp_per_capita', dataset: VS_GDP });
    // Life expectancy goes on to 2023, and GDP ends in 2022.
    expect(gdp.time).toBe('2022');
    expect(valuesOf(gdp)).toEqual([
      '1 France 39065.71 (2022)',
      '2 USSR 19354.709 (2022)',
      '3 Georgia 14360.359 (2022)',
    ]);
    const life = await readRanking({ column: 'life_expectancy_0', dataset: VS_GDP });
    expect(life.time).toBe('2023');
    expect(ranksOf(life)).toEqual(['1 France', '2 Georgia', "3 Cote d'Ivoire"]);
  });

  it('is described with its unit, definition and producer, and no other column is', async () => {
    serveChart(upstream(), VS_GDP);
    const { columns, credit, url } = await readRanking({
      column: 'gdp_per_capita',
      dataset: VS_GDP,
    });
    expect(columns).toEqual([
      expect.objectContaining({
        description: expect.stringMatching(/^Average economic output /),
        indicator: 'indicator:900793',
        isProjection: false,
        name: 'gdp_per_capita',
        timespan: '1-2022',
        type: 'number',
        unit: 'international-$ in 2011 prices',
      }),
    ]);
    expect(url).toBe(`https://ourworldindata.org/grapher/${VS_GDP}`);
    expect(credit).toEqual({
      citations: [
        {
          columns: ['gdp_per_capita'],
          text: 'Bolt and van Zanden – Maddison Project Database 2023 – with minor processing by Our World in Data',
        },
      ],
      license: 'CC BY 4.0',
      publisher: 'Our World in Data',
      url,
    });
  });

  it('is the observed one beside its projection, which is ranked when named', async () => {
    serveChart(upstream(), POPULATION);
    const observed = await readRanking({ dataset: POPULATION });
    expect(observed.columns[0]?.isProjection).toBe(false);
    expect(valuesOf(observed)).toEqual(['1 France 66438828 (2023)']);
    const column = 'population__sex_all__age_all__variant_medium__projected';
    const projected = await readRanking({ column, dataset: POPULATION });
    expect(projected).toMatchObject({ column, columns: [{ isProjection: true }], time: '2025' });
    expect(valuesOf(projected)).toEqual(['1 France 66650804 (2025)']);
  });

  it('measures a projection from its own value when it has one at the start', async () => {
    serveChart(upstream(), POPULATION);
    const column = 'population__sex_all__age_all__variant_medium__projected';
    const input = { change_from: '2024', column, dataset: POPULATION, time: '2025' };
    const ranking = await readRanking(input);
    expect(ranking.rows).toEqual([
      {
        change: 102272,
        code: 'FRA',
        entity: 'France',
        kind: 'country',
        percentChange: 0.153680324609,
        rank: 1,
        start: { time: '2024', value: 66548532 },
        time: '2025',
        value: 66650804,
      },
    ]);
    expect(ranking.columns.map(({ name }) => name)).toEqual([column]);
    expect(ranking.credit.citations.flatMap(({ columns }) => columns)).toEqual([column]);
  });

  it('is a projection when the dataset has nothing else', async () => {
    serveCows(upstream(), ['Chad,TCD,2050,1', 'Peru,PER,2050,2'], {
      columns: { cows__projected: {} },
    });
    const ranking = await rankCows();
    expect(ranking).toMatchObject({ column: 'cows__projected', time: '2050' });
    expect(ranksOf(ranking)).toEqual(['1 Peru', '2 Chad']);
  });

  describe('that the chart pins to one time', () => {
    const PINNED = 'gdp_growth_from_previous_year__2020_q2__in_2020';
    const pinned = (input: ToolInput = {}) => {
      serveChart(upstream(), Q2);
      return readRanking({ column: PINNED, dataset: Q2, ...input });
    };

    it('is ranked at the time its values are from, and a notice says so', async () => {
      const ranking = await pinned({ entities: ['Afghanistan'] });
      expect(ranking).toMatchObject({ eligibleCount: 3, time: '2020', timeKind: 'year' });
      expect(valuesOf(ranking)).toEqual(['1 Austria -13.3 (2020)', '2 Belgium -14.5 (2020)']);
      expect(ranking.positions).toMatchObject([{ entity: 'Afghanistan', reason: 'no_value' }]);
      expect(ranking.notice).toContain(
        `The chart repeats each value of ${PINNED} at times it is not from. Here it counts only at its own time, given as a year.`,
      );
    });

    it('takes times in the unit of that time, not of the rows', async () => {
      expect((await pinned({ time: '2020' })).rankedCount).toBe(2);
      const elsewhere = await pinned({ time: '2025' });
      expect(elsewhere.rows).toEqual([]);
      expect(elsewhere.notice).toContain('The nearest time with values is 2020.');
      const day = { column: PINNED, dataset: Q2, time: '2020-01-04' };
      const { error } = await refusal(rankEntitiesTool, day);
      expect(error.data).toMatchObject({ example: '2020', reason: 'invalid_time' });
    });

    it('does not stand in the way of the other column', async () => {
      serveChart(upstream(), Q2);
      const ranking = await readRanking({ column: 'total_deaths_per_million', dataset: Q2 });
      expect(ranking).toMatchObject({ time: '2025-08-02', timeKind: 'day' });
      expect(ranksOf(ranking)).toEqual(['1 Belgium', '2 Austria', '3 Afghanistan']);
      expect(ranking.notice).not.toContain('The chart repeats');
    });

    it('is not offered for a time it has no values from', async () => {
      const columns = { cows: {}, goats__in_2020: {}, goats__in_2020__original_year: {} };
      const rows = ['Chad,TCD,2018,1,5,2020', 'Chad,TCD,2019,,5,2020', 'Chad,TCD,2020,3,5,'];
      serveCows(upstream(), rows, { columns });
      const ranking = await rankCows({ column: 'cows', time: '2019' });
      expect(ranking.notice).toContain('No country has a value at 2019.');
      expect(ranking.notice).not.toContain('Other columns');
      const goats = await rankCows({ column: 'goats__in_2020' });
      expect(valuesOf(goats)).toEqual(['1 Chad 5 (2020)']);
    });
  });
});

describe('the dataset', () => {
  it('that was renamed is served under its new name, with the old one beside it', async () => {
    const ranking = await readRanking({ dataset: 'share-electricity-solar', time: '2025' });
    expect(ranking).toMatchObject({ dataset: SOLAR, redirectedFrom: 'share-electricity-solar' });
    expect(valuesOf(ranking)).toEqual(['1 France 5.582652 (2025)']);
  });

  it('can be a link, whose places and times are not applied', async () => {
    const link = `https://ourworldindata.org/grapher/${MATERNAL}?country=~FRA&time=2000`;
    const ranking = await readRanking({ dataset: link });
    expect(ranking).toMatchObject({ dataset: MATERNAL, positions: [], time: '2020' });
    expect(ranking.notice).toContain('country and time selection in the link was not applied');
  });

  it('can be a link, and the notice names only inputs that a ranking has', async () => {
    const link = `https://ourworldindata.org/grapher/${MATERNAL}?country=~FRA&time=2000`;
    const { notice } = await readRanking({ dataset: link });
    expect(Object.keys(rankEntitiesTool.input.shape)).not.toContain('from');
    expect(notice).not.toMatch(/\bfrom and to\b/);
  });
});

describe('a page', () => {
  /** Models of cow, none of which is a country, the last with the most. */
  const serveModels = (count: number) =>
    serveCows(
      upstream(),
      Array.from({ length: count }, (_, index) => `Cow ${index + 1},,2020,${index + 1}`),
    );

  it('has 20 rows unless told otherwise, and says where the next one starts', async () => {
    serveModels(45);
    const first = await rankCows();
    expect(first).toMatchObject({ nextOffset: 20, rankedCount: 45 });
    expect(first.rows).toHaveLength(20);
    expect(ranksOf(first)[0]).toBe('1 Cow 45');
    expect(first.notice).toContain('45 rows match. Continue with offset 20.');

    const all = [...ranksOf(first)];
    let page = first;
    while (page.nextOffset !== undefined) {
      page = await rankCows({ offset: page.nextOffset });
      all.push(...ranksOf(page));
    }
    expect(all).toEqual(Array.from({ length: 45 }, (_, index) => `${index + 1} Cow ${45 - index}`));
  });

  it('ends with the last row and offers no other', async () => {
    serveModels(4);
    const page = await rankCows({ limit: 2, offset: 2 });
    expect(ranksOf(page)).toEqual(['3 Cow 2', '4 Cow 1']);
    expect(page).not.toHaveProperty('nextOffset');
    expect(page.notice).not.toContain('Continue');
  });

  it.each([4, 900])('past the end is empty and gives the count: offset %i', async (offset) => {
    serveModels(4);
    const page = await rankCows({ entities: ['Cow 4'], offset });
    expect(page).toMatchObject({ rankedCount: 4, rows: [] });
    expect(page).not.toHaveProperty('nextOffset');
    expect(page.notice).toContain(`4 rows match, and offset ${offset} is past the last one.`);
    // Where it stands does not depend on the page.
    expect(page.positions).toMatchObject([{ entity: 'Cow 4', rank: 1 }]);
  });

  it('has at most 5,000 rows, and a larger limit is served with a notice', async () => {
    serveModels(5003);
    // Reading so many rows back from the text would take longer than the ranking does.
    const clamped = await answer<RankingResult>(rankEntitiesTool, { dataset: COWS, limit: 6000 });
    expect(clamped.result.rows).toHaveLength(5000);
    expect(clamped.result).toMatchObject({ nextOffset: 5000, rankedCount: 5003 });
    expect(noticeOf(clamped)).toMatch(
      /^limit 6000 is above the maximum of 5000, so 5000 was used\./,
    );
    const rest = await rankCows({ limit: 5000, offset: 5000 });
    expect(ranksOf(rest)).toEqual(['5001 Cow 3', '5002 Cow 2', '5003 Cow 1']);
    expect(rest.notice).not.toContain('above the maximum');
  });

  it('is refused over 5,000 rows when the operator turned the clamp off', async () => {
    vi.resetModules();
    vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', 'false');
    try {
      const strict = await import('@/mcp-server/tools/definitions/rank-entities.tool.js');
      const { structuredContent } = await runToolContract(strict.rankEntitiesTool, {
        dataset: COWS,
        limit: 5001,
      });
      expect(structuredContent).toMatchObject({ error: { code: JsonRpcErrorCode.InvalidParams } });
      expect(upstream().requests).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it.each([
    [{ limit: 0 }],
    [{ limit: 2.5 }],
    [{ offset: -1 }],
    [{ offset: 0.5 }],
    [{ time: 'last year' }],
    [{ change_from: '2020-1' }],
    [{ rank_by: 'growth' }],
    [{ order: 'desc' }],
    [{ group: 'regions' }],
    [{ entities: Array(501).fill('France') }],
  ])('is refused for %j before any request', async (input) => {
    const { error } = await refusal(rankEntitiesTool, { dataset: COWS, ...input });
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(upstream().requests).toHaveLength(0);
  });

  it('takes blank and empty inputs as unset', async () => {
    serveCows(upstream(), HERDS);
    const blank = { change_from: '', column: ' ', entities: [], time: '', within: '' };
    expect(await rankCows(blank)).toEqual(await rankCows());
  });
});

describe('a note on comparability', () => {
  const NOTE = { entities: ['United States'], from: '2003', to: '2017' };

  it.each<[string, ToolInput, boolean]>([
    ['a change across it', { change_from: '2000' }, true],
    ['a change that ends in it', { change_from: '2000', time: '2010' }, true],
    ['a change that starts in it', { change_from: '2017' }, true],
    ['a value in it', { time: '2010' }, true],
    ['a value after it', { time: '2020' }, false],
    ['a page without the United States', { change_from: '2000', limit: 1, offset: 1 }, false],
    [
      'a page without it that names it',
      { change_from: '2000', entities: ['USA'], limit: 1, offset: 1 },
      true,
    ],
  ])('goes with %s when it bears on it', async (_, input, isKept) => {
    const ranking = await readRanking({ dataset: MATERNAL, ...input });
    expect(ranking.annotations.map(({ entities, from, to }) => ({ entities, from, to }))).toEqual(
      isKept ? [NOTE] : [],
    );
  });

  it.each([
    ['at its start, after which both values come', 2000, false],
    ['between its two values', 2010, true],
    ['at its end, which it separates from the start', 2020, true],
    ['before it', 1999, false],
    ['after it', 2021, false],
  ])('that dates a break %s: %#', async (_, time, isKept) => {
    const annotations = [{ entities: ['Chad', 'Togo'], text: 'New census.', time }];
    serveCows(upstream(), HERDS, { columns: { cows: { annotations } } });
    const ranking = await rankCows({ change_from: '2000' });
    const note = { columns: ['cows'], entities: ['Chad'], from: `${time}`, text: 'New census.' };
    expect(ranking.annotations).toEqual(isKept ? [{ ...note, to: `${time}` }] : []);
  });

  it('at the start of others still goes with a value of that very time', async () => {
    // Mali’s only value is from the year of the break, so it has no change to separate.
    const annotations = [{ entities: ['Chad', 'Mali'], text: 'New census.', time: 2000 }];
    const rows = ['Chad,TCD,2000,1', 'Chad,TCD,2004,2', 'Mali,MLI,2000,3'];
    serveCows(upstream(), rows, { columns: { cows: { annotations } } });
    const ranking = await rankCows({ change_from: '2000', max_age_years: 5, time: '2004' });
    expect(ranking.annotations).toMatchObject([{ entities: ['Mali'], from: '2000' }]);
  });

  it('goes with the change in poverty since a survey, on the real chart', async () => {
    upstream()
      .on(metadataPath('poverty'), jsonFixture('poverty.metadata.json'))
      .on(csvPath('poverty'), csvFixture('poverty.csv'))
      .on(lookupPath('poverty'), jsonFixture('poverty.dimensions.json'));
    const view = 'indicator=headcount_ratio&poverty_line=_300&survey_comparability=no_spells';
    const ranking = await readRanking({
      change_from: '2011',
      dataset: `poverty?${view}`,
      order: 'lowest',
      rank_by: 'change',
    });
    expect(ranking).toMatchObject({ changeUnit: 'percentage points', time: '2023' });
    expect(ranksOf(ranking)).toEqual(['1 India', '2 Spain']);
    expect(ranking.rows[0]?.change).toBe(-24.552284367382526);
    // India has breaks in 2011 and 2022. The first is where the change starts.
    expect(ranking.annotations).toMatchObject([{ entities: ['India'], from: '2022', to: '2022' }]);
  });
});

describe('qualifying columns when change_from has no values (#17) and notice code spans (#16)', () => {
  const URBAN_EST = 'value__metric_popshare__location_type_urban_total__data_type_estimates';
  const URBAN_PROJ =
    'value__metric_popshare__location_type_urban_total__data_type_projections__projected';

  it('names a same-unit observed column that cannot pair by title, with code spans in content[]', async () => {
    serveCows(upstream(), ['Chad,TCD,1990,20,', 'Chad,TCD,2020,30,30', 'Chad,TCD,2030,,35'], {
      columns: {
        [URBAN_EST]: {
          titleShort: 'Share of population living in urban areas',
          unit: '%',
        },
        [URBAN_PROJ]: {
          titleShort: 'Projected share of population living in urban areas',
          unit: '%',
        },
      },
    });
    const out = await answer<RankingResult>(rankEntitiesTool, {
      change_from: '1990',
      column: URBAN_PROJ,
      dataset: COWS,
      rank_by: 'change',
      time: '2030',
    });
    // #8 equal-title pairing stays unchanged: nobody is ranked.
    expect(out.result).toMatchObject({ eligibleCount: 1, rankedCount: 0, rows: [] });
    const notice = noticeOf(out);
    expect(notice).toContain(
      `No country has a value at 1990 to measure change from. The nearest time with values is 2020. Other columns have values at 1990 but can't start this change: ${URBAN_EST}. To compare, read both columns with globalstats_get_data.`,
    );
    const [, trailer = ''] = out.text.split('\n\n\n');
    expect(trailer).toContain(
      `Other columns have values at 1990 but can't start this change: \`${URBAN_EST}\`. To compare, read both columns with globalstats_get_data.`,
    );
    expect(trailer).not.toContain('\\_\\_');
  });

  it('excludes non-numeric, mismatched-unit, pinned, and startColumns columns, and lists multiple qualifiers', async () => {
    serveCows(upstream(), ['Chad,TCD,1990,10,12,99,cat,5,2020,', 'Chad,TCD,2030,,,,,,2020,25'], {
      columns: {
        pop_alt__estimates: { titleShort: 'Population alt', unit: 'people' },
        pop_hist: { titleShort: 'Population', unit: 'people' },
        gdp: { titleShort: 'GDP', unit: 'international-$' },
        note_text: { titleShort: 'Category', type: 'String', unit: '' },
        pinned__in_2020: { titleShort: 'Pinned pop', unit: 'people' },
        pinned__in_2020__original_year: { titleShort: 'Year', type: 'String', unit: '' },
        pop_proj__projected: { titleShort: 'Population (projections)', unit: 'people' },
      },
    });
    const out = await answer<RankingResult>(rankEntitiesTool, {
      change_from: '1990',
      column: 'pop_proj__projected',
      dataset: COWS,
      rank_by: 'change',
      time: '2030',
    });
    const notice = noticeOf(out);
    expect(notice).toContain(
      "Other columns have values at 1990 but can't start this change: pop_alt__estimates, pop_hist. To compare, read both columns with globalstats_get_data.",
    );
    expect(notice).not.toContain('gdp');
    expect(notice).not.toContain('note_text');
    expect(notice).not.toContain('pinned__in_2020');
    const [, trailer = ''] = out.text.split('\n\n\n');
    expect(trailer).toContain('`pop_alt__estimates`, `pop_hist`.');
    expect(trailer).not.toContain('\\_\\_');
  });

  it('matches two unitless columns and excludes shortUnit mismatch when unit is absent', async () => {
    serveCows(upstream(), ['Chad,TCD,1990,1,2,3,', 'Chad,TCD,2030,,,,4'], {
      columns: {
        unitless_a: { shortUnit: '', titleShort: 'Index A', unit: '' },
        short_pct: { shortUnit: '%', titleShort: 'Share A', unit: '' },
        short_usd: { shortUnit: '$', titleShort: 'Dollar A', unit: '' },
        target__projected: { shortUnit: '', titleShort: 'Target Index', unit: '' },
      },
    });
    const unitless = await rankCows({
      change_from: '1990',
      column: 'target__projected',
      rank_by: 'change',
      time: '2030',
    });
    expect(unitless.notice).toContain("can't start this change: unitless_a.");
    expect(unitless.notice).not.toContain('short_pct');
    expect(unitless.notice).not.toContain('short_usd');
  });

  it('matches equal shortUnit when unit is absent and excludes unitless or differing shortUnit', async () => {
    serveCows(upstream(), ['Chad,TCD,1990,1,2,3,', 'Chad,TCD,2030,,,,4'], {
      columns: {
        unitless_a: { shortUnit: '', titleShort: 'Index A', unit: '' },
        short_pct: { shortUnit: '%', titleShort: 'Share A', unit: '' },
        short_usd: { shortUnit: '$', titleShort: 'Dollar A', unit: '' },
        target__projected: { shortUnit: '%', titleShort: 'Target Share', unit: '' },
      },
    });
    const shortMatch = await rankCows({
      change_from: '1990',
      column: 'target__projected',
      rank_by: 'change',
      time: '2030',
    });
    expect(shortMatch.notice).toContain("can't start this change: short_pct.");
    expect(shortMatch.notice).not.toContain('unitless_a');
    expect(shortMatch.notice).not.toContain('short_usd');
  });

  it('omits the sentence when no other column qualifies, including when values exist only outside group/within', async () => {
    serveCows(
      upstream(),
      ['World,OWID_WRL,1990,100,', 'Chad,TCD,2020,20,', 'Chad,TCD,2030,,30', 'Peru,PER,1990,50,'],
      {
        columns: {
          est: { titleShort: 'Estimates', unit: '%' },
          proj__projected: { titleShort: 'Projections', unit: '%' },
        },
      },
    );
    // In Africa, neither Chad nor any African country has a value in 1990 (only World and Peru do).
    const africa = await rankCows({
      change_from: '1990',
      column: 'proj__projected',
      rank_by: 'change',
      time: '2030',
      within: 'Africa',
    });
    expect(africa.notice).toContain(
      'No country in Africa has a value at 1990 to measure change from.',
    );
    expect(africa.notice).not.toContain('Other columns');

    // For countries globally, Peru (country) has a value in 1990, so est qualifies.
    const countries = await rankCows({
      change_from: '1990',
      column: 'proj__projected',
      rank_by: 'change',
      time: '2030',
    });
    expect(countries.notice).toContain("can't start this change: est.");
  });

  it('excludes paired startColumns(ranked) and respects max_age_years span and phrasing', async () => {
    serveCows(upstream(), ['Chad,TCD,1988,,15,', 'Chad,TCD,2000,20,,', 'Chad,TCD,2030,,,30'], {
      columns: {
        paired_obs: { titleShort: 'Herd', unit: 'cows' },
        other_obs: { titleShort: 'Other Herd', unit: 'cows' },
        herd__projected: { titleShort: 'Herd', unit: 'cows' },
      },
    });
    // At 1990 with max_age_years=0, no column has a value -> sentence omitted.
    const exact = await rankCows({
      change_from: '1990',
      column: 'herd__projected',
      rank_by: 'change',
      time: '2030',
    });
    expect(exact.notice).not.toContain('Other columns');

    // max_age_years=3 reaches 1988 in other_obs, while paired_obs (in startColumns) is excluded.
    const withAge = await rankCows({
      change_from: '1990',
      column: 'herd__projected',
      max_age_years: 3,
      rank_by: 'change',
      time: '2030',
    });
    expect(withAge.notice).toContain(
      "Other columns have values at 1990 or in the 3 years before it but can't start this change: other_obs. To compare, read both columns with globalstats_get_data.",
    );
    expect(withAge.notice).not.toContain('paired_obs');

    // max_age_years=1 does not reach 1988 -> omitted.
    const tooNarrow = await rankCows({
      change_from: '1990',
      column: 'herd__projected',
      max_age_years: 1,
      rank_by: 'change',
      time: '2030',
    });
    expect(tooNarrow.notice).not.toContain('Other columns');
  });

  it('omits qualifying columns for a pinned ranked column with its own time axis', async () => {
    serveChart(upstream(), Q2);
    const pin = 'gdp_growth_from_previous_year__2020_q2__in_2020';
    const ranking = await readRanking({
      change_from: '2019',
      column: pin,
      dataset: Q2,
      rank_by: 'change',
      time: '2020',
    });
    expect(ranking.notice).toContain('No country has a value at 2019 to measure change from.');
    expect(ranking.notice).not.toContain('Other columns');
  });

  it('keeps empty-time notice wording unchanged and renders code spans in content[] for empty time and own-times notices', async () => {
    serveChart(upstream(), POPULATION);
    const emptyTime = await answer<RankingResult>(rankEntitiesTool, {
      dataset: POPULATION,
      time: '2024',
    });
    const proj = 'population__sex_all__age_all__variant_medium__projected';
    expect(noticeOf(emptyTime)).toContain(`Other columns do have values then: ${proj}.`);
    const [, emptyTrailer = ''] = emptyTime.text.split('\n\n\n');
    expect(emptyTrailer).toContain(`Other columns do have values then: \`${proj}\`.`);
    expect(emptyTrailer).not.toContain('\\_\\_');

    serveChart(upstream(), Q2);
    const pin = 'gdp_growth_from_previous_year__2020_q2__in_2020';
    const ownTimes = await answer<RankingResult>(rankEntitiesTool, {
      column: pin,
      dataset: Q2,
    });
    const [, ownTrailer = ''] = ownTimes.text.split('\n\n\n');
    expect(ownTrailer).toContain(`The chart repeats each value of \`${pin}\` at times`);
    expect(ownTrailer).not.toContain('\\_\\_');
  });
});

describe('blank list items (#19) and over-cap place clamping (#15)', () => {
  const PLACES = currentCountries.slice(0, 105).map(({ name }) => name);

  it('drops blank and invisible items in entities without emitting blank unmatched entries', async () => {
    serveCows(upstream(), HERDS);
    const omitted = await rankCows();
    for (const entities of [[''], ['  '], ['\u200b', ' \u00ad ']]) {
      const ranked = await rankCows({ entities });
      expect(ranked).toEqual(omitted);
      expect(ranked.unmatched).toEqual([]);
    }

    const mixed = await rankCows({ entities: ['', '\u200b', 'Chad', '  '] });
    expect(mixed.positions.map(({ entity }) => entity)).toEqual(['Chad']);
    expect(mixed.unmatched).toEqual([]);
  });

  it('accepts 56 places without clamping and clamps >100 up to 500 with a code-spanned notice', async () => {
    const rows = PLACES.map((name, index) => `${name},,2020,${index + 1}`);
    serveCows(upstream(), rows);

    const commonwealthSized = await answer<RankingResult>(rankEntitiesTool, {
      dataset: COWS,
      entities: PLACES.slice(0, 56),
    });
    expect(commonwealthSized.result.positions).toHaveLength(56);
    expect(noticeOf(commonwealthSized) ?? '').not.toContain('above the maximum');

    const exact = await answer<RankingResult>(rankEntitiesTool, {
      dataset: COWS,
      entities: ['', '\u200b', ...PLACES.slice(0, 100), '  ', ' \u00ad ', ''],
    });
    expect(exact.result.positions).toHaveLength(100);
    expect(noticeOf(exact) ?? '').not.toContain('above the maximum');

    const droppedName = PLACES[100] as string;
    const clamped = await answer<RankingResult>(rankEntitiesTool, {
      dataset: COWS,
      entities: ['', ...PLACES.slice(0, 101), '  ', '\u200b', '\t', ' \u00ad '],
    });
    expect(clamped.result.positions).toHaveLength(100);
    expect(clamped.result.positions.map(({ entity }) => entity)).not.toContain(droppedName);
    const notice = noticeOf(clamped);
    expect(notice).toContain('101');
    expect(notice).toContain('100');
    expect(notice).toContain(droppedName);
    const [, trailer = ''] = clamped.text.split('\n\n\n');
    expect(trailer).toContain(`\`${droppedName}\``);
    expect(trailer).not.toContain('&#32;');
  });

  it('enforces the 100-place cap at schema level when GLOBALSTATS_CLAMP_LIMITS=false', async () => {
    vi.resetModules();
    vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', 'false');
    try {
      const strict = await import('@/mcp-server/tools/definitions/rank-entities.tool.js');
      const refused = await runToolContract(strict.rankEntitiesTool, {
        dataset: COWS,
        entities: PLACES.slice(0, 101),
      });
      expect(refused.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
      expect(upstream().requests).toHaveLength(0);
      expect(
        strict.rankEntitiesTool.input.safeParse({
          dataset: COWS,
          entities: ['', '\u200b', ...PLACES.slice(0, 100)],
        }).success,
      ).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
