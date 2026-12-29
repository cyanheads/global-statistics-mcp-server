/**
 * @fileoverview Tests for loading and describing charts when the upstream works: which view a
 * reference stands for, renamed charts, what a description holds, and what is kept.
 * @module tests/services/owid/chart-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChartService,
  type LoadedChart,
  parseConversionNotice,
} from '@/services/owid/chart-service.js';
import { type ChartRef, formatDatasetRef, parseDatasetRef } from '@/services/owid/dataset-ref.js';
import { OwidClient } from '@/services/owid/owid-client.js';
import { errorResult } from '../../helpers/error-result.js';
import { csv, FakeUpstream, json, redirect } from '../../helpers/fake-upstream.js';
import {
  BIRTHS,
  configPath,
  csvPath,
  fixtureJson,
  lookupPath,
  metadataPath,
  movedTo,
  newCall,
  noDimensions,
  notPublished,
  SOLAR,
  serveOwid,
} from '../../helpers/owid-site.js';
import { tableRows } from '../../helpers/table-rows.js';
import { done, failed, failOnUnhandledRejections } from '../../helpers/virtual-time.js';

const HOUR_MS = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 12);

let upstream: FakeUpstream;
let charts: ChartService;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  upstream = serveOwid(new FakeUpstream().install());
  charts = new ChartService(new OwidClient({ version: '1.2.3' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

failOnUnhandledRejections();

function chart(dataset: string): ChartRef {
  const result = parseDatasetRef(dataset);
  if (!result.ok || result.ref.kind !== 'chart') throw new Error(`Not a chart: ${dataset}`);
  return result.ref;
}

/** Loads the way the dataset service does, through any redirect. */
const load = (dataset: string, call = newCall()): Promise<LoadedChart> =>
  charts.followRedirects(chart(dataset), (ref) => charts.load(ref, call));
const describeChart = (dataset: string, call = newCall()) => charts.describe(chart(dataset), call);

/** Path and query of every request so far, in order. */
const requested = () => upstream.requests.map(({ url }) => url.pathname + url.search);

const EVERY_DIMENSION = ['source', 'metric', 'frequency'];

describe('a chart with one view', () => {
  it('loads with its heading and every row', async () => {
    const loaded = await done(load('life-expectancy'));
    expect(loaded).toMatchObject({
      isViewChecked: true,
      kind: 'loaded',
      notices: [],
      title: 'Life expectancy',
    });
    expect(formatDatasetRef(loaded.ref)).toBe('life-expectancy');
    const rows = tableRows(loaded.table);
    expect(rows).toHaveLength(20);
    expect(rows.slice(0, 2)).toEqual([
      ['Africa', '1770', 26.4],
      ['Africa', '1950', 37.2455],
    ]);
    expect(rows.slice(8, 10)).toEqual([
      ['France', '2023', 83.3253],
      ['Less developed regions, excluding China', '1950', 40.0915],
    ]);
  });

  it('takes one request for each file, both chart files with short column names', async () => {
    await done(load('life-expectancy'));
    expect(requested().toSorted()).toEqual([
      '/grapher/life-expectancy.config.json',
      '/grapher/life-expectancy.csv?useColumnShortNames=true',
      '/grapher/life-expectancy.metadata.json?useColumnShortNames=true',
      '/multi-dim/life-expectancy.json',
    ]);
  });

  it('refuses a view, which the upstream ignores', async () => {
    for (const read of [load, describeChart]) {
      const error = await failed(read('life-expectancy?source=solar&metric=x'));
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { dataset: 'life-expectancy', reason: 'unknown_view' },
      });
      expect(error.message).toContain('does not take metric');
      expect(error.message).toContain('does not take source');
    }
  });

  it('carries its note and subtitle', async () => {
    const { note, subtitle } = await done(load('maternal-mortality'));
    expect(note).toMatch(/^Prior to 1985, only reported data are available/);
    expect(subtitle).toMatch(/^Estimated number of women who die from maternal conditions/);
  });
});

describe('a chart without a title', () => {
  it.each([[['mmr', 'owid_region']], [['owid_region', 'mmr']]])(
    'goes by its first value column when they come as %j, not by a region label',
    async (order) => {
      const metadata = fixtureJson('maternal-mortality.metadata.json');
      const columns = order.map((name) => [name, metadata.columns[name]]);
      upstream.on(
        metadataPath('maternal-mortality'),
        json({ ...metadata, chart: {}, columns: Object.fromEntries(columns) }),
      );
      const { title } = await done(describeChart('maternal-mortality'));
      expect(title).toBe('Maternal mortality ratio');
    },
  );
});

describe('a complete view of a multi-view chart', () => {
  it('loads as itself, without a word', async () => {
    const loaded = await done(load(SOLAR));
    expect(loaded).toMatchObject({
      isViewChecked: true,
      notices: [],
      title: 'Share of electricity generation from solar',
    });
    expect(formatDatasetRef(loaded.ref)).toBe(SOLAR);
    expect(loaded.table.columns.map(({ name }) => name)).toEqual([
      'solar_share_of_electricity__pct',
    ]);
    expect(tableRows(loaded.table)[5]).toEqual(['France', '2025', 5.582652]);
  });

  it('sends the whole view to both chart files and needs no config check', async () => {
    await done(load(SOLAR));
    const view = 'frequency=annual&metric=share_of_generation&source=solar';
    expect(requested().toSorted()).toEqual([
      `/grapher/electricity-mix.csv?${view}&useColumnShortNames=true`,
      `/grapher/electricity-mix.metadata.json?${view}&useColumnShortNames=true`,
      '/multi-dim/electricity-mix.json',
    ]);
  });

  it('goes by its first value column when the view has no title', async () => {
    const metadata = fixtureJson('electricity-mix.solar.metadata.json');
    delete metadata.chart.title;
    upstream.on(metadataPath('electricity-mix'), json(metadata));
    const title = 'Share of electricity generated by solar power';
    expect((await done(load(SOLAR))).title).toBe(title);
    expect((await done(describeChart(SOLAR))).title).toBe(title);
  });

  it('is refused when the upstream says it used another value', async () => {
    const metadata = fixtureJson('electricity-mix.solar.metadata.json');
    metadata.activeFilters.source = 'total';
    upstream.on(metadataPath('electricity-mix'), json(metadata));
    const error = await failed(load(SOLAR));
    expect(error.data).toMatchObject({ reason: 'unknown_view' });
    expect(error.message).toContain('source');
    expect(error.message).not.toContain('metric');
  });

  it('is refused when the upstream says nothing of the view it used', async () => {
    const metadata = fixtureJson('electricity-mix.solar.metadata.json');
    delete metadata.activeFilters;
    upstream.on(metadataPath('electricity-mix'), json(metadata));
    expect((await failed(load(SOLAR))).code).toBe(JsonRpcErrorCode.ServiceUnavailable);
  });
});

describe('a multi-view chart', () => {
  it.each([
    [
      'electricity-mix',
      'Electricity mix',
      [
        ['source', 'Source', 14],
        ['metric', 'Metric', 10],
        ['frequency', 'Frequency', 2],
      ],
    ],
    [
      'population-and-demography',
      'Population & Demography',
      [
        ['indicator', 'Indicator', 22],
        ['sex', 'Sex', 3],
        ['age', 'Age', 52],
        ['variant', 'Projection scenario', 4],
      ],
    ],
    [
      'women-political-leaders',
      'Women political leaders',
      [
        ['leader', 'Role', 3],
        ['period', 'Time', 2],
        ['aggregation', 'Show', 2],
      ],
    ],
  ])('lists every dimension of %s with its choices', async (slug, title, expected) => {
    const described = await done(describeChart(slug));
    expect(described).toMatchObject({ isComplete: false, notices: [], title });
    const { dimensions } = described;
    expect(
      dimensions.map(({ choices, dimension, title }) => [dimension, title, choices.length]),
    ).toEqual(expected);
    for (const { choices } of dimensions) {
      for (const choice of choices) expect(choice.title, choice.value).toBeTruthy();
    }
    expect((await failed(load(slug))).data).toMatchObject({ reason: 'view_required' });
  });

  it('is judged by that list when the upstream fills in the rest with a 200', async () => {
    const { data, message } = await failed(load('population-and-demography?indicator=births'));
    expect(data).toMatchObject({
      dataset: 'population-and-demography',
      reason: 'view_required',
      unset: [
        { choices: [{ title: 'Both sexes', value: 'all' }], dimension: 'sex' },
        { dimension: 'age' },
        { dimension: 'variant' },
      ],
    });
    const { unset } = data as { unset: { choices: { value: string }[]; dimension: string }[] };
    expect(unset.map(({ choices, dimension }) => [dimension, choices.length])).toEqual([
      ['sex', 1],
      ['age', 10],
      ['variant', 4],
    ]);
    for (const choice of [
      'all (Both sexes)',
      'women_aged_20_24 (Women aged 20-24 years)',
      'high (High)',
    ]) {
      expect(message).toContain(choice);
    }
    expect(message).not.toContain('under_5 (Under 5 years)');
    expect(message).not.toContain('female (Female)');
    expect(message).not.toContain('(Births)');
  });

  it('narrows selected dimensions to sibling choices and tracks whether all remaining combinations are published', async () => {
    const bare = await done(describeChart('population-and-demography'));
    expect(bare.isComplete).toBe(false);
    if (bare.isComplete) throw new Error('expected incomplete');
    expect(bare.allCombinationsPublished).toBe(false);

    const births = await done(describeChart('population-and-demography?indicator=births'));
    expect(births.isComplete).toBe(false);
    if (births.isComplete) throw new Error('expected incomplete');
    expect(births.allCombinationsPublished).toBe(true);
    expect(births.unset.map(({ choices, dimension }) => [dimension, choices.length])).toEqual([
      ['sex', 1],
      ['age', 10],
      ['variant', 4],
    ]);

    const monthly = await done(describeChart('electricity-mix?frequency=monthly'));
    expect(monthly.isComplete).toBe(false);
    if (monthly.isComplete) throw new Error('expected incomplete');
    expect(monthly.allCombinationsPublished).toBe(false);

    const dense = await done(describeChart('women-political-leaders'));
    expect(dense.isComplete).toBe(false);
    if (dense.isComplete) throw new Error('expected incomplete');
    expect(dense.allCombinationsPublished).toBe(true);

    const solar = await done(describeChart(SOLAR));
    expect(solar.isComplete).toBe(true);
    expect(solar.dimensions.map(({ choices, dimension }) => [dimension, choices.length])).toEqual([
      ['source', 13],
      ['metric', 3],
      ['frequency', 2],
    ]);
    expect(solar.dimensions[0]?.choices.map(({ value }) => value)).not.toContain('total');
    expect(solar.dimensions[1]?.choices.map(({ value }) => value)).toEqual([
      'generation',
      'per_capita',
      'share_of_generation',
    ]);
  });

  it('rejects partial and complete unpublished combinations immediately with closest published views', async () => {
    await done(describeChart('population-and-demography'));
    await done(describeChart('electricity-mix'));
    const before = upstream.requests.length;

    const partial = await failed(
      describeChart('population-and-demography?indicator=births&sex=female'),
    );
    expect(partial).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { dataset: 'population-and-demography', reason: 'unknown_view' },
    });
    const partialClosest = (
      partial.data?.problems as { readonly closest?: readonly string[] }[]
    )?.[0]?.closest;
    expect(partialClosest).toHaveLength(5);
    expect(
      partialClosest?.some((v) => v.includes('indicator=births') && v.includes('sex=all')),
    ).toBe(true);
    expect(
      partialClosest?.some((v) => !v.includes('indicator=births') && v.includes('sex=female')),
    ).toBe(true);
    expect(partial.message).toContain('Closest published views:');

    const fullPop = await failed(
      load('population-and-demography?age=all&indicator=births&sex=female&variant=estimates'),
    );
    const fullPopClosest = (
      fullPop.data?.problems as { readonly closest?: readonly string[] }[]
    )?.[0]?.closest;
    expect(fullPopClosest?.length).toBeGreaterThanOrEqual(2);
    expect(fullPopClosest?.length).toBeLessThanOrEqual(5);
    expect(fullPopClosest).toContain(
      'population-and-demography?age=all&indicator=births&sex=all&variant=estimates',
    );
    expect(
      fullPopClosest?.some((v) => v.includes('indicator=population') && v.includes('sex=female')),
    ).toBe(true);

    const fullElec = await failed(
      load('electricity-mix?frequency=annual&metric=net_imports&source=solar'),
    );
    const fullElecClosest = (
      fullElec.data?.problems as { readonly closest?: readonly string[] }[]
    )?.[0]?.closest;
    expect(fullElecClosest).toEqual([
      'electricity-mix?frequency=annual&metric=net_imports&source=total',
      'electricity-mix?frequency=annual&metric=generation&source=solar',
      'electricity-mix?frequency=annual&metric=per_capita&source=solar',
      'electricity-mix?frequency=annual&metric=share_of_generation&source=solar',
    ]);

    // Zero .metadata.json or .csv requests were sent once /multi-dim/ was cached.
    expect(upstream.requests).toHaveLength(before);
  });

  it.each([
    ['?indicator=birhts', ['no choice birhts', 'births (Births)']],
    ['?indicater=births', ['no dimension indicater', 'indicator, sex, age, variant']],
    [
      '?age=under_5&indicator=births&sex=all&variant=estimates',
      ['does not publish the combination age=under_5&indicator=births&sex=all&variant=estimates'],
    ],
  ])('says what is wrong with %s', async (view, parts) => {
    for (const read of [load, describeChart]) {
      const error = await failed(read(`population-and-demography${view}`));
      expect(error.data).toMatchObject({ reason: 'unknown_view' });
      for (const part of parts) expect(error.message).toContain(part);
    }
  });

  it('serves a view with every dimension set, without a word', async () => {
    const loaded = await done(load(BIRTHS));
    expect(loaded).toMatchObject({ isViewChecked: true, notices: [], title: 'Number of births' });
    expect(formatDatasetRef(loaded.ref)).toBe(BIRTHS);
    expect(tableRows(loaded.table)[0]).toEqual(['Nigeria', '2020', 7_218_484]);
  });

  it.each([
    ['absent', undefined],
    ['empty', []],
  ])('keeps all choices unfiltered when views is %s in the multi-dim config', async (_, views) => {
    const config = fixtureJson('electricity-mix.dimensions.json');
    if (views === undefined) delete config.views;
    else config.views = views;
    upstream.on(lookupPath('electricity-mix'), json(config));

    const described = await done(describeChart('electricity-mix?source=solar'));
    expect(described.isComplete).toBe(false);
    expect(
      described.dimensions.map(({ choices, dimension }) => [dimension, choices.length]),
    ).toEqual([
      ['source', 14],
      ['metric', 10],
      ['frequency', 2],
    ]);
    const error = await failed(load('electricity-mix?source=solar'));
    expect(error.data).toMatchObject({ reason: 'view_required' });
    const loaded = await done(load(SOLAR));
    expect(formatDatasetRef(loaded.ref)).toBe(SOLAR);
  });

  it('handles round-robin closest views across 3 differing groups, zero-match empty closest, duplicate views, and reserved characters', async () => {
    upstream
      .on(metadataPath('synthetic'), notPublished)
      .on(configPath('synthetic'), notPublished)
      .on(
        lookupPath('synthetic'),
        json({
          dimensions: [
            {
              choices: [{ slug: 'a1' }, { slug: 'a2' }, { slug: 'a3' }, { slug: 'a_unused' }],
              slug: 'a',
            },
            {
              choices: [{ slug: 'b1' }, { slug: 'b2' }, { slug: 'b3' }, { slug: 'b_unused' }],
              slug: 'b',
            },
            {
              choices: [{ slug: 'c1' }, { slug: 'c2' }, { slug: 'c3' }],
              slug: 'c',
            },
          ],
          title: { title: 'Synthetic' },
          views: [
            // Duplicate of first view (should be deduplicated so allCombinationsPublished is exact)
            { dimensions: { a: 'a2', b: 'b1', c: 'c1' } },
            { dimensions: { a: 'a2', b: 'b1', c: 'c1' } },
            { dimensions: { a: 'a3', b: 'b1', c: 'c1' } },
            { dimensions: { a: 'a1', b: 'b2', c: 'c1' } },
            { dimensions: { a: 'a1', b: 'b3', c: 'c1' } },
            { dimensions: { a: 'a1', b: 'b1', c: 'c2' } },
            { dimensions: { a: 'a1', b: 'b1', c: 'c3' } },
            // Incomplete view entry missing `c` should be ignored
            { dimensions: { a: 'a_unused', b: 'b_unused' } },
          ],
        }),
      );

    // 3 differing single-dim groups ([a], [b], [c]), 2 views each -> round-robin capped at 5:
    // round 1: a2, b2, c2; round 2: a3, b3
    const err3 = await failed(describeChart('synthetic?a=a1&b=b1&c=c1'));
    expect(err3.data?.problems).toEqual([
      {
        closest: [
          'synthetic?a=a2&b=b1&c=c1',
          'synthetic?a=a1&b=b2&c=c1',
          'synthetic?a=a1&b=b1&c=c2',
          'synthetic?a=a3&b=b1&c=c1',
          'synthetic?a=a1&b=b3&c=c1',
        ],
        kind: 'unpublished_combination',
        view: 'a=a1&b=b1&c=c1',
      },
    ]);

    // Zero chosen dimensions match any view -> closest is omitted (no Closest published views text)
    const err0 = await failed(describeChart('synthetic?a=a_unused&b=b_unused'));
    expect(err0.data?.problems).toEqual([
      {
        kind: 'unpublished_combination',
        view: 'a=a_unused&b=b_unused',
      },
    ]);
    expect(err0.message).not.toContain('Closest published views:');

    // With duplicate view deduplicated: a=a2 has 1 matching view (b=b1, c=c1) -> 1*1 = 1 -> allCombinationsPublished true
    const densePartial = await done(describeChart('synthetic?a=a2'));
    expect(densePartial.isComplete).toBe(false);
    if (densePartial.isComplete) throw new Error('expected incomplete');
    expect(densePartial.allCombinationsPublished).toBe(true);

    // Bare slug strips orphan choices that appear in no complete views[] entry
    const bareSynthetic = await done(describeChart('synthetic'));
    expect(bareSynthetic.isComplete).toBe(false);
    expect(
      bareSynthetic.dimensions.map(({ choices, dimension }) => [
        dimension,
        choices.map(({ value }) => value),
      ]),
    ).toEqual([
      ['a', ['a1', 'a2', 'a3']],
      ['b', ['b1', 'b2', 'b3']],
      ['c', ['c1', 'c2', 'c3']],
    ]);
  });

  it('narrows complete and partial views across sparse and dense charts while keeping hub views intact', async () => {
    const netImportsView = 'frequency=annual&metric=net_imports&source=total';
    const netImportsMeta = fixtureJson('electricity-mix.metadata.json');
    netImportsMeta.activeFilters = { frequency: 'annual', metric: 'net_imports', source: 'total' };
    upstream.on(metadataPath('electricity-mix'), (request) =>
      request.url.searchParams.get('metric') === 'net_imports'
        ? json(netImportsMeta)(request)
        : notPublished(request),
    );

    const netImportsFull = await done(describeChart(`electricity-mix?${netImportsView}`));
    expect(netImportsFull.isComplete).toBe(true);
    expect(
      netImportsFull.dimensions.map(({ choices, dimension }) => [dimension, choices.length]),
    ).toEqual([
      ['source', 1],
      ['metric', 9],
      ['frequency', 2],
    ]);
    expect(netImportsFull.dimensions[0]?.choices.map(({ value }) => value)).toEqual(['total']);

    const netImportsPartial = await done(describeChart('electricity-mix?metric=net_imports'));
    expect(netImportsPartial.isComplete).toBe(false);
    if (netImportsPartial.isComplete) throw new Error('expected incomplete');
    expect(netImportsPartial.allCombinationsPublished).toBe(true);
    expect(
      netImportsPartial.dimensions.map(({ choices, dimension }) => [dimension, choices.length]),
    ).toEqual([
      ['source', 1],
      ['metric', 10],
      ['frequency', 2],
    ]);

    const monthlyPartial = await done(describeChart('electricity-mix?frequency=monthly'));
    expect(monthlyPartial.isComplete).toBe(false);
    expect(
      monthlyPartial.dimensions.map(({ choices, dimension }) => [dimension, choices.length]),
    ).toEqual([
      ['source', 14],
      ['metric', 10],
      ['frequency', 2],
    ]);

    const povertyHubMeta = fixtureJson('poverty.metadata.json');
    const povertyRestrictedMeta = {
      ...povertyHubMeta,
      activeFilters: {
        indicator: 'headcount_ratio',
        poverty_line: '_100',
        survey_comparability: 'spells',
      },
    };
    upstream
      .on(metadataPath('poverty'), (request) =>
        request.url.searchParams.get('poverty_line') === '_100'
          ? json(povertyRestrictedMeta)(request)
          : json(povertyHubMeta)(request),
      )
      .on(configPath('poverty'), notPublished)
      .on(lookupPath('poverty'), json(fixtureJson('poverty.dimensions.json')));

    const povertyHub = await done(
      describeChart(
        'poverty?indicator=headcount_ratio&poverty_line=_300&survey_comparability=no_spells',
      ),
    );
    expect(povertyHub.isComplete).toBe(true);
    expect(
      povertyHub.dimensions.map(({ choices, dimension }) => [dimension, choices.length]),
    ).toEqual([
      ['indicator', 2],
      ['poverty_line', 10],
      ['survey_comparability', 2],
    ]);

    const povertyRestricted = await done(
      describeChart(
        'poverty?indicator=headcount_ratio&poverty_line=_100&survey_comparability=spells',
      ),
    );
    expect(povertyRestricted.isComplete).toBe(true);
    expect(
      povertyRestricted.dimensions.map(({ choices, dimension }) => [dimension, choices.length]),
    ).toEqual([
      ['indicator', 2],
      ['poverty_line', 8],
      ['survey_comparability', 2],
    ]);

    const leadersMeta = fixtureJson('women-political-leaders.metadata.json');
    leadersMeta.activeFilters = {
      aggregation: 'country',
      leader: 'chief_executive',
      period: 'by_year',
    };
    upstream.on(metadataPath('women-political-leaders'), json(leadersMeta));

    const leadersFull = await done(
      describeChart(
        'women-political-leaders?aggregation=country&leader=chief_executive&period=by_year',
      ),
    );
    expect(leadersFull.isComplete).toBe(true);
    expect(
      leadersFull.dimensions.map(({ choices, dimension }) => [dimension, choices.length]),
    ).toEqual([
      ['leader', 3],
      ['period', 2],
      ['aggregation', 2],
    ]);
  });

  it('sets hasOmittedChoices iff narrowing drops at least one published choice compared to the bare slug', async () => {
    const netImportsMeta = fixtureJson('electricity-mix.metadata.json');
    netImportsMeta.activeFilters = { frequency: 'annual', metric: 'net_imports', source: 'total' };
    upstream
      .on(metadataPath('electricity-mix'), (request) =>
        request.url.searchParams.get('metric') === 'net_imports'
          ? json(netImportsMeta)(request)
          : json(fixtureJson('electricity-mix.solar.metadata.json'))(request),
      )
      .on(metadataPath('old-mix'), movedTo(metadataPath('electricity-mix'), 'source=solar'))
      .on(lookupPath('old-mix'), noDimensions);

    const povertyHubMeta = fixtureJson('poverty.metadata.json');
    const povertyRestrictedMeta = {
      ...povertyHubMeta,
      activeFilters: {
        indicator: 'headcount_ratio',
        poverty_line: '_100',
        survey_comparability: 'spells',
      },
    };
    upstream
      .on(metadataPath('poverty'), (request) =>
        request.url.searchParams.get('poverty_line') === '_100'
          ? json(povertyRestrictedMeta)(request)
          : json(povertyHubMeta)(request),
      )
      .on(configPath('poverty'), notPublished)
      .on(lookupPath('poverty'), json(fixtureJson('poverty.dimensions.json')));

    const leadersMeta = fixtureJson('women-political-leaders.metadata.json');
    leadersMeta.activeFilters = {
      aggregation: 'country',
      leader: 'chief_executive',
      period: 'by_year',
    };
    upstream.on(metadataPath('women-political-leaders'), json(leadersMeta));

    // Complete views dropping >=1 published choice -> hasOmittedChoices: true
    expect(
      (
        await done(
          describeChart('electricity-mix?frequency=annual&metric=net_imports&source=total'),
        )
      ).hasOmittedChoices,
    ).toBe(true);
    expect((await done(describeChart(SOLAR))).hasOmittedChoices).toBe(true);
    const lookupsBeforeRedirect = upstream.sent(lookupPath('electricity-mix')).length;
    const redirected = await done(describeChart('share-electricity-solar'));
    expect(redirected.hasOmittedChoices).toBe(true);
    expect(redirected.ref.slug).toBe('electricity-mix');
    expect(upstream.sent(lookupPath('electricity-mix'))).toHaveLength(lookupsBeforeRedirect);
    expect(
      (
        await done(
          describeChart(
            'poverty?indicator=headcount_ratio&poverty_line=_100&survey_comparability=spells',
          ),
        )
      ).hasOmittedChoices,
    ).toBe(true);

    // Partial views dropping >=1 published choice -> hasOmittedChoices: true
    expect(
      (await done(describeChart('electricity-mix?metric=net_imports'))).hasOmittedChoices,
    ).toBe(true);
    expect((await done(describeChart('electricity-mix?source=solar'))).hasOmittedChoices).toBe(
      true,
    );
    expect(
      (await done(describeChart('population-and-demography?indicator=births'))).hasOmittedChoices,
    ).toBe(true);
    const redirectedPartial = await done(describeChart('old-mix'));
    expect(redirectedPartial.isComplete).toBe(false);
    expect(redirectedPartial.ref.slug).toBe('electricity-mix');
    expect(redirectedPartial.hasOmittedChoices).toBe(true);

    // Bare slugs, non-omitting partials, hub/dense complete views, and single-view charts -> absent
    for (const nonOmitting of [
      'electricity-mix',
      'population-and-demography',
      'poverty',
      'women-political-leaders',
      'electricity-mix?frequency=monthly',
      'poverty?poverty_line=_300',
      'poverty?indicator=headcount_ratio&poverty_line=_300&survey_comparability=no_spells',
      'women-political-leaders?aggregation=country&leader=chief_executive&period=by_year',
      'life-expectancy',
    ]) {
      const described = await done(describeChart(nonOmitting));
      expect(described, nonOmitting).not.toHaveProperty('hasOmittedChoices');
    }
  });

  it('ignores orphan choices absent from complete views when deciding hasOmittedChoices', async () => {
    const metadata = fixtureJson('electricity-mix.metadata.json');
    upstream
      .on(metadataPath('orphan-sparse'), (request) => {
        const filters = Object.fromEntries(
          [...request.url.searchParams].filter(([name]) => name === 'a' || name === 'b'),
        );
        return json({ ...metadata, activeFilters: filters })(request);
      })
      .on(configPath('orphan-sparse'), notPublished)
      .on(
        lookupPath('orphan-sparse'),
        json({
          dimensions: [
            {
              choices: [{ slug: 'a1' }, { slug: 'a2' }, { slug: 'a_unused' }],
              slug: 'a',
            },
            {
              choices: [{ slug: 'b1' }, { slug: 'b2' }, { slug: 'b_unused' }],
              slug: 'b',
            },
          ],
          title: { title: 'Orphan sparse' },
          views: [
            { dimensions: { a: 'a1', b: 'b1' } },
            { dimensions: { a: 'a1', b: 'b2' } },
            { dimensions: { a: 'a2', b: 'b1' } },
            // Incomplete entry referencing orphan choices must not count toward published choices
            { dimensions: { a: 'a_unused' } },
          ],
        }),
      );

    // Bare slug strips orphans and must NOT claim choices were omitted
    const bare = await done(describeChart('orphan-sparse'));
    expect(bare).not.toHaveProperty('hasOmittedChoices');
    expect(bare.dimensions.map(({ choices }) => choices.map(({ value }) => value))).toEqual([
      ['a1', 'a2'],
      ['b1', 'b2'],
    ]);

    // Hub view (a1, b1) keeps all published choices (a1,a2 and b1,b2) -> NOT omitted
    const hub = await done(describeChart('orphan-sparse?a=a1&b=b1'));
    expect(hub.isComplete).toBe(true);
    expect(hub).not.toHaveProperty('hasOmittedChoices');

    // Partial view keeping all published choices (a=a1) -> NOT omitted
    const fullPartial = await done(describeChart('orphan-sparse?a=a1'));
    expect(fullPartial.isComplete).toBe(false);
    expect(fullPartial).not.toHaveProperty('hasOmittedChoices');

    // Restricted complete view (a2, b1) drops b2 -> omitted
    const restricted = await done(describeChart('orphan-sparse?a=a2&b=b1'));
    expect(restricted.isComplete).toBe(true);
    expect(restricted.hasOmittedChoices).toBe(true);

    // Restricted partial view (a=a2) drops b2 -> omitted
    const restrictedPartial = await done(describeChart('orphan-sparse?a=a2'));
    expect(restrictedPartial.isComplete).toBe(false);
    expect(restrictedPartial.hasOmittedChoices).toBe(true);
  });

  it('never sets hasOmittedChoices when views is absent or empty, or lookup fails', async () => {
    for (const views of [undefined, []]) {
      const config = fixtureJson('electricity-mix.dimensions.json');
      if (views === undefined) delete config.views;
      else config.views = views;
      upstream.on(lookupPath('no-views'), json(config));
      const meta = fixtureJson('electricity-mix.solar.metadata.json');
      upstream.on(metadataPath('no-views'), json(meta)).on(configPath('no-views'), notPublished);

      const partial = await done(describeChart('no-views?source=solar'));
      expect(partial).not.toHaveProperty('hasOmittedChoices');
      const complete = await done(
        describeChart('no-views?frequency=annual&metric=share_of_generation&source=solar'),
      );
      expect(complete).not.toHaveProperty('hasOmittedChoices');
      // Clear cached views between iterations by creating a fresh ChartService
      charts = new ChartService(new OwidClient({ version: '1.2.3' }));
    }

    upstream.on(lookupPath('electricity-mix'), () => new Response('down', { status: 503 }));
    expect(await done(describeChart(SOLAR))).not.toHaveProperty('hasOmittedChoices');
  });
});

/** The upstream answers an incomplete view either way, depending on whether its default exists. */
describe.each([
  ['with another dataset and a 200', false],
  ['with a 404', true],
])('a view that is missing something, answered %s', (_, isMissing) => {
  beforeEach(() => {
    if (isMissing) {
      upstream
        .on(metadataPath('electricity-mix'), notPublished)
        .on(csvPath('electricity-mix'), notPublished);
      return;
    }
    // The default is filled in, and only what was recognized is repeated.
    upstream.on(metadataPath('electricity-mix'), (request) => {
      const filters = [...request.url.searchParams].filter(([name]) =>
        EVERY_DIMENSION.includes(name),
      );
      const metadata = fixtureJson('electricity-mix.metadata.json');
      return json({ ...metadata, activeFilters: Object.fromEntries(filters) })(request);
    });
    upstream.on(
      csvPath('electricity-mix'),
      csv(['entity,code,year,total_generation__twh\nFrance,FRA,2000,532.56\n']),
    );
  });

  it('is refused by the data tools with every choice of every dimension', async () => {
    const error = await failed(load('electricity-mix'));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { dataset: 'electricity-mix', reason: 'view_required' },
    });
    const { unset } = error.data as { unset: { choices: unknown[]; dimension: string }[] };
    expect(unset.map(({ choices, dimension }) => [dimension, choices.length])).toEqual([
      ['source', 14],
      ['metric', 10],
      ['frequency', 2],
    ]);
    for (const title of ['Fossil fuels', 'Per capita generation by source', 'Monthly']) {
      expect(error.message).toContain(`(${title})`);
    }
    // Some clients show only the text, where a value has to survive being copied.
    const { text } = await errorResult(error);
    for (const value of [
      'fossil (Fossil fuels)',
      '`by_source_per_capita` (',
      'monthly (Monthly)',
    ]) {
      expect(text).toContain(value);
    }
  });

  it('is refused for one unset dimension, naming only that one', async () => {
    const error = await failed(load('electricity-mix?metric=share_of_generation&source=solar'));
    expect(error.data).toMatchObject({
      reason: 'view_required',
      unset: [
        {
          choices: [
            { title: 'Annual', value: 'annual' },
            { title: 'Monthly', value: 'monthly' },
          ],
          dimension: 'frequency',
          title: 'Frequency',
        },
      ],
    });
    expect(error.message).toContain('monthly (Monthly)');
    expect(error.message).not.toContain('Fossil fuels');
  });

  it('is described by its dimensions, with no dataset behind it', async () => {
    const described = await done(describeChart('electricity-mix?source=solar'));
    expect(described).toMatchObject({
      isComplete: false,
      notices: [],
      title: 'Electricity mix',
    });
    expect(described.dimensions.map(({ dimension }) => dimension)).toEqual(EVERY_DIMENSION);
    expect(described).not.toHaveProperty('columns');
    expect(described).not.toHaveProperty('redirectedFrom');
    if (described.isComplete) throw new Error('The view is incomplete');
    expect(described.unset.map(({ dimension }) => dimension)).toEqual(['metric', 'frequency']);
    expect([...described.ref.view]).toEqual([['source', 'solar']]);
  });

  it.each([
    [
      'a misspelled dimension',
      'electricity-mix?frequency=annual&metric=share_of_generation&sourc=solar',
      ['no dimension sourc', 'source, metric, frequency'],
    ],
    [
      'a misspelled choice',
      'electricity-mix?frequency=annual&metric=share_of_generation&source=sollar',
      ['no choice sollar', 'solar (Solar)'],
    ],
    [
      'a misspelled choice in an incomplete view',
      'electricity-mix?source=sollar',
      ['no choice sollar', 'solar (Solar)'],
    ],
    [
      'two mistakes at once',
      'electricity-mix?frequency=daily&sourc=solar',
      ['no dimension sourc', 'no choice daily', 'monthly (Monthly)'],
    ],
  ])('is refused for %s, by every tool', async (_case, dataset, parts) => {
    for (const read of [load, describeChart]) {
      const error = await failed(read(dataset));
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { dataset: 'electricity-mix', reason: 'unknown_view' },
      });
      for (const part of parts) expect(error.message).toContain(part);
    }
  });
});

describe('a combination the chart does not publish', () => {
  it('is refused as such, once every part of it is known to exist', async () => {
    const view = 'frequency=annual&metric=net_imports&source=solar';
    for (const read of [load, describeChart]) {
      const error = await failed(read(`electricity-mix?${view}`));
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'unknown_view' },
      });
      expect(error.message).toContain(`does not publish the combination ${view}`);
    }
  });
});

describe('an unknown chart', () => {
  it('is not found, when both the metadata and the lookup say so', async () => {
    for (const read of [load, describeChart]) {
      expect(await failed(read('no-such-chart'))).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { dataset: 'no-such-chart', reason: 'dataset_not_found' },
      });
    }
    // Its config would say nothing, and nothing was tried twice within one read.
    expect(upstream.sent(configPath('no-such-chart'))).toHaveLength(0);
    expect(upstream.sent(csvPath('no-such-chart'))).toHaveLength(1);
  });
});

describe('a renamed chart', () => {
  it('ends in the chart and view it moved to', async () => {
    const loaded = await done(load('share-electricity-solar'));
    expect(formatDatasetRef(loaded.ref)).toBe(SOLAR);
    expect(loaded.notices).toEqual([]);
    expect(loaded.table.columns[0]?.name).toBe('solar_share_of_electricity__pct');
  });

  it('says in its description what it was asked for', async () => {
    const described = await done(describeChart('share-electricity-solar'));
    expect(described).toMatchObject({
      isComplete: true,
      redirectedFrom: 'share-electricity-solar',
      title: 'Share of electricity generation from solar',
    });
    expect(formatDatasetRef(described.ref)).toBe(SOLAR);
    expect(described.dimensions).toHaveLength(3);
    expect(upstream.sent(lookupPath('electricity-mix'))).toHaveLength(1);
  });

  it('keeps a parameter of the request over the one it moved with', async () => {
    const outcome = await done(
      charts.load(chart('share-electricity-solar?source=wind'), newCall()),
    );
    if (outcome.kind !== 'redirected') throw new Error('It should have been redirected');
    expect(formatDatasetRef(outcome.ref)).toBe(
      'electricity-mix?frequency=annual&metric=share_of_generation&source=wind',
    );
  });

  it('is refused under its new name when the view it leads to is not published', async () => {
    const error = await failed(load('share-electricity-solar?metric=net_imports'));
    expect(error.data).toMatchObject({ dataset: 'electricity-mix', reason: 'unknown_view' });
  });

  it('is refused under its new name when the view it leads to is incomplete', async () => {
    upstream
      .on(metadataPath('old-mix'), movedTo(metadataPath('electricity-mix'), 'source=solar'))
      .on(csvPath('old-mix'), movedTo(csvPath('electricity-mix'), 'source=solar'))
      .on(lookupPath('old-mix'), noDimensions);
    const error = await failed(load('old-mix'));
    expect(error.data).toMatchObject({ dataset: 'electricity-mix', reason: 'view_required' });
    const described = await done(describeChart('old-mix'));
    expect(described).toMatchObject({ isComplete: false, redirectedFrom: 'old-mix' });
  });

  it('is served from its new name while the old one still has a file', async () => {
    upstream.on(
      csvPath('share-electricity-solar'),
      csv(['entity,code,year,old\nFrance,FRA,1,2\n']),
    );
    const { table } = await done(load('share-electricity-solar'));
    expect(table.columns.map(({ name }) => name)).toEqual(['solar_share_of_electricity__pct']);
  });

  it.each(['/explorers/energy', '/energy'])(
    'is not found when it now leads to %s, which is not requested',
    async (target) => {
      upstream
        .on(metadataPath('old-energy'), redirect(target))
        .on(csvPath('old-energy'), redirect(target))
        .on(lookupPath('old-energy'), noDimensions);
      expect((await failed(load('old-energy'))).data).toMatchObject({
        dataset: 'old-energy',
        reason: 'dataset_not_found',
      });
      expect(upstream.sent(target)).toHaveLength(0);
    },
  );

  it('is given up when it only leads on and on', async () => {
    const names = ['a', 'b'].map(chart);
    let reads = 0;
    const error = await failed(
      charts.followRedirects(chart('a'), () => {
        reads += 1;
        return Promise.resolve({ kind: 'redirected', ref: names[reads % 2] as ChartRef });
      }),
    );
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false },
    });
    expect(reads).toBeLessThanOrEqual(5);
  });
});

describe('a description', () => {
  it('documents every column without asking for a value', async () => {
    const described = await done(describeChart('maternal-mortality'));
    if (!described.isComplete) throw new Error('A chart with one view is complete');
    expect(described.dimensions).toEqual([]);
    const [mmr, region, ...rest] = described.columns;
    expect(rest).toEqual([]);
    expect(mmr).toMatchObject({
      column: {
        citation:
          'UN MMEIG (2023); WHO Mortality Database (2026); UN, World Population Prospects (2024); Gapminder (2010) – with major processing by Our World in Data',
        indicatorId: 1325528,
        lastUpdated: '2026-10-13',
        name: 'mmr',
        role: 'observation',
        timespan: '1751-2020',
        title: 'Maternal mortality ratio',
        unit: 'deaths per 100,000 live births',
      },
      nextUpdate: '2027-10-13',
    });
    expect(mmr?.fullCitation).toMatch(
      /Gapminder, “Maternal mortality ratio V1” \[original data\]\.$/,
    );
    expect(mmr?.keyPoints).toMatch(/^Maternal deaths are defined as/);
    expect(mmr?.processing).toMatch(/^- The dataset combines three sources/);
    expect(region?.column).toMatchObject({ name: 'owid_region', role: 'label' });
    for (const absent of ['keyPoints', 'nextUpdate', 'processing']) {
      expect(region).not.toHaveProperty(absent);
    }
    expect(upstream.sent(csvPath('maternal-mortality'))).toHaveLength(0);
  });

  it('works for a chart whose values cannot be re-shared', async () => {
    const described = await done(describeChart('homicide-rate'));
    expect(described).toMatchObject({ isComplete: true, title: 'Homicide rate' });
    expect(upstream.sent(csvPath('homicide-rate'))).toHaveLength(0);
  });

  it('warns of a column whose values were converted, with the indicator to compare', async () => {
    const metadata = fixtureJson('life-expectancy.metadata.json');
    metadata.columns.life_expectancy_0.conversionFactor = 1000;
    upstream.on(metadataPath('life-expectancy'), json(metadata));
    for (const read of [describeChart, load]) {
      const { notices } = await done<{ notices: readonly string[] }>(read('life-expectancy'));
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain('life_expectancy_0');
      expect(notices[0]).toContain('1000');
      expect(notices[0]).toContain('indicator:1118466');
    }
  });

  it('has nothing to warn of when the factor is 1', async () => {
    const metadata = fixtureJson('life-expectancy.metadata.json');
    metadata.columns.life_expectancy_0.conversionFactor = 1;
    upstream.on(metadataPath('life-expectancy'), json(metadata));
    expect((await done(describeChart('life-expectancy'))).notices).toEqual([]);
  });

  it('parses conversion notices back to their column, factor, and indicator', () => {
    const parsed = parseConversionNotice(
      'The values of population__sex_all__age_all are those of its indicator multiplied by 0.001, and the unit given here may describe them before that. Compare it with indicator:951674 before citing it.',
    );
    expect(parsed).toEqual({
      column: 'population__sex_all__age_all',
      conversionFactor: 0.001,
      indicator: 'indicator:951674',
    });
    expect(
      parseConversionNotice(
        'The view could not be checked for completeness. A globalstats_search_charts hit always carries the full view.',
      ),
    ).toBeUndefined();
  });
});

describe('what is kept', () => {
  /** Requests a read adds to those already sent. */
  async function added(read: () => Promise<unknown>): Promise<string[]> {
    const before = upstream.requests.length;
    await done(read());
    return requested().slice(before);
  }

  it('is everything but the values, for an hour', async () => {
    await done(load('life-expectancy'));
    expect(await added(() => describeChart('life-expectancy'))).toEqual([]);

    vi.setSystemTime(NOW + HOUR_MS - 1000);
    expect(await added(() => describeChart('life-expectancy'))).toEqual([]);

    vi.setSystemTime(NOW + HOUR_MS + 60_000);
    expect((await added(() => describeChart('life-expectancy'))).toSorted()).toEqual([
      '/grapher/life-expectancy.config.json',
      '/grapher/life-expectancy.metadata.json?useColumnShortNames=true',
      '/multi-dim/life-expectancy.json',
    ]);
  });

  it('is not metadata over five minutes old, when values are read beside it', async () => {
    await done(describeChart('life-expectancy'));
    vi.setSystemTime(NOW + 4 * 60_000);
    expect(await added(() => load('life-expectancy'))).toEqual([
      '/grapher/life-expectancy.csv?useColumnShortNames=true',
    ]);

    vi.setSystemTime(NOW + 6 * 60_000);
    expect((await added(() => load('life-expectancy'))).toSorted()).toEqual([
      '/grapher/life-expectancy.csv?useColumnShortNames=true',
      '/grapher/life-expectancy.metadata.json?useColumnShortNames=true',
    ]);
  });

  it('is the new name of a renamed chart', async () => {
    await done(describeChart('share-electricity-solar'));
    expect(await added(() => describeChart('share-electricity-solar'))).toEqual([]);
    expect(await added(() => describeChart(SOLAR))).toEqual([]);

    vi.setSystemTime(NOW + HOUR_MS + 60_000);
    expect(await added(() => describeChart('share-electricity-solar'))).toContain(
      '/grapher/share-electricity-solar.metadata.json?useColumnShortNames=true',
    );
  });

  it('is enough to judge a view without another request', async () => {
    await done(describeChart('electricity-mix'));
    const before = upstream.requests.length;
    expect((await failed(load('electricity-mix?source=solar'))).data).toMatchObject({
      reason: 'view_required',
    });
    expect((await failed(load('electricity-mix?sourc=solar'))).data).toMatchObject({
      reason: 'unknown_view',
    });
    expect((await done(describeChart('electricity-mix'))).isComplete).toBe(false);
    expect(upstream.requests).toHaveLength(before);
  });

  it('is not an unknown name, which may exist by the next call', async () => {
    await failed(describeChart('no-such-chart'));
    upstream
      .on(metadataPath('no-such-chart'), json(fixtureJson('life-expectancy.metadata.json')))
      .on(configPath('no-such-chart'), json({}));
    expect(await done(describeChart('no-such-chart'))).toMatchObject({ isComplete: true });
  });
});

describe('reads at the same time', () => {
  it('of one chart share its requests', async () => {
    const [first, second] = await done(
      Promise.all([describeChart('life-expectancy'), describeChart('life-expectancy')]),
    );
    expect(first).toEqual(second);
    expect(upstream.requests).toHaveLength(3);
  });

  it('of two views share the lookup', async () => {
    await done(Promise.all([describeChart(SOLAR), describeChart('electricity-mix')]));
    expect(upstream.sent(lookupPath('electricity-mix'))).toHaveLength(1);
  });
});
