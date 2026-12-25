/**
 * @fileoverview Tests for globalstats_describe_dataset: views and their choices, coverage, producers,
 * records that fail, levels of detail, and every declared error.
 * @module tests/mcp-server/tools/definitions/describe-dataset.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it } from 'vitest';
import { describeDatasetTool } from '@/mcp-server/tools/definitions/describe-dataset.tool.js';
import {
  answer,
  refusal,
  serveChart,
  type ToolInput,
  withOwid,
} from '../../../helpers/dataset-tool.js';
import {
  type DocumentationResult,
  readDocumentation,
} from '../../../helpers/expected-documentation.js';
import { json, type Reply, silence, status, unreachable } from '../../../helpers/fake-upstream.js';
import { readText } from '../../../helpers/markdown-reader.js';
import {
  byView,
  configPath,
  fixtureJson,
  fixtureText,
  lookupPath,
  metadataPath,
  notFoundPage,
  notPublished,
  recordPath,
  SOLAR,
} from '../../../helpers/owid-site.js';
import { failOnUnhandledRejections } from '../../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

const VS_GDP = 'life-expectancy-vs-gdp-per-capita';
const Q2 = 'q2-gdp-growth-vs-confirmed-deaths-due-to-covid-19-per-million-people';
const DETAILS = [
  ...['columns', 'columnsWithoutRecord', 'coverage', 'producers'],
  ...['annotations', 'entities', 'redistributable'],
] as const;

const down: Reply = status(503);

/** The record of the maternal mortality indicator, as another indicator's. */
function record(id: number, shortName: string | null, changes: object = {}): Reply {
  const { annotations: _, ...fixture } = fixtureJson('indicator-1325528.metadata.json');
  return json({ ...fixture, id, shortName, ...changes });
}

const names = ({ columns }: DocumentationResult) => columns?.map(({ name }) => name);
const sentPaths = () => upstream().requests.map(({ url }) => url.pathname);

/** Values are never downloaded to describe them. */
const expectNoValues = () => {
  expect(sentPaths().filter((path) => /\.csv$|\.data\.json$/.test(path))).toEqual([]);
};

beforeEach(() => {
  upstream()
    .on(recordPath(1295553), record(1295553, 'solar_share_of_electricity__pct'))
    .on(recordPath(900793), record(900793, 'gdp_per_capita'))
    .on(recordPath(953903), record(953903, 'population_historical'));
});

describe('a chart with several views', () => {
  it('given by its slug alone lists every dimension and choice, and nothing of one dataset', async () => {
    const result = await readDocumentation({ dataset: 'electricity-mix' });
    expect(result).toMatchObject({
      dataset: 'electricity-mix',
      title: 'Electricity mix',
      url: 'https://ourworldindata.org/grapher/electricity-mix',
      view: { complete: false },
    });
    expect(
      result.view?.dimensions.map(({ choices, name, title }) => [name, title, choices.length]),
    ).toEqual([
      ['source', 'Source', 14],
      ['metric', 'Metric', 10],
      ['frequency', 'Frequency', 2],
    ]);
    expect(result.view?.dimensions[1]?.choices[6]).toEqual({
      name: 'imports_share',
      title: 'Net imports as a share of demand',
    });
    for (const { name, selected } of result.view?.dimensions ?? []) {
      expect(selected, name).toBeUndefined();
    }
    for (const field of DETAILS) expect(result).not.toHaveProperty(field);
    expect(result.credit.citations).toEqual([]);
    expect(result.notice).toContain('electricity-mix?source=…&metric=…&frequency=…');
    expect(result.notice).toContain('Not every combination is published.');
    expectNoValues();
  });

  it('given by half a view shows what is chosen, and the notice asks for the rest', async () => {
    const result = await readDocumentation({ dataset: 'electricity-mix?source=solar' });
    expect(result.dataset).toBe('electricity-mix?source=solar');
    expect(result.view?.complete).toBe(false);
    expect(result.view?.dimensions.map(({ name, selected }) => [name, selected])).toEqual([
      ['source', 'solar'],
      ['metric', undefined],
      ['frequency', undefined],
    ]);
    expect(result.notice).toContain('electricity-mix?source=solar&metric=…&frequency=…');
    for (const field of DETAILS) expect(result).not.toHaveProperty(field);
  });

  it('given in full describes that view and keeps its choices', async () => {
    const result = await readDocumentation({ dataset: SOLAR });
    expect(result).toMatchObject({
      dataset: SOLAR,
      redistributable: true,
      title: 'Share of electricity generation from solar',
      view: { complete: true },
    });
    expect(
      result.view?.dimensions.map(({ choices, selected }) => [selected, choices.length]),
    ).toEqual([
      ['solar', 13],
      ['share_of_generation', 3],
      ['annual', 2],
    ]);
    expect(names(result)).toEqual(['solar_share_of_electricity__pct']);
    expectNoValues();
  });

  it('takes the dataset value that its own output spells', async () => {
    const { dataset, view } = await readDocumentation({ dataset: 'electricity-mix?source=solar' });
    const wanted = new Set(['share_of_generation', 'annual']);
    const rest = view?.dimensions
      .filter(({ selected }) => selected === undefined)
      .map(({ choices, name }) => `${name}=${choices.find((c) => wanted.has(c.name))?.name}`);
    const result = await readDocumentation({ dataset: `${dataset}&${rest?.join('&')}` });
    expect(result).toMatchObject({ dataset: SOLAR, view: { complete: true } });
  });

  it('spells a choice with reserved characters so that it can be passed on', async () => {
    const choice = 'a&b = 100% (c|d)';
    const metadata = fixtureJson('electricity-mix.solar.metadata.json');
    metadata.activeFilters = { 'age group': choice };
    upstream()
      .on(
        metadataPath('odd'),
        byView(
          { [`${new URLSearchParams([['age group', choice]])}`]: json(metadata) },
          notPublished,
        ),
      )
      .on(configPath('odd'), notPublished)
      .on(
        lookupPath('odd'),
        json({
          dimensions: [
            { choices: [{ slug: choice }, { name: '*All*', slug: 'all' }], slug: 'age group' },
          ],
          title: { title: 'Odd' },
        }),
      );
    const { view } = await readDocumentation({ dataset: 'odd' });
    const [dimension] = view?.dimensions ?? [];
    expect(dimension?.choices[0]).not.toHaveProperty('title');
    const dataset = `odd?${dimension?.name}=${dimension?.choices[0]?.name}`;
    const full = await readDocumentation({ dataset });
    expect(full).toMatchObject({ dataset, view: { complete: true } });
    expect(full.view?.dimensions[0]?.selected).toBe(dimension?.choices[0]?.name);
  });

  it('cannot list entities before a view is chosen, and says so', async () => {
    const input = { dataset: 'electricity-mix', include_entities: true };
    const result = await readDocumentation(input);
    expect(result).not.toHaveProperty('entities');
    expect(result.notice).toMatch(/Entities can be listed once the view is complete/);
  });

  it('narrows compatible choices and omits the combination caveat when all remaining views are published', async () => {
    const bare = await readDocumentation({ dataset: 'population-and-demography' });
    expect(bare.view?.dimensions.map(({ choices, name }) => [name, choices.length])).toEqual([
      ['indicator', 22],
      ['sex', 3],
      ['age', 52],
      ['variant', 4],
    ]);
    expect(bare.notice).toContain('Not every combination is published.');

    const births = await readDocumentation({
      dataset: 'population-and-demography?indicator=births',
    });
    expect(births.view?.dimensions.map(({ choices, name }) => [name, choices.length])).toEqual([
      ['indicator', 22],
      ['sex', 1],
      ['age', 10],
      ['variant', 4],
    ]);
    expect(births.view?.dimensions[1]?.choices).toEqual([{ name: 'all', title: 'Both sexes' }]);
    expect(births.notice).not.toContain('Not every combination is published.');

    const monthly = await readDocumentation({ dataset: 'electricity-mix?frequency=monthly' });
    expect(monthly.notice).toContain('Not every combination is published.');
  });

  it('preserves unfiltered choices and caveat when the multi-dim config omits views', async () => {
    const config = fixtureJson('electricity-mix.dimensions.json');
    delete config.views;
    upstream().on(lookupPath('electricity-mix'), json(config));

    const partial = await readDocumentation({ dataset: 'electricity-mix?source=solar' });
    expect(partial.view?.dimensions.map(({ choices, name }) => [name, choices.length])).toEqual([
      ['source', 14],
      ['metric', 10],
      ['frequency', 2],
    ]);
    expect(partial.notice).toContain('Not every combination is published.');

    const full = await readDocumentation({ dataset: SOLAR });
    expect(
      full.view?.dimensions.map(({ choices, selected }) => [selected, choices.length]),
    ).toEqual([
      ['solar', 14],
      ['share_of_generation', 10],
      ['annual', 2],
    ]);
  });

  it('refuses partial and complete unpublished combinations with closest published views in code spans', async () => {
    const partial = await refusal(describeDatasetTool, {
      dataset: 'population-and-demography?indicator=births&sex=female',
    });
    expect(partial.error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { dataset: 'population-and-demography', reason: 'unknown_view' },
    });
    expect(partial.error.message).toContain('Closest published views:');
    expect(partial.text).toContain(
      '`population-and-demography?age=all&indicator=births&sex=all&variant=estimates`',
    );
    expect(partial.text).not.toContain('\\_');

    const elec = await refusal(describeDatasetTool, {
      dataset: 'electricity-mix?frequency=annual&metric=net_imports&source=solar',
    });
    expect(elec.error.message).toContain(
      'Closest published views: electricity-mix?frequency=annual&metric=net_imports&source=total',
    );
    expect(elec.text).toContain(
      '`electricity-mix?frequency=annual&metric=net_imports&source=total`',
    );
    expect(elec.text).toContain(
      '`electricity-mix?frequency=annual&metric=generation&source=solar`',
    );
  });
});

describe('notice code spans in content[]', () => {
  function rawNoticeTrailer(text: string): string {
    const [, trailer = ''] = text.split('\n\n\n');
    return trailer;
  }

  function expectCodeSpannedNotice(
    result: DocumentationResult,
    text: string,
    expectedSpans: readonly string[],
  ): void {
    const plain = result.notice;
    expect(plain).toBeDefined();
    const shown = rawNoticeTrailer(text);
    for (const span of expectedSpans) {
      expect(shown).toContain(`\`${span}\``);
      expect(plain).toContain(span);
    }
    expect(shown).not.toContain('\\_');
    expect(shown).not.toContain('&#32;');
    expect(readText(shown.replace(/^> /gm, ''))).toBe(plain);
  }

  it('wraps incomplete view template with leading-underscore choices in a code span', async () => {
    upstream()
      .on(metadataPath('poverty'), notPublished)
      .on(configPath('poverty'), notPublished)
      .on(lookupPath('poverty'), json(fixtureJson('poverty.dimensions.json')));
    const { result, text } = await answer<DocumentationResult>(describeDatasetTool, {
      dataset: 'poverty?poverty_line=_300',
    });
    expectCodeSpannedNotice(result, text, [
      'poverty?poverty_line=_300&indicator=…&survey_comparability=…',
    ]);
  });

  it('wraps name__in_2020 and yearly column names in code spans', async () => {
    serveChart(upstream(), Q2);
    const daily = { display: { timeInterval: 'day', zeroDay: '2020-01-01' } };
    upstream()
      .on(
        recordPath(954543),
        record(954543, 'total_deaths_per_million', {
          ...daily,
          dimensions: {
            entities: { values: [{ code: 'AUT', id: 1, name: 'Austria' }] },
            years: { values: [{ id: 3 }, { id: 4 }] },
          },
        }),
      )
      .on(recordPath(1207360), record(1207360, 'gdp_growth_from_previous_year__2020_q2'));
    const { result, text } = await answer<DocumentationResult>(describeDatasetTool, {
      dataset: Q2,
      detail: 'full',
    });
    expectCodeSpannedNotice(result, text, [
      'name__in_2020',
      'gdp_growth_from_previous_year__2020_q2',
    ]);
  });

  it('wraps __projected in the missing-records notice', async () => {
    serveChart(upstream(), VS_GDP);
    upstream().on(recordPath(900793), down);
    const { result, text } = await answer<DocumentationResult>(describeDatasetTool, {
      dataset: VS_GDP,
      detail: 'full',
    });
    expectCodeSpannedNotice(result, text, ['__projected']);
  });

  it('wraps forbidden and allowed column names in the sharing notice', async () => {
    const metadata = fixtureJson(`${VS_GDP}.metadata.json`);
    metadata.columns.gdp__per_capita = metadata.columns.gdp_per_capita;
    delete metadata.columns.gdp_per_capita;
    metadata.columns.life__expectancy = metadata.columns.life_expectancy_0;
    delete metadata.columns.life_expectancy_0;
    serveChart(upstream(), VS_GDP, { metadata: json(metadata) });
    upstream()
      .on(recordPath(900793), record(900793, 'gdp__per_capita', { nonRedistributable: true }))
      .on(recordPath(1118466), record(1118466, 'life__expectancy'));
    const { result, text } = await answer<DocumentationResult>(describeDatasetTool, {
      dataset: VS_GDP,
      detail: 'full',
    });
    expectCodeSpannedNotice(result, text, [
      'gdp__per_capita',
      'life__expectancy',
      'population_historical',
    ]);
  });

  it('wraps respelled column names and conversion notice identifiers in code spans', async () => {
    const metadata = fixtureJson('life-expectancy.metadata.json');
    const { life_expectancy_0: life } = metadata.columns;
    metadata.columns = {
      'Period__life expectancy': { ...life, conversionFactor: 1000, shortName: undefined },
    };
    serveChart(upstream(), 'life-expectancy', { metadata: json(metadata) });
    upstream().on(recordPath(1118466), record(1118466, null));
    const { result, text } = await answer<DocumentationResult>(describeDatasetTool, {
      dataset: 'life-expectancy',
      detail: 'full',
    });
    expectCodeSpannedNotice(result, text, [
      'Period__life expectancy',
      'indicator:1118466',
      'period__life_expectancy',
    ]);
  });
});

describe('while the dimensions cannot be listed', () => {
  beforeEach(() => upstream().on(lookupPath('electricity-mix'), down));

  it('a slug alone is still incomplete, with the reason', async () => {
    const result = await readDocumentation({ dataset: 'electricity-mix' });
    expect(result.view).toEqual({ complete: false, dimensions: [] });
    expect(result.notice).toContain('its dimensions could not be listed');
    expect(result.notice).not.toContain('…');
    for (const field of DETAILS) expect(result).not.toHaveProperty(field);
  });

  it('a full view is described, with a notice that it could not be checked', async () => {
    const result = await readDocumentation({ dataset: SOLAR });
    expect(result).not.toHaveProperty('view');
    expect(names(result)).toEqual(['solar_share_of_electricity__pct']);
    expect(result.notice).toMatch(/^The view could not be checked for completeness\./);
  });
});

describe('a chart with one view', () => {
  it('is described from its metadata and records, without its values', async () => {
    const result = await readDocumentation({ dataset: 'maternal-mortality' });
    expect(result).toMatchObject({
      dataset: 'maternal-mortality',
      redistributable: true,
      title: 'Maternal mortality ratio',
      url: 'https://ourworldindata.org/grapher/maternal-mortality',
    });
    expect(result.note).toMatch(/^Prior to 1985/);
    expect(result.subtitle).toMatch(/^Estimated number of women/);
    expect(result).not.toHaveProperty('view');
    expect(result.coverage).toEqual({
      aggregatesCount: 0,
      countriesCount: 3,
      entityCount: 3,
      first: '1751',
      last: '2020',
      otherCount: 0,
      timeCount: 4,
      timeKind: 'year',
    });
    const [mmr, region] = result.columns ?? [];
    expect(mmr).toMatchObject({
      annotationCount: 1,
      indicator: 'indicator:1325528',
      isProjection: false,
      lastUpdated: '2026-10-13',
      name: 'mmr',
      nextUpdate: '2027-10-13',
      timespan: '1751-2020',
      type: 'number',
      unit: 'deaths per 100,000 live births',
    });
    expect(mmr).not.toHaveProperty('isLabel');
    expect(region).toMatchObject({ isLabel: true, name: 'owid_region', type: 'text' });
    // The label's own indicator is not asked for.
    expect(sentPaths().sort()).toEqual(
      [
        ...[metadataPath('maternal-mortality'), configPath('maternal-mortality')],
        ...[lookupPath('maternal-mortality'), recordPath(1325528)],
      ].sort(),
    );
  });

  it('credits every producer the chart cites', async () => {
    const { credit } = await readDocumentation({ dataset: 'maternal-mortality' });
    expect(credit).toMatchObject({ license: 'CC BY 4.0', publisher: 'Our World in Data' });
    expect(credit.citations[0]?.columns).toEqual(['mmr']);
    expect(credit.citations[0]?.text).toMatch(
      /^UN MMEIG \(2023\).*processing by Our World in Data$/,
    );
  });
});

describe('an indicator', () => {
  it('is described from its record alone', async () => {
    const result = await readDocumentation({ dataset: '1118466' });
    expect(result).toMatchObject({
      dataset: 'indicator:1118466',
      redistributable: true,
      title: 'Life expectancy',
    });
    expect(result).not.toHaveProperty('view');
    expect(names(result)).toEqual(['life_expectancy_0']);
    expect(result.coverage).toEqual({
      aggregatesCount: 4,
      countriesCount: 1,
      entityCount: 5,
      first: '1770',
      last: '2023',
      otherCount: 0,
      timeCount: 6,
      timeKind: 'year',
    });
    expect(result.credit.citations[0]?.text).toBe(
      'Riley (2005); Zijdeman et al. (2015); HMD (2025); UN WPP (2024) – with major processing by Our World in Data',
    );
    expect(sentPaths()).toEqual([recordPath(1118466)]);
  });

  it('can list its entities, all of which are its own', async () => {
    const result = await readDocumentation({
      dataset: 'indicator:1118466',
      include_entities: true,
    });
    expect(result.entities).toEqual([
      { code: 'OWID_AFR', kind: 'aggregate', name: 'Africa' },
      { code: 'FRA', kind: 'country', name: 'France' },
      { kind: 'aggregate', name: 'Less developed regions, excluding China' },
      { kind: 'aggregate', name: 'Less developed regions, excluding least developed countries' },
      { code: 'OWID_WRL', kind: 'aggregate', name: 'World' },
    ]);
    expect(result.notice).not.toContain('A chart can leave out');
  });
});

describe('the entities of a chart', () => {
  it('are counted by kind', async () => {
    const places = ['World', 'Africa', 'Asia', 'France', 'Peru', 'Texas'];
    const entities = { values: places.map((name, id) => ({ id, name })) };
    upstream().on(
      recordPath(1325528),
      record(1325528, 'mmr', { dimensions: { entities, years: { values: [{ id: 2000 }] } } }),
    );
    const { coverage } = await readDocumentation({ dataset: 'maternal-mortality' });
    expect(coverage).toMatchObject({
      aggregatesCount: 3,
      countriesCount: 2,
      entityCount: 6,
      otherCount: 1,
    });
  });

  it('are listed only when asked for, with a warning that the chart may have fewer', async () => {
    const without = await readDocumentation({ dataset: 'maternal-mortality' });
    expect(without).not.toHaveProperty('entities');
    expect(without.notice).not.toContain('A chart can leave out');

    const input = { dataset: 'maternal-mortality', include_entities: true };
    const result = await readDocumentation(input);
    expect(result.entities).toEqual([
      { code: 'FRA', kind: 'country', name: 'France' },
      { code: 'SWE', kind: 'country', name: 'Sweden' },
      { code: 'USA', kind: 'country', name: 'United States' },
    ]);
    expect(result.notice).toContain('A chart can leave out some of the entities');
  });

  it('are countries and marked when they no longer exist, if the server knows their name', async () => {
    const places = ['Russia', 'Scotland', 'South Yemen', 'USSR', 'World'];
    const entities = { values: places.map((name, id) => ({ id, name })) };
    upstream().on(
      recordPath(1325528),
      record(1325528, 'mmr', { dimensions: { entities, years: { values: [{ id: 1980 }] } } }),
    );
    const input = { dataset: 'maternal-mortality', include_entities: true };
    const result = await readDocumentation(input);
    expect(result.entities).toEqual([
      { code: 'RUS', kind: 'country', name: 'Russia' },
      { kind: 'other', name: 'Scotland' },
      { kind: 'other', name: 'South Yemen' },
      { code: 'OWID_USS', isFormer: true, kind: 'country', name: 'USSR' },
      { code: 'OWID_WRL', kind: 'aggregate', name: 'World' },
    ]);
    expect(result.coverage).toMatchObject({ countriesCount: 2, otherCount: 2 });
  });
});

it('a renamed slug is described under its new name', async () => {
  const result = await readDocumentation({ dataset: 'share-electricity-solar' });
  expect(result).toMatchObject({ dataset: SOLAR, redirectedFrom: 'share-electricity-solar' });
});

it('a link is read as its chart, and what it selects is not applied', async () => {
  const link = 'https://ourworldindata.org/grapher/maternal-mortality?country=~FRA&tab=chart';
  const result = await readDocumentation({ dataset: link });
  expect(result.dataset).toBe('maternal-mortality');
  expect(result.notice).toMatch(/^The country selection in the link was not applied/);
});

describe('data that cannot be re-shared', () => {
  const restricted = (id: number, name: string) => record(id, name, { nonRedistributable: true });

  it('is described all the same, with its producers and without a try at the values', async () => {
    const name = 'value__metric_rate__age_all_ages__cause_interpersonal_violence';
    upstream().on(recordPath(1165392), restricted(1165392, name));
    const result = await readDocumentation({ dataset: 'homicide-rate' });
    expect(result.redistributable).toBe(false);
    expect(result.coverage?.entityCount).toBe(3);
    expect(result.producers?.length).toBeGreaterThan(0);
    expect(result.credit.citations[0]?.text).toContain('IHME, Global Burden of Disease (2025)');
    expect(result.notice).toMatch(/^The data tools cannot return this dataset/);
    expect(result.notice).toContain('View the chart at url');
    expectNoValues();
  });

  it('in one column of several names it, and the ones that can be read', async () => {
    serveChart(upstream(), VS_GDP);
    upstream().on(recordPath(900793), restricted(900793, 'gdp_per_capita'));
    const result = await readDocumentation({ dataset: VS_GDP });
    expect(result.redistributable).toBe(false);
    expect(result.notice).toContain('re-share the values of gdp_per_capita.');
    expect(result.notice).toContain('life_expectancy_0, population_historical');
  });

  it('as an indicator points to its producers, not to a chart', async () => {
    upstream().on(recordPath(5), restricted(5, 'x'));
    const result = await readDocumentation({ dataset: 'indicator:5' });
    expect(result.redistributable).toBe(false);
    expect(result.notice).toContain('Go to the original producers listed here.');
    expect(result.notice).not.toContain('View the chart');
  });

  it('is not claimed to be free when a record does not say', async () => {
    upstream().on(recordPath(1325528), record(1325528, 'mmr', { nonRedistributable: null }));
    const result = await readDocumentation({ dataset: 'maternal-mortality' });
    expect(result).not.toHaveProperty('redistributable');
  });
});

describe('an indicator record that cannot be read', () => {
  beforeEach(() => serveChart(upstream(), VS_GDP));

  it.each<[string, Reply]>([
    ['is down', down],
    ['is gone', notFoundPage],
    ['is limited', status(429, { 'retry-after': '600' })],
    ['is no record', json('secret')],
    ['cannot be reached', unreachable],
    ['never answers', silence],
  ])('because it %s leaves the rest described', async (_, reply) => {
    upstream().on(recordPath(900793), reply);
    const result = await readDocumentation({ dataset: VS_GDP, include_entities: true });
    expect(result.columnsWithoutRecord).toEqual(['gdp_per_capita']);
    expect(result).not.toHaveProperty('redistributable');
    expect(names(result)).toEqual([
      ...['life_expectancy_0', 'gdp_per_capita', 'population_historical', 'owid_region'],
    ]);
    const [life, gdp] = result.columns ?? [];
    expect(life?.isProjection).toBe(false);
    expect(gdp).not.toHaveProperty('isProjection');
    expect(gdp).toMatchObject({ indicator: 'indicator:900793', title: 'GDP per capita' });
    // Five in the one record and three in the other, with France in both.
    expect(result.coverage).toMatchObject({ entityCount: 7, first: '1751', last: '2023' });
    expect(result.entities).toHaveLength(7);
    expect(result.producers?.flatMap(({ columns }) => columns)).not.toContain('gdp_per_capita');
    expect(result.credit.citations.map(({ text }) => text)).toContain(
      'Bolt and van Zanden – Maddison Project Database 2023 – with minor processing by Our World in Data',
    );
    expect(result.notice).toContain('1 of 3 columns, listed in columnsWithoutRecord');
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('leaves what the chart says of itself when none can', async () => {
    for (const id of [1118466, 900793, 953903]) upstream().on(recordPath(id), down);
    const result = await readDocumentation({ dataset: VS_GDP, include_entities: true });
    expect(result.columnsWithoutRecord).toEqual([
      ...['life_expectancy_0', 'gdp_per_capita', 'population_historical'],
    ]);
    for (const field of ['coverage', 'entities', 'redistributable']) {
      expect(result).not.toHaveProperty(field);
    }
    expect(result.producers).toEqual([]);
    expect(result.columns).toHaveLength(4);
    expect(result.credit.citations).toHaveLength(4);
    expect(result.notice).toContain('3 of 3 columns, listed in columnsWithoutRecord');
  });

  it('ends the call when it is the whole dataset', async () => {
    upstream().on(recordPath(900793), down);
    const { error } = await refusal(describeDatasetTool, { dataset: 'indicator:900793' });
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
  });
});

describe('the producers', () => {
  it('that one indicator lists twice are given once', async () => {
    const { producers = [] } = await readDocumentation({ dataset: 'maternal-mortality' });
    // The record has six sources. Two are the same release of World Population Prospects.
    expect(producers.map(({ producer, title }) => [producer, title])).toEqual([
      [
        'UN MMEIG (WHO, UNICEF, UNFPA, World Bank Group and UNDESA/ Population Division)',
        'Trends in maternal mortality',
      ],
      ['WHO Mortality Database', 'WHO Mortality Database'],
      ['United Nations', 'World Population Prospects'],
      ['United Nations', 'World Population Prospects – Interim Update'],
      ['Gapminder', 'Maternal mortality ratio'],
    ]);
    expect(producers[4]).toEqual({
      accessed: '2024-07-08',
      citation:
        'Based on free material from GAPMINDER.ORG (https://www.gapminder.org/data/documentation/gd010/), CC-BY LICENSE',
      columns: ['mmr'],
      license: { name: 'CC BY 4.0', url: 'https://www.gapminder.org/free-material/' },
      producer: 'Gapminder',
      published: '2010-07-01',
      title: 'Maternal mortality ratio',
      url: 'https://www.gapminder.org/data/documentation/gd010/',
    });
  });

  it('of two columns are merged when the same, and apart when only a date differs', async () => {
    const { origins } = fixtureJson('indicator-1325528.metadata.json');
    const [first, second] = origins;
    serveChart(upstream(), VS_GDP);
    upstream()
      .on(recordPath(1118466), record(1118466, 'life_expectancy_0', { origins: [first, second] }))
      .on(recordPath(900793), record(900793, 'gdp_per_capita', { origins: [first] }))
      .on(
        recordPath(953903),
        record(953903, 'population_historical', {
          origins: [{ ...second, dateAccessed: '2020-01-01' }],
        }),
      );
    const { producers = [] } = await readDocumentation({ dataset: VS_GDP });
    expect(producers.map(({ accessed, columns }) => [accessed, columns])).toEqual([
      ['2024-07-08', ['life_expectancy_0', 'gdp_per_capita']],
      ['2026-10-14', ['life_expectancy_0']],
      ['2020-01-01', ['population_historical']],
    ]);
  });

  it('can have a sentence where an address belongs, which is shown as it stands', async () => {
    const source = { dataPublishedBy: 'Ministry | *of* Health', dataPublisherSource: 'Yearbook' };
    const link = 'See http://example.com/a and http://example.com/b';
    upstream().on(
      recordPath(5),
      record(5, 'x', {
        origins: [
          { license: { url: 'javascript:alert(1)' }, producer: 'A', urlMain: '[x](http://b.c)' },
        ],
        source: { ...source, link, name: 'Old', retrievedDate: '10/12/2016' },
      }),
    );
    const { producers } = await readDocumentation({ dataset: 'indicator:5' });
    expect(producers).toEqual([
      {
        columns: ['x'],
        license: { url: 'javascript:alert(1)' },
        producer: 'A',
        url: '[x](http://b.c)',
      },
      {
        accessed: '10/12/2016',
        citation: 'Yearbook',
        columns: ['x'],
        producer: 'Ministry | *of* Health',
        title: 'Maternal mortality (OWID based on UN MMEIG & other sources) (1751-2020)',
        url: link,
      },
    ]);
  });
});

describe('the detail', () => {
  const LONG = ['citation', 'keyPoints', 'processing', 'producerDescription'] as const;

  it('is a summary unless asked for, which says what it leaves out', async () => {
    const result = await readDocumentation({ dataset: 'maternal-mortality' });
    expect(result).not.toHaveProperty('annotations');
    for (const column of result.columns ?? []) {
      for (const field of LONG) expect(column).not.toHaveProperty(field);
    }
    expect(result.notice).toMatch(/^Left out of this summary: /);
    expect(result.notice).toMatch(
      /processing notes, 1 note on breaks in method, .*Set detail to full/,
    );
    expect(result.notice).not.toContain("the producer's own description");
  });

  it('in full has every long text and every note', async () => {
    const description = 'As published.\n\n\n- *One*\n- Two | three\n\n> four';
    upstream().on(
      recordPath(1325528),
      record(1325528, 'mmr', { descriptionFromProducer: description }),
    );
    const result = await readDocumentation({ dataset: 'maternal-mortality', detail: 'full' });
    const [mmr] = result.columns ?? [];
    expect(mmr?.producerDescription).toBe(description);
    expect(mmr?.keyPoints).toMatch(/^Maternal deaths are defined as/);
    expect(mmr?.processing).toMatch(
      /^- The dataset combines three sources: WHO Mortality Database/,
    );
    expect(mmr?.processing).toMatch(/calculating the MMR based on these figures\.$/);
    expect(mmr?.citation).toMatch(/\[original data\]\.?$/);
    expect(result.annotations).toEqual([
      {
        columns: ['mmr'],
        entities: ['United States'],
        from: '2003',
        text: 'Values affected by a [change in measurement](https://ourworldindata.org/rise-us-maternal-mortality-rates-measurement).',
        to: '2017',
      },
    ]);
    expect(result.notice).toBeUndefined();
  });

  it('in full says when there is no note, and as a summary promises only what there is', async () => {
    upstream().on(
      recordPath(5),
      record(5, 'x', { descriptionKey: null, descriptionProcessing: '' }),
    );
    const full = await readDocumentation({ dataset: 'indicator:5', detail: 'full' });
    expect(full.annotations).toEqual([]);
    const summary = await readDocumentation({ dataset: 'indicator:5' });
    expect(summary.columns?.[0]).not.toHaveProperty('annotationCount');
    expect(summary.notice).toBeUndefined();
  });

  it('counts a note that two columns share once', async () => {
    const note = { text: 'New survey.', time: 2010 };
    const metadata = fixtureJson(`${VS_GDP}.metadata.json`);
    metadata.columns.life_expectancy_0.annotations = [note];
    metadata.columns.population_historical.annotations = [note, { text: 'Other.', time: 2015 }];
    delete metadata.columns.gdp_per_capita.annotations;
    serveChart(upstream(), VS_GDP, { metadata: json(metadata) });
    const summary = await readDocumentation({ dataset: VS_GDP });
    expect(summary.columns?.map(({ annotationCount }) => annotationCount)).toEqual([
      ...[1, undefined, 2, undefined],
    ]);
    expect(summary.notice).toContain('2 notes on breaks in method');
    const { annotations } = await readDocumentation({ dataset: VS_GDP, detail: 'full' });
    expect(annotations).toEqual([
      {
        columns: ['life_expectancy_0', 'population_historical'],
        from: '2010',
        text: 'New survey.',
        to: '2010',
      },
      { columns: ['population_historical'], from: '2015', text: 'Other.', to: '2015' },
    ]);
  });
});

describe('what the metadata cannot tell', () => {
  it('is which column is pinned to one time, and that yearly values repeat beside daily ones', async () => {
    serveChart(upstream(), Q2);
    const daily = { display: { timeInterval: 'day', zeroDay: '2020-01-01' } };
    upstream()
      .on(
        recordPath(954543),
        record(954543, 'total_deaths_per_million', {
          ...daily,
          dimensions: {
            entities: { values: [{ code: 'AUT', id: 1, name: 'Austria' }] },
            years: { values: [{ id: 3 }, { id: 4 }] },
          },
        }),
      )
      .on(recordPath(1207360), record(1207360, 'gdp_growth_from_previous_year__2020_q2'));
    const result = await readDocumentation({ dataset: Q2 });
    expect(result.coverage).toMatchObject({
      entityCount: 1,
      first: '2020-01-04',
      last: '2020-01-05',
      timeKind: 'day',
    });
    expect(result.notice).toMatch(/One of these columns may be fixed at a single time/);
    expect(result.notice).toMatch(/yearly values, .*: gdp_growth_from_previous_year__2020_q2\./);
  });

  it('is the name of a column without a short name', async () => {
    const metadata = fixtureJson('life-expectancy.metadata.json');
    const { life_expectancy_0: life } = metadata.columns;
    metadata.columns = { 'Period life expectancy': { ...life, shortName: undefined } };
    serveChart(upstream(), 'life-expectancy', { metadata: json(metadata) });
    upstream().on(recordPath(1118466), record(1118466, null));
    const result = await readDocumentation({ dataset: 'life-expectancy' });
    expect(names(result)).toEqual(['period_life_expectancy']);
    expect(result.notice).toMatch(
      /may spell these column names differently.*: period_life_expectancy\./,
    );
  });

  it('is what the record adds: that a column holds projections', async () => {
    serveChart(upstream(), 'population-with-un-projections');
    const [estimates, medium] = ['estimates', 'medium'].map(
      (variant) => `population__sex_all__age_all__variant_${variant}`,
    ) as [string, string];
    upstream()
      .on(recordPath(951674), record(951674, estimates))
      .on(recordPath(951682), record(951682, medium, { display: { isProjection: true } }));
    const result = await readDocumentation({ dataset: 'population-with-un-projections' });
    // The names that globalstats_get_data takes.
    const [, , , ...header] = (
      fixtureText('population-with-un-projections.csv').split('\n')[0] ?? ''
    ).split(',');
    expect(names(result)).toEqual(header);
    expect(result.columns?.map(({ isProjection }) => isProjection)).toEqual([false, true]);
    expect(result.notice).not.toContain('spell these column names differently');
  });
});

describe('an error', () => {
  const DECLARED = {
    dataset_not_found: [
      JsonRpcErrorCode.NotFound,
      'Find the current dataset value with globalstats_search_charts, or with globalstats_search_indicators for an indicator.',
    ],
    invalid_dataset: [
      JsonRpcErrorCode.ValidationError,
      'Pass the dataset value of a globalstats_search_charts or globalstats_search_indicators hit, a chart URL from ourworldindata.org/grapher, or indicator:<id>.',
    ],
    rate_limited: [
      JsonRpcErrorCode.RateLimited,
      'Wait for the retry time given here, then repeat the same call.',
    ],
    unknown_view: [
      JsonRpcErrorCode.NotFound,
      'Take the dataset value from a globalstats_search_charts hit, or call globalstats_describe_dataset with the slug alone for its dimensions and choices. A chart with one view takes its slug alone.',
    ],
  } as const;

  async function declined(reason: keyof typeof DECLARED, input: ToolInput, shown: string) {
    const { error, text } = await refusal(describeDatasetTool, input);
    const [code, hint] = DECLARED[reason];
    expect(error).toMatchObject({ code, data: { reason, recovery: { hint } } });
    expect(error.message).toContain(shown);
    expect(readText(text)).toContain(shown);
    expect(readText(text)).toContain(`Recovery: ${hint}`);
  }

  it('has a test here for every reason declared', () => {
    const reasons = (describeDatasetTool.errors ?? []).map(({ reason }) => reason as string);
    expect(reasons.sort()).toEqual(Object.keys(DECLARED).sort());
  });

  it.each([
    ['maternal mortality', '"maternal mortality" is not a chart slug'],
    ['https://example.com/grapher/x', 'Only links to ourworldindata.org'],
    ['https://ourworldindata.org/maternal-mortality', 'under /grapher/'],
    ['http://', '"http://" is not a chart slug'],
    ['indicator:0', 'An indicator ID is a whole number above 0.'],
  ])('is for %j, which names no dataset', async (dataset, shown) => {
    await declined('invalid_dataset', { dataset }, shown);
    expect(upstream().requests).toHaveLength(0);
  });

  it('is for a chart or an indicator that does not exist', async () => {
    await declined('dataset_not_found', { dataset: 'no-such-chart' }, 'no-such-chart');
    await declined('dataset_not_found', { dataset: '99999999' }, 'indicator:99999999');
  });

  it('is for a dimension, a choice or a combination the chart does not have', async () => {
    const dataset = 'electricity-mix';
    await declined('unknown_view', { dataset: `${dataset}?source=peat` }, 'has no choice peat');
    await declined('unknown_view', { dataset: `${dataset}?fuel=gas` }, 'has no dimension fuel');
    const coal = SOLAR.replace('solar', 'coal');
    await declined('unknown_view', { dataset: coal }, 'does not publish the combination');
    const single = { dataset: 'maternal-mortality?source=who' };
    await declined('unknown_view', single, 'does not take source');
  });

  it('is for too many requests, with the wait', async () => {
    upstream().on(metadataPath('maternal-mortality'), status(429, { 'retry-after': '20' }));
    await declined('rate_limited', { dataset: 'maternal-mortality' }, 'Retry after 20 seconds.');
  });

  it('is for a detail there is not, before any request', async () => {
    const input = { dataset: 'maternal-mortality', detail: 'everything' };
    const { error } = await refusal(describeDatasetTool, input);
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(upstream().requests).toHaveLength(0);
  });
});
