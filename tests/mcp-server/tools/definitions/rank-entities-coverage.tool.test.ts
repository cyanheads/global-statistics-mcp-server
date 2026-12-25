/**
 * @fileoverview Tests for whom a globalstats_rank_entities ranking covers: the group and the region
 * ranked, where named entities stand, and who is left out and why.
 * @module tests/mcp-server/tools/definitions/rank-entities-coverage.tool.test
 */

import { describe, expect, it } from 'vitest';
import { rankEntitiesTool } from '@/mcp-server/tools/definitions/rank-entities.tool.js';
import {
  answer,
  noticeOf,
  serveChart,
  type ToolInput,
  withOwid,
} from '../../../helpers/dataset-tool.js';
import {
  missingOf,
  type RankingResult,
  ranksOf,
  readRanking,
} from '../../../helpers/expected-ranking.js';
import { COWS, serveCows } from '../../../helpers/small-chart.js';
import { failOnUnhandledRejections } from '../../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

const VS_GDP = 'life-expectancy-vs-gdp-per-capita';
const LIFE = 'life-expectancy';

/** Ranks the chart of cows. */
const rankCows = (input: ToolInput = {}) => readRanking({ dataset: COWS, ...input });

/** Its members are Algeria, Egypt, Libya, Morocco, Sudan, Tunisia, Western Sahara and a former Sudan. */
const NORTH = 'Northern Africa (FAO)';

/** Tunisia and Western Sahara are never mentioned. */
const HERDS = [
  ...['Algeria,DZA,2000,10', 'Algeria,DZA,2020,30'],
  'Egypt,EGY,2020,50',
  ...['Libya,LBY,1990,6', 'Libya,LBY,2000,7'],
  ...['Morocco,MAR,2000,0', 'Morocco,MAR,2020,5'],
  ...['Sudan,SDN,2015,8', 'Sudan,SDN,2020,9'],
  'Sudan (former),OWID_SDN,2000,20',
  ...['Peru,PER,2000,60', 'Peru,PER,2020,70'],
  ...['Africa,OWID_AFR,2000,100', 'Africa,OWID_AFR,2020,200'],
  'Africa (EI),,2000,90',
  ...['World,OWID_WRL,2020,900', 'Scotland,,2010,3'],
];

describe('the group', () => {
  it('is countries, with World, continents and other places set aside', async () => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows();
    expect(ranking).toMatchObject({ group: 'countries', rankedCount: 5, time: '2020' });
    expect(ranksOf(ranking)).toEqual([
      ...['1 Peru', '2 Egypt', '3 Algeria', '4 Sudan', '5 Morocco'],
    ]);
    expect(ranking.rows.every(({ kind }) => kind === 'country')).toBe(true);
    // Africa (EI) has no code in the file, and its last value is from 2000.
    expect(ranking.leftOut).toEqual({
      aggregatesCount: 3,
      notInDatasetCount: 242,
      other: ['Scotland'],
      withoutValueCount: 1,
    });
  });

  it('can be aggregates, of which none can be absent from the dataset', async () => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows({ group: 'aggregates', include_missing: true });
    expect(ranking).toMatchObject({ eligibleCount: 3, group: 'aggregates', time: '2020' });
    expect(ranksOf(ranking)).toEqual(['1 World', '2 Africa']);
    expect(ranking.leftOut).toEqual({
      aggregatesCount: 0,
      missing: [
        {
          code: 'EI_AFR',
          entity: 'Africa (EI)',
          nearestBefore: '2000',
          reason: 'no_value',
        },
      ],
      other: ['Scotland'],
      withoutValueCount: 1,
    });
    expect((await rankCows({ group: 'aggregates' })).notice).toBe(
      '1 aggregate has no value at 2020. Set include_missing to name them.',
    );
  });

  it('can be everything, and still tells which countries are absent', async () => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows({ group: 'all' });
    expect(ranking.group).toBe('all');
    expect(ranksOf(ranking).slice(0, 3)).toEqual(['1 World', '2 Africa', '3 Peru']);
    expect(ranking.leftOut).toEqual({
      aggregatesCount: 0,
      notInDatasetCount: 242,
      other: [],
      // Libya, Scotland and Africa (EI). The former Sudan is not missed.
      withoutValueCount: 3,
    });
    expect(ranking.eligibleCount).toBe(10);
    expect(ranking.notice).toContain('3 entities have no value at 2020');
    expect(ranking.notice).not.toContain('everything in it is ranked');
  });

  it('is the same on the real chart, whose places without a code are known or not', async () => {
    serveChart(upstream(), VS_GDP);
    const ranking = await readRanking({ column: 'life_expectancy_0', dataset: VS_GDP });
    expect(ranksOf(ranking)).toEqual(['1 France', '2 Georgia', "3 Cote d'Ivoire"]);
    expect(ranking.leftOut).toEqual({
      // World and the less developed regions. The Maddison region has no life expectancy.
      aggregatesCount: 2,
      notInDatasetCount: 245,
      other: [],
      withoutValueCount: 0,
    });
  });

  it('takes every group of countries for an aggregate, also one the regions table lacks', async () => {
    serveCows(upstream(), [
      ...['Peru,PER,2020,70', 'Chad,TCD,2020,40', 'Mali,MLI,2020,30', 'World,OWID_WRL,2020,900'],
      ...['Sub-Saharan Africa (SDG),,2020,80', 'Least developed countries,,2020,60'],
      ...['Scotland,,2020,3', 'Rest of World,,2020,500', 'Togo,TGO,2020,20'],
    ]);
    const ranking = await rankCows({
      entities: ['least developed countries'],
      group: 'aggregates',
    });
    expect(ranksOf(ranking)).toEqual([
      ...['1 World', '2 Sub-Saharan Africa (SDG)', '3 Least developed countries'],
    ]);
    expect(ranking.rows.every(({ kind }) => kind === 'aggregate')).toBe(true);
    expect(ranking.positions).toMatchObject([{ kind: 'aggregate', rank: 3 }]);
    expect(ranking.leftOut.other).toEqual(['Rest of World', 'Scotland']);

    const countries = await rankCows();
    expect(ranksOf(countries)).toEqual(['1 Peru', '2 Chad', '3 Mali', '4 Togo']);
    expect(countries.leftOut).toMatchObject({
      aggregatesCount: 3,
      other: ['Rest of World', 'Scotland'],
    });
  });

  describe('of a dataset that is not about countries', () => {
    const STATES = [
      ...['Georgia,GEO,2020,5', 'Texas,,2020,9', 'Ohio,,2020,7', 'Utah,,2020,5'],
      ...['Puerto Rico,PRI,2020,2', 'United States,USA,2020,50', 'Iowa,,2019,1'],
    ];

    it('is everything when most places are something else, as in a chart of US states', async () => {
      serveCows(upstream(), STATES);
      const ranking = await rankCows();
      expect(ranking.group).toBe('all');
      expect(ranksOf(ranking)).toEqual([
        ...['1 United States', '2 Texas', '3 Ohio', '4 Georgia', '4 Utah', '6 Puerto Rico'],
      ]);
      expect(ranking.notice).toMatch(
        /^Most entities in this dataset are not countries, so everything in it is ranked\. Set within to World to rank only the countries\./,
      );
      expect(ranking.leftOut).toEqual({ aggregatesCount: 0, other: [], withoutValueCount: 1 });
      expect(ranking.notice).toContain('1 entity has no value at 2020.');
    });

    it('gives no way to rank only the countries when none has a value then', async () => {
      serveCows(upstream(), [...STATES, 'Texas,,2021,9', 'Ohio,,2021,7', 'Utah,,2021,5']);
      const { notice } = await rankCows({ time: '2021' });
      expect(notice).toContain('so everything in it is ranked.');
      expect(notice).not.toContain('Set within to World');
    });

    it('is everything when three countries stand beside the regions that leave them out', async () => {
      serveCows(upstream(), [
        ...['Americas (excl. USA),,2020,14', 'Asia (excl. China and India),,2020,8'],
        ...['China,CHN,2020,13', 'Europe,OWID_EUR,2020,15', 'India,IND,2020,12'],
        ...['Middle East & North Africa,,2020,5', 'Oceania,OWID_OCE,2020,6'],
        ...['Sub-Saharan Africa,,2020,4', 'United States,USA,2020,3', 'World,OWID_WRL,2020,9'],
      ]);
      const ranking = await rankCows();
      expect(ranking).toMatchObject({ group: 'all', rankedCount: 10 });
      expect(ranking.rows.filter(({ kind }) => kind === 'aggregate')).toHaveLength(7);
      expect(ranking.notice).toMatch(/^Most entities in this dataset are not countries, so/);
    });

    it('is the countries of a region when one is given all the same', async () => {
      serveCows(upstream(), STATES);
      const ranking = await rankCows({ within: 'North America' });
      expect(ranking.group).toBe('countries');
      expect(ranksOf(ranking)).toEqual(['1 United States', '2 Puerto Rico']);
      // They are in no region of the table, so the ranking doesn't miss them.
      expect(ranking.leftOut.other).toEqual([]);
      expect(ranking.notice).not.toContain('everything in it is ranked');
    });

    it('is the countries of World when that is given, with every other place set aside', async () => {
      serveCows(upstream(), [...STATES, 'Antarctica,ATA,2020,1']);
      const ranking = await rankCows({ within: 'World' });
      expect(ranksOf(ranking)).toEqual(['1 United States', '2 Georgia', '3 Puerto Rico']);
      // World holds them all, though the table lists none of them under it.
      expect(ranking.leftOut.other).toEqual(['Antarctica', 'Iowa', 'Ohio', 'Texas', 'Utah']);
    });

    it('is everything when it has no countries, as in a chart of AI models', async () => {
      const models = ['Model A,,2023-03-14,3', 'Model B,,2024-06-20,8', 'Model C,,2025-02-24,9'];
      serveCows(upstream(), [...models, 'Model D,,2025-08-05,7'], { kind: 'day' });
      const ranking = await rankCows();
      expect(ranking).toMatchObject({ group: 'all', time: '2025-08-05' });
      expect(ranksOf(ranking)).toEqual(['1 Model D']);
      expect(ranking.leftOut).toEqual({ aggregatesCount: 0, other: [], withoutValueCount: 3 });
      expect(ranking.notice).toMatch(
        /^This dataset has no countries, so everything in it is ranked\. No time has values for half of the 4 entities that ever have one\./,
      );
      expect(ranking.notice).toContain('A higher max_age_years also ranks');

      // Following the notice ranks all of them.
      const lenient = await rankCows({ max_age_years: 3 });
      expect(ranksOf(lenient)).toEqual(['1 Model C', '2 Model B', '3 Model D', '4 Model A']);
    });
  });
});

describe('within', () => {
  it('ranks the countries of a continent', async () => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows({ within: 'Africa' });
    // The table lists 63 members, of which 58 are countries of today.
    expect(ranking.within).toEqual({
      ...{ code: 'OWID_AFR', definedBy: 'owid', memberCount: 58, name: 'Africa' },
    });
    expect(ranksOf(ranking)).toEqual(['1 Egypt', '2 Algeria', '3 Sudan', '4 Morocco']);
    expect(ranking).toMatchObject({ eligibleCount: 5, group: 'countries' });
    expect(ranking.leftOut).toMatchObject({ aggregatesCount: 3, notInDatasetCount: 53 });
    expect(ranking.notice).toBe(
      '1 country has no value at 2020 and the dataset does not cover 53 of the countries in Africa. Set include_missing to name them.',
    );
  });

  it.each(['EU', 'European Union (27)', 'owid_eu27', ' european  union (27) '])(
    'takes a region by name, code or alias: %j',
    async (within) => {
      serveCows(upstream(), [
        ...['France,FRA,2020,1', 'Spain,ESP,2020,2', 'United Kingdom,GBR,2020,3'],
        ...['Norway,NOR,2020,4', 'European Union (27),OWID_EU27,2020,5'],
      ]);
      const ranking = await rankCows({ within });
      expect(ranking.within).toEqual({
        code: 'OWID_EU27',
        definedBy: 'eu_members',
        memberCount: 27,
        name: 'European Union (27)',
      });
      expect(ranksOf(ranking)).toEqual(['1 Spain', '2 France']);
      expect(ranking.leftOut).toMatchObject({ aggregatesCount: 1, notInDatasetCount: 25 });
    },
  );

  it('opens the regions inside a region, and an income group’s too', async () => {
    const rows = ['Jersey,JEY,2020,1', 'France,FRA,2020,2', 'Chad,TCD,2020,3', 'Texas,,2020,4'];
    serveCows(upstream(), rows);
    // High-income countries lists the Channel Islands and not Jersey.
    expect(ranksOf(await rankCows({ within: 'High-income countries' }))).toEqual([
      ...['1 France', '2 Jersey'],
    ]);
    expect(ranksOf(await rankCows({ within: 'Low-income countries' }))).toEqual(['1 Chad']);
    // World lists only continents.
    expect(ranksOf(await rankCows({ within: 'World' }))).toEqual([
      ...['1 Chad', '2 France', '3 Jersey'],
    ]);
  });

  it('picks the time by the coverage of the region', async () => {
    const rows = ['Peru,PER,2018,1', 'Bolivia,BOL,2018,2', 'Ecuador,ECU,2019,3'];
    const rest = ['Chad,TCD,2021,4', 'Mali,MLI,2021,5', 'Fiji,FJI,2021,6', 'Cuba,CUB,2021,7'];
    serveCows(upstream(), [...rows, ...rest]);
    expect((await rankCows()).time).toBe('2021');
    const andes = await rankCows({ within: 'Andean Latin America (IHME GBD)' });
    expect(andes.time).toBe('2018');
    expect(andes.notice).toContain(
      '2019 has values for 1 of the 3 countries that ever have one, so 2018 was used',
    );
  });

  it.each(['aggregates', 'all'])(
    'takes the place of the group %s, which a notice says',
    async (group) => {
      serveCows(upstream(), HERDS);
      const ranking = await rankCows({ group, within: NORTH });
      expect(ranking.group).toBe('countries');
      expect(ranksOf(ranking)).toEqual(['1 Egypt', '2 Algeria', '3 Sudan', '4 Morocco']);
      expect(ranking.notice).toMatch(
        /^within ranks the countries of a region, so group was not used\./,
      );
    },
  );

  it('goes without that notice when no group was given', async () => {
    serveCows(upstream(), HERDS);
    expect((await rankCows({ within: NORTH })).notice).not.toContain('group was not used');
  });

  it('says so when no country of the region is there', async () => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows({ include_missing: true, within: 'Central Asia (FAO)' });
    expect(ranking).toMatchObject({ eligibleCount: 0, rankedCount: 0, rows: [] });
    expect(ranking).not.toHaveProperty('time');
    expect(ranking.notice).toBe(
      'No country in Central Asia (FAO) has a value in this column at any time.',
    );
    expect(missingOf(ranking)).toEqual(
      ['Kazakhstan', 'Kyrgyzstan', 'Tajikistan', 'Turkmenistan', 'Uzbekistan'].map(
        (name) => `${name}: not_in_dataset`,
      ),
    );
  });
});

describe('positions', () => {
  it('are given in the order the entities were named, on the page or not', async () => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows({ entities: ['Morocco', 'peru', 'EGY'], limit: 1 });
    expect(ranksOf(ranking)).toEqual(['1 Peru']);
    expect(ranking.positions).toEqual([
      { code: 'MAR', entity: 'Morocco', kind: 'country', rank: 5, time: '2020', value: 5 },
      { code: 'PER', entity: 'Peru', kind: 'country', rank: 1, time: '2020', value: 70 },
      { code: 'EGY', entity: 'Egypt', kind: 'country', rank: 2, time: '2020', value: 50 },
    ]);
    expect(ranking.unmatched).toEqual([]);
  });

  it('share the rank of a tie', async () => {
    serveCows(upstream(), ['Chad,TCD,2020,5', 'Fiji,FJI,2020,5', 'Mali,MLI,2020,1']);
    const { positions } = await rankCows({ entities: ['Fiji', 'Mali'] });
    expect(positions.map(({ rank }) => rank)).toEqual([1, 3]);
  });

  it('show the value of an entity outside the group, and its change', async () => {
    serveCows(upstream(), HERDS);
    const input = { change_from: '2000', entities: ['Africa', 'Peru', 'Scotland'], within: NORTH };
    expect((await rankCows(input)).positions).toEqual([
      {
        change: 100,
        code: 'OWID_AFR',
        entity: 'Africa',
        kind: 'aggregate',
        percentChange: 100,
        reason: 'not_in_group',
        start: { time: '2000', value: 100 },
        time: '2020',
        value: 200,
      },
      {
        change: 10,
        code: 'PER',
        entity: 'Peru',
        kind: 'country',
        percentChange: 16.6666666667,
        reason: 'not_in_group',
        start: { time: '2000', value: 60 },
        time: '2020',
        value: 70,
      },
      { entity: 'Scotland', kind: 'other', nearestBefore: '2010', reason: 'not_in_group' },
    ]);
  });

  it('say when an entity has no value, with the times around it that have one', async () => {
    serveCows(upstream(), [...HERDS, 'Chad,TCD,2020,']);
    const entities = ['Libya', 'Sudan', 'Chad'];
    const { positions } = await rankCows({ change_from: '2000', entities, time: '2010' });
    expect(positions).toEqual([
      {
        code: 'LBY',
        entity: 'Libya',
        kind: 'country',
        nearestBefore: '2000',
        reason: 'no_value',
        start: { time: '2000', value: 7 },
      },
      { code: 'SDN', entity: 'Sudan', kind: 'country', nearestAfter: '2015', reason: 'no_value' },
      { code: 'TCD', entity: 'Chad', kind: 'country', reason: 'no_value' },
    ]);
  });

  it('say when it has a value and no change, with the times around the start', async () => {
    serveCows(upstream(), HERDS);
    const input = { change_from: '2016', entities: ['Sudan', 'Egypt', 'Morocco'] };
    const byChange = await rankCows({ ...input, rank_by: 'change' });
    expect(byChange.positions).toEqual([
      {
        code: 'SDN',
        entity: 'Sudan',
        kind: 'country',
        nearestAfter: '2020',
        nearestBefore: '2015',
        reason: 'no_change',
        time: '2020',
        value: 9,
      },
      {
        code: 'EGY',
        entity: 'Egypt',
        kind: 'country',
        nearestAfter: '2020',
        reason: 'no_change',
        time: '2020',
        value: 50,
      },
      {
        code: 'MAR',
        entity: 'Morocco',
        kind: 'country',
        nearestAfter: '2020',
        nearestBefore: '2000',
        reason: 'no_change',
        time: '2020',
        value: 5,
      },
    ]);
    // By value each of them has a rank.
    const byValue = await rankCows(input);
    expect(byValue.positions.map(({ rank }) => rank)).toEqual([4, 2, 5]);
    expect(byValue.positions[0]).toEqual({
      ...{ code: 'SDN', entity: 'Sudan', kind: 'country', rank: 4, time: '2020', value: 9 },
    });
  });

  it('say why a change has no percentage to rank by', async () => {
    serveCows(upstream(), HERDS);
    const input = { change_from: '2000', entities: ['Morocco'], rank_by: 'percent_change' };
    expect((await rankCows(input)).positions).toEqual([
      {
        change: 5,
        code: 'MAR',
        entity: 'Morocco',
        kind: 'country',
        percentChangeOmitted: 'zero_base',
        reason: 'no_change',
        start: { time: '2000', value: 0 },
        time: '2020',
        value: 5,
      },
    ]);
  });

  it('leave out a name that matches nothing, which does not fail the ranking', async () => {
    serveCows(upstream(), HERDS);
    const entities = ['Atlantis', 'Tunisia', 'Algerie', 'DZA', 'Algeria'];
    const ranking = await rankCows({ entities });
    expect(ranking.positions).toMatchObject([{ entity: 'Algeria', rank: 3 }]);
    expect(ranking.positions).toHaveLength(1);
    expect(ranking.unmatched).toEqual([
      { input: 'Atlantis', reason: 'unknown', suggestions: [] },
      { input: 'Tunisia', reason: 'not_in_dataset', suggestions: [] },
      { input: 'Algerie', reason: 'unknown', suggestions: ['Algeria'] },
    ]);
    const none = await rankCows({ entities: ['Atlantis'] });
    expect(none).toMatchObject({ positions: [], rankedCount: 5 });
  });
});

describe('who is missing', () => {
  /** `missing[]` for the region at 2020, by reason and then name. */
  const NO_VALUE = 'Libya: no_value';
  const ABSENT = ['Tunisia: not_in_dataset', 'Western Sahara: not_in_dataset'];

  it.each([
    {
      eligibleCount: 5,
      input: {},
      missing: [NO_VALUE, ...ABSENT],
      ranked: ['1 Egypt', '2 Algeria', '3 Sudan', '4 Morocco'],
      sentence:
        '1 country has no value at 2020 and the dataset does not cover 2 of the countries in',
    },
    {
      // Each has a rank by value, and two of them have no change to show beside it.
      eligibleCount: 5,
      input: { change_from: '2000' },
      missing: [NO_VALUE, 'Egypt: no_change', 'Sudan: no_change', ...ABSENT],
      ranked: ['1 Egypt', '2 Algeria', '3 Sudan', '4 Morocco'],
      sentence:
        '1 country has no value at 2020, no change since 2000 can be given for 2 countries, and the dataset does not cover 2 of the countries in',
    },
    {
      eligibleCount: 5,
      input: { change_from: '2000', rank_by: 'change' },
      missing: [NO_VALUE, 'Egypt: no_change', 'Sudan: no_change', ...ABSENT],
      ranked: ['1 Algeria', '2 Morocco'],
      sentence: 'no change since 2000 can be given for 2 countries',
    },
    {
      // Morocco starts at 0.
      eligibleCount: 5,
      input: { change_from: '2000', rank_by: 'percent_change' },
      missing: [NO_VALUE, 'Egypt: no_change', 'Morocco: no_change', 'Sudan: no_change', ...ABSENT],
      ranked: ['1 Algeria'],
      sentence: 'no percent change since 2000 can be given for 3 countries',
    },
    {
      eligibleCount: 5,
      input: { max_age_years: 20 },
      missing: ABSENT,
      // The former Sudan’s 20 of the year 2000 is as old as may be.
      ranked: ['1 Egypt', '2 Algeria', '3 Sudan (former)', '4 Sudan', '5 Libya', '6 Morocco'],
      sentence: 'The dataset does not cover 2 of the countries in',
    },
  ])('in a region is named on request, and counted either way: $input', async (expected) => {
    const { eligibleCount, input, missing, ranked, sentence } = expected;
    const isFormerRanked = ranked.some((name) => name.includes('former'));
    serveCows(upstream(), HERDS);
    const named = await rankCows({ ...input, include_missing: true, within: NORTH });
    expect(ranksOf(named)).toEqual(ranked);
    expect(missingOf(named)).toEqual(missing);
    expect(named.eligibleCount).toBe(eligibleCount + (isFormerRanked ? 1 : 0));
    expect(named.within?.memberCount).toBe(7);
    // With everyone named, only a former state among them is left to tell of.
    if (isFormerRanked) {
      expect(named.notice).toMatch(/^This ranked country no longer exists: Sudan \(former\)\./);
      expect(named.notice).toMatch(/ Its row has isFormer\.$/);
    } else expect(named.notice).toBeUndefined();

    const counted = await rankCows({ ...input, within: NORTH });
    const { missing: names, ...counts } = named.leftOut;
    expect(names).toBeDefined();
    expect(counted.leftOut).toEqual(counts);
    expect(counted.rows).toEqual(named.rows);
    expect(counted.notice).toContain(`${sentence}`);
    expect(counted.notice).toMatch(/ Set include_missing to name them\.$/);
  });

  it.each([
    [{}, 1, undefined],
    [{ change_from: '2000' }, 1, 2],
    [{ change_from: '2000', rank_by: 'change' }, 1, 2],
    [{ change_from: '2000', rank_by: 'percent_change' }, 1, 3],
  ])('among all countries, too: %j', async (input, withoutValueCount, withoutChangeCount) => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows({ ...input, include_missing: true });
    const { leftOut } = ranking;
    expect(leftOut).toMatchObject({ notInDatasetCount: 242, withoutValueCount });
    expect(leftOut.withoutChangeCount).toBe(withoutChangeCount);
    const missing = missingOf(ranking) ?? [];
    expect(missing).toHaveLength(242 + withoutValueCount + (withoutChangeCount ?? 0));
    expect(missing).toContain('Gabon: not_in_dataset');
    expect(missing).toContain('Kosovo: not_in_dataset');
    // Nobody expects a figure for a state that no longer exists.
    expect(missing.join()).not.toMatch(/USSR|Yugoslavia|former/);
  });

  it('comes with a code, the times nearest to the gap, and why there is no percentage', async () => {
    serveCows(upstream(), HERDS);
    const input = { change_from: '2000', include_missing: true, within: NORTH };
    const { leftOut } = await rankCows({ ...input, rank_by: 'percent_change' });
    expect(leftOut.missing).toEqual([
      { code: 'LBY', entity: 'Libya', nearestBefore: '2000', reason: 'no_value' },
      { code: 'EGY', entity: 'Egypt', nearestAfter: '2020', reason: 'no_change' },
      {
        code: 'MAR',
        entity: 'Morocco',
        percentChangeOmitted: 'zero_base',
        reason: 'no_change',
      },
      { code: 'SDN', entity: 'Sudan', nearestAfter: '2015', reason: 'no_change' },
      { code: 'TUN', entity: 'Tunisia', reason: 'not_in_dataset' },
      { code: 'ESH', entity: 'Western Sahara', reason: 'not_in_dataset' },
    ]);
  });

  it('is everyone when a percentage is ranked by percent change', async () => {
    const rows = ['Chad,TCD,2000,1', 'Chad,TCD,2020,2', 'Mali,MLI,2020,3'];
    serveCows(upstream(), rows, { columns: { share: { unit: '%' } } });
    const input = { change_from: '2000', include_missing: true, rank_by: 'percent_change' };
    const ranking = await rankCows({ ...input, within: 'Low-income countries' });
    expect(ranking).toMatchObject({ eligibleCount: 2, rankedCount: 0 });
    expect(ranking.leftOut.missing?.slice(0, 2)).toEqual([
      {
        code: 'TCD',
        entity: 'Chad',
        percentChangeOmitted: 'percentage_unit',
        reason: 'no_change',
      },
      { code: 'MLI', entity: 'Mali', nearestAfter: '2020', reason: 'no_change' },
    ]);
    // Low-income countries has 25 members.
    expect(ranking.leftOut.notInDatasetCount).toBe(23);
  });

  it('is everyone in the group at a time without values', async () => {
    serveCows(upstream(), HERDS);
    const ranking = await rankCows({ include_missing: true, time: '2012', within: NORTH });
    expect(ranking).toMatchObject({ eligibleCount: 5, rankedCount: 0 });
    expect(missingOf(ranking)).toEqual([
      ...['Algeria', 'Egypt', 'Libya', 'Morocco', 'Sudan'].map((name) => `${name}: no_value`),
      ...ABSENT,
    ]);
  });

  it('is nobody in a list that is empty', async () => {
    const rows = ['Canada,CAN,2020,1', 'Mexico,MEX,2020,2', 'United States,USA,2020,3'];
    serveCows(upstream(), rows);
    const input = { within: 'North America (EI)' };
    const ranking = await rankCows({ ...input, include_missing: true });
    expect(ranking.leftOut).toMatchObject({ missing: [], notInDatasetCount: 0 });
    expect((await rankCows(input)).notice).toBeUndefined();
  });

  it('is a former state never, though it is ranked when it has a value', async () => {
    serveCows(upstream(), HERDS);
    const entities = ['Sudan (former)'];
    const then = await rankCows({ entities, include_missing: true, time: '2000', within: NORTH });
    expect(ranksOf(then)).toEqual(['1 Sudan (former)', '2 Algeria', '3 Libya', '4 Morocco']);
    // Four are ranked, and Egypt and Sudan have no value.
    expect(then.eligibleCount).toBe(6);
    expect(missingOf(then)).toEqual(['Egypt: no_value', 'Sudan: no_value', ...ABSENT]);

    const now = await rankCows({ entities, include_missing: true, time: '2020', within: NORTH });
    expect(now.eligibleCount).toBe(5);
    expect(missingOf(now)?.join()).not.toContain('former');
    // Asked for by name, it still gets an answer.
    expect(now.positions).toEqual([
      {
        code: 'OWID_SDN',
        entity: 'Sudan (former)',
        isFormer: true,
        kind: 'country',
        nearestBefore: '2000',
        reason: 'no_value',
      },
    ]);
  });

  it('is not a former state without a change either', async () => {
    const rows = ['USSR,OWID_USS,2020,9', 'Chad,TCD,2000,1', 'Chad,TCD,2020,2'];
    serveCows(upstream(), rows);
    const ranking = await rankCows({ change_from: '2000', rank_by: 'change' });
    expect(ranking).toMatchObject({ eligibleCount: 1, rankedCount: 1 });
    expect(ranking.leftOut.withoutChangeCount).toBe(0);
    const byValue = await rankCows({ change_from: '2000' });
    expect(byValue).toMatchObject({ eligibleCount: 2, rankedCount: 2 });
    expect(byValue.leftOut.withoutChangeCount).toBe(0);
  });

  it('counts a former state neither for nor against a time, on the real chart', async () => {
    serveChart(upstream(), VS_GDP);
    const input = { column: 'gdp_per_capita', dataset: VS_GDP, time: '1950' };
    const ranking = await readRanking({ ...input, change_from: '1820', include_missing: true });
    expect(ranksOf(ranking)).toEqual(['1 France', '2 USSR', "3 Cote d'Ivoire"]);
    // Georgia first has a figure for 2022. The USSR has no change since 1820, and is not missed.
    expect(missingOf(ranking)?.slice(0, 2)).toEqual([
      ...['Georgia: no_value', "Cote d'Ivoire: no_change"],
    ]);
    expect(ranking.leftOut).toMatchObject({ withoutChangeCount: 1, withoutValueCount: 1 });
  });
});

describe('a former state', () => {
  /** Yugoslavia has no value for 1970, and none of the three has one after 1980. */
  const COLD_WAR = [
    ...['China,CHN,1970,80', 'China,CHN,1980,100', 'China,CHN,2020,140'],
    ...['USSR,OWID_USS,1970,20', 'USSR,OWID_USS,1980,27'],
    ...['Russia,RUS,1970,12', 'Russia,RUS,1980,14', 'Russia,RUS,2020,15'],
    ...['Germany,DEU,1970,7', 'Germany,DEU,1980,8', 'Germany,DEU,2020,9'],
    ...['West Germany,OWID_GFR,1970,5', 'West Germany,OWID_GFR,1980,6'],
    ...['Yugoslavia,OWID_YGS,1980,2', 'World,OWID_WRL,1980,450', 'World,OWID_WRL,2020,780'],
    ...['Scotland,,1980,4', 'South Yemen,,1980,3'],
  ];
  const noticeFor = (names: string): string =>
    `These ranked countries no longer exist: ${names}. Where the countries that replaced one are ranked too, the same place is counted twice and the ranks after it are shifted. Their rows have isFormer.`;

  it('is marked in rows and positions, and nothing else is', async () => {
    serveCows(upstream(), COLD_WAR);
    const entities = ['USSR', 'Russia', 'World', 'Scotland', 'South Yemen', 'Yugoslavia'];
    const ranking = await rankCows({ entities, time: '1980' });
    expect(ranking.rows).toEqual([
      { code: 'CHN', entity: 'China', kind: 'country', rank: 1, time: '1980', value: 100 },
      {
        ...{ code: 'OWID_USS', entity: 'USSR', isFormer: true, kind: 'country' },
        ...{ rank: 2, time: '1980', value: 27 },
      },
      { code: 'RUS', entity: 'Russia', kind: 'country', rank: 3, time: '1980', value: 14 },
      { code: 'DEU', entity: 'Germany', kind: 'country', rank: 4, time: '1980', value: 8 },
      {
        ...{ code: 'OWID_GFR', entity: 'West Germany', isFormer: true, kind: 'country' },
        ...{ rank: 5, time: '1980', value: 6 },
      },
      {
        ...{ code: 'OWID_YGS', entity: 'Yugoslavia', isFormer: true, kind: 'country' },
        ...{ rank: 6, time: '1980', value: 2 },
      },
    ]);
    const isMarked = ranking.positions.map((one) => 'isFormer' in one);
    expect(isMarked).toEqual([true, false, false, false, false, true]);
    expect(ranking).toMatchObject({ eligibleCount: 6, rankedCount: 6 });
    expect(ranking.leftOut).toEqual({
      aggregatesCount: 1,
      notInDatasetCount: 245,
      other: ['Scotland', 'South Yemen'],
      withoutValueCount: 0,
    });
  });

  it.each<[string, ToolInput, string]>([
    ['at one time', { time: '1980' }, 'USSR, West Germany, Yugoslavia'],
    ['in a region', { time: '1980', within: 'Europe' }, 'USSR, West Germany, Yugoslavia'],
    ['among everything', { group: 'all', time: '1980' }, 'USSR, West Germany, Yugoslavia'],
    ['by an older value', { max_age_years: 40, time: '2020' }, 'USSR, West Germany, Yugoslavia'],
    // From the lowest, Yugoslavia is first.
    ['from the lowest', { order: 'lowest', time: '1980' }, 'Yugoslavia, West Germany, USSR'],
    // Yugoslavia has a value and no change, so it has no rank.
    ['by change', { change_from: '1970', rank_by: 'change', time: '1980' }, 'USSR, West Germany'],
    [
      'by percent change',
      { change_from: '1970', rank_by: 'percent_change', time: '1980' },
      'USSR, West Germany',
    ],
    ['beside a change', { change_from: '1970', time: '1980' }, 'USSR, West Germany, Yugoslavia'],
  ])('that is ranked %s beside countries of today is named', async (_, input, names) => {
    serveCows(upstream(), COLD_WAR);
    const ranking = await rankCows({ ...input, include_missing: true });
    expect(ranking.notice).toBe(noticeFor(names));
    const marked = ranking.rows.filter(({ isFormer }) => isFormer).map(({ entity }) => entity);
    expect(marked.join(', ')).toBe(names);
  });

  it.each([
    [{ limit: 1 }, ['1 China']],
    [{ limit: 2, offset: 2 }, ['3 Russia', '4 Germany']],
  ])('is named on a page without one, too: %j', async (page, ranks) => {
    serveCows(upstream(), COLD_WAR);
    const ranking = await rankCows({ ...page, include_missing: true, time: '1980' });
    expect(ranksOf(ranking)).toEqual(ranks);
    expect(ranking.notice).toContain(noticeFor('USSR, West Germany, Yugoslavia'));
  });

  it('is named in the singular when it is the only one', async () => {
    serveCows(upstream(), ['USSR,OWID_USS,1980,27', 'Russia,RUS,1980,14', 'Peru,PER,1980,17']);
    const ranking = await rankCows({ include_missing: true });
    expect(ranksOf(ranking)).toEqual(['1 USSR', '2 Peru', '3 Russia']);
    expect(ranking.notice).toBe(
      'This ranked country no longer exists: USSR. Where the countries that replaced it are ranked too, the same place is counted twice and the ranks after it are shifted. Its row has isFormer.',
    );
  });

  it.each<[string, ToolInput]>([
    ['none has a value then', { time: '2020' }],
    ['none has a change to rank by', { change_from: '1980', rank_by: 'change', time: '2020' }],
    ['aggregates are ranked', { group: 'aggregates', time: '1980' }],
    ['the region has none', { time: '1980', within: 'Asia' }],
  ])('is not mentioned when %s', async (_, input) => {
    serveCows(upstream(), COLD_WAR);
    const ranking = await rankCows({ ...input, include_missing: true });
    expect(ranking.notice ?? '').not.toMatch(/no longer exist|isFormer/);
    expect(ranking.rows.filter((one) => 'isFormer' in one)).toEqual([]);
  });

  it('is only marked when no country of today is ranked with it', async () => {
    serveCows(upstream(), [
      ...['USSR,OWID_USS,1980,27', 'Yugoslavia,OWID_YGS,1980,2', 'World,OWID_WRL,1980,450'],
      ...['Peru,PER,2020,33', 'Chad,TCD,2020,16'],
    ]);
    for (const input of [{}, { group: 'all' }]) {
      const ranking = await rankCows({ ...input, include_missing: true, time: '1980' });
      expect(ranking.rows.filter(({ isFormer }) => isFormer)).toHaveLength(2);
      expect(ranking).not.toHaveProperty('notice');
    }
  });

  it('puts former state names in code spans in content[] while keeping plain structuredContent.notice', async () => {
    serveCows(upstream(), COLD_WAR);
    const out = await answer<RankingResult>(rankEntitiesTool, {
      dataset: COWS,
      include_missing: true,
      time: '1980',
    });
    expect(noticeOf(out)).toBe(noticeFor('USSR, West Germany, Yugoslavia'));
    const [, trailer = ''] = out.text.split('\n\n\n');
    expect(trailer).toContain(
      'These ranked countries no longer exist: `USSR`, `West Germany`, `Yugoslavia`.',
    );
  });
});

it('gives the full picture of an indicator without a chart as well', async () => {
  const chart = await readRanking({ dataset: LIFE });
  const indicator = await readRanking({ dataset: 'indicator:1118466' });
  expect(indicator.rows).toEqual(chart.rows);
  expect(indicator.leftOut).toEqual(chart.leftOut);
  // One country against two regions that the table does not list.
  expect(indicator.group).toBe('all');
});
