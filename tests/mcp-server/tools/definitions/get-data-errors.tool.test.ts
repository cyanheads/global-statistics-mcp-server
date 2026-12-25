/**
 * @fileoverview Tests for every error globalstats_get_data declares: its code, its reason, how to
 * recover, and that the message carries what the recovery refers to on both surfaces.
 * @module tests/mcp-server/tools/definitions/get-data-errors.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { getDataTool } from '@/mcp-server/tools/definitions/get-data.tool.js';
import {
  answer,
  refusal,
  serveChart,
  type ToolInput,
  withOwid,
} from '../../../helpers/dataset-tool.js';
import { csv, status } from '../../../helpers/fake-upstream.js';
import { readText } from '../../../helpers/markdown-reader.js';
import {
  blockedByEdge,
  csvPath,
  delayed,
  jsonFixture,
  lookupPath,
  metadataPath,
  notFoundPage,
  notPublished,
} from '../../../helpers/owid-site.js';
import { failOnUnhandledRejections } from '../../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

const LIFE = 'life-expectancy';
const VS_GDP = 'life-expectancy-vs-gdp-per-capita';
const DAILY = 'daily-covid-cases-deaths-7-day-ra';

/** Every declared reason that staging has no part in, with its code and the way out of it. */
const DECLARED = {
  dataset_not_found: [
    JsonRpcErrorCode.NotFound,
    'Find the current dataset value with globalstats_search_charts, or with globalstats_search_indicators for an indicator.',
  ],
  dataset_too_large: [
    JsonRpcErrorCode.ValidationError,
    'If it has several columns, call globalstats_describe_dataset and read one through its own indicator. Otherwise download the file from the URL in this message.',
  ],
  invalid_dataset: [
    JsonRpcErrorCode.ValidationError,
    'Pass the dataset value of a globalstats_search_charts or globalstats_search_indicators hit, a chart URL from ourworldindata.org/grapher, or indicator:<id>.',
  ],
  invalid_time: [
    JsonRpcErrorCode.ValidationError,
    'Write times the way this message shows, or as a longer period such as a year. A start must not be later than its end.',
  ],
  no_entities_matched: [
    JsonRpcErrorCode.NotFound,
    'Use a name suggested in this message, or call globalstats_describe_dataset with include_entities for the full list.',
  ],
  not_redistributable: [
    JsonRpcErrorCode.Forbidden,
    'Call globalstats_describe_dataset for its definition, its producers and any column that can still be read, or find another dataset with globalstats_search_charts. A person can view a chart at the URL in this message.',
  ],
  rate_limited: [
    JsonRpcErrorCode.RateLimited,
    'Wait for the retry time given here, then repeat the same call.',
  ],
  unknown_column: [
    JsonRpcErrorCode.ValidationError,
    "Use one of the column names in this message; globalstats_describe_dataset gives each one's title and unit.",
  ],
  unknown_view: [
    JsonRpcErrorCode.NotFound,
    'Take the dataset value from a globalstats_search_charts hit, or call globalstats_describe_dataset with the slug alone for its dimensions and choices. A chart with one view takes its slug alone.',
  ],
  view_required: [
    JsonRpcErrorCode.ValidationError,
    'Add one of the choices in this message for each unset dimension, as slug?dimension=choice, or take the dataset value from a globalstats_search_charts hit.',
  ],
} as const;

/**
 * Runs a call that must fail for a declared reason, and gives its `data` once the message is known
 * to hold each of `shown` on both surfaces.
 */
async function declined(
  reason: keyof typeof DECLARED,
  input: ToolInput,
  shown: readonly string[],
): Promise<Record<string, unknown>> {
  const { error, text } = await refusal(getDataTool, input);
  const [code, hint] = DECLARED[reason];
  expect(error).toMatchObject({ code, data: { reason, recovery: { hint } } });
  for (const part of shown) {
    expect(error.message).toContain(part);
    expect(readText(text)).toContain(part);
  }
  expect(readText(text)).toContain(`Recovery: ${hint}`);
  return error.data ?? {};
}

it('has a test for every reason it declares', () => {
  const staging = ['stage_budget_exceeded', 'staging_failed'];
  const reasons = (getDataTool.errors ?? []).map(({ reason }) => reason as string);
  expect(reasons.filter((reason) => !staging.includes(reason)).sort()).toEqual(
    Object.keys(DECLARED).sort(),
  );
});

describe('invalid_dataset', () => {
  it.each([
    ['free text', 'life expectancy in France', '"life expectancy in France" is not a chart slug'],
    [
      'another host',
      'https://example.com/grapher/life-expectancy',
      'Only links to ourworldindata.org',
    ],
    ['an explorer', 'https://ourworldindata.org/explorers/energy', 'An explorer page'],
    ['a broken URL', 'https://', '"https://" is not a chart slug'],
    ['an indicator that is not a number', 'indicator:gdp', 'An indicator ID is a whole number'],
    [
      'two choices for one dimension',
      'poverty?poverty_line=_300&poverty_line=_420',
      'two different',
    ],
    ['nothing', '', '"" is not a chart slug'],
  ])('is for %s', async (_, dataset, shown) => {
    await declined('invalid_dataset', { dataset }, [shown]);
    expect(upstream().requests).toHaveLength(0);
  });
});

it('dataset_not_found is for a chart or an indicator that does not exist', async () => {
  await declined('dataset_not_found', { dataset: 'no-such-chart' }, ['no-such-chart']);
  await declined('dataset_not_found', { dataset: '99999999' }, ['indicator:99999999']);
});

it('view_required lists each unset dimension with its published choices and their titles', async () => {
  const dataset = 'electricity-mix?source=solar';
  const data = await declined('view_required', { dataset }, [
    ...['metric', 'share_of_generation (Share of generation)', 'generation (Generation)'],
    ...['frequency', 'annual (Annual)', 'monthly (Monthly)'],
  ]);
  const unset = data.unset as { choices: unknown[]; dimension: string }[];
  expect(unset.map(({ choices, dimension }) => [dimension, choices.length])).toEqual([
    ['metric', 3],
    ['frequency', 2],
  ]);

  const bareData = await declined('view_required', { dataset: 'electricity-mix' }, [
    ...['metric', 'by_source', 'share_of_generation (Share of generation)'],
    ...['frequency', 'annual (Annual)', 'monthly (Monthly)'],
  ]);
  const bareUnset = bareData.unset as { choices: unknown[]; dimension: string }[];
  expect(bareUnset.map(({ choices, dimension }) => [dimension, choices.length])).toEqual([
    ['source', 14],
    ['metric', 10],
    ['frequency', 2],
  ]);
});

it('unknown_view is for a dimension, a choice or a combination the chart does not have', async () => {
  const view = 'frequency=annual&metric=share_of_generation';
  await declined('unknown_view', { dataset: `electricity-mix?${view}&source=peat` }, [
    ...['source', 'peat', 'solar_and_wind'],
  ]);
  await declined('unknown_view', { dataset: `electricity-mix?${view}&source=solar&fuel=gas` }, [
    ...['fuel', 'source, metric, frequency'],
  ]);
  await declined('unknown_view', { dataset: `electricity-mix?${view}&source=coal` }, [
    'does not publish the combination',
  ]);
});

it('not_redistributable gives the page where the chart can be seen', async () => {
  await declined('not_redistributable', { dataset: 'homicide-rate' }, [
    'https://ourworldindata.org/grapher/homicide-rate',
  ]);
});

it('dataset_too_large gives the file to download', async () => {
  upstream().on(csvPath(LIFE), csv([new Uint8Array(64 * 1024 * 1024 + 1)]));
  await declined('dataset_too_large', { dataset: LIFE }, [
    '64 MB',
    'https://ourworldindata.org/grapher/life-expectancy.csv',
  ]);
});

it('unknown_column lists the columns there are, labels included', async () => {
  serveChart(upstream(), VS_GDP);
  const columns = ['life_expectancy_0', 'Life expectancy', 'gdp'];
  const data = await declined('unknown_column', { columns, dataset: VS_GDP }, [
    'Life expectancy, gdp',
    'life_expectancy_0, gdp_per_capita, population_historical, owid_region',
  ]);
  expect(data).toMatchObject({
    columns: ['life_expectancy_0', 'gdp_per_capita', 'population_historical', 'owid_region'],
    unknown: ['Life expectancy', 'gdp'],
  });
});

describe('invalid_time', () => {
  it.each([
    ['finer than the dataset', LIFE, { from: '2020-03' }, '"2020-03" is finer', '2023'],
    ['not on the calendar', DAILY, { to: '2021-02-29' }, '"2021-02-29" is not on', '2021-02-13'],
    ['a week that year does not have', DAILY, { from: '2021-W53' }, '"2021-W53"', '2021-02-13'],
    ['month 13', DAILY, { from: '2021-13' }, '"2021-13"', '2021-02-13'],
    ['reversed', LIFE, { from: '2001', to: '2000' }, '"2001" is later than the end "2000"', '2023'],
    [
      ...(['reversed in two spellings', DAILY] as const),
      { from: '2021-02', to: '2021-01-31' },
      ...(['"2021-02" is later than the end "2021-01-31"', '2021-02-13'] as const),
    ],
  ])('is for a time that is %s', async (_, dataset, range, shown, example) => {
    serveChart(upstream(), DAILY);
    const data = await declined('invalid_time', { dataset, ...range }, [
      shown,
      `writes times like ${example}`,
    ]);
    expect(data.example).toBe(example);
  });

  it('is not for an end that covers the start', async () => {
    serveChart(upstream(), DAILY);
    const { result } = await answer<{ totalCount: number }>(getDataTool, {
      dataset: DAILY,
      from: '2021-02-13',
      to: '2021',
    });
    expect(result.totalCount).toBe(2);
  });
});

it('no_entities_matched suggests a name for each that has one', async () => {
  const input = { dataset: LIFE, entities: ['Frnace', 'Wrld', 'Atlantis'] };
  const data = await declined('no_entities_matched', input, [
    '"Frnace": did you mean "France"?',
    '"Wrld": did you mean "World"?',
    '"Atlantis": nothing similar.',
  ]);
  expect(data).toMatchObject({
    dataset: LIFE,
    unmatched: [
      { input: 'Frnace', suggestions: ['France'] },
      { input: 'Wrld', suggestions: ['World'] },
      { input: 'Atlantis', suggestions: [] },
    ],
  });
});

it('rate_limited says how long to wait', async () => {
  upstream().on(csvPath(LIFE), status(429, { 'retry-after': '20' }));
  const data = await declined('rate_limited', { dataset: LIFE }, ['20 seconds']);
  expect(data).toMatchObject({ retryAfter: 20, retryable: true });
});

describe('a failure without a declared reason', () => {
  it('is not taken for one of the dataset’s', async () => {
    upstream().on(csvPath(LIFE), blockedByEdge);
    const blocked = await refusal(getDataTool, { dataset: LIFE });
    expect(blocked.error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(blocked.error.data).not.toHaveProperty('reason');

    upstream().on(csvPath(LIFE), status(503, {}, 'secret'));
    const down = await refusal(getDataTool, { dataset: LIFE });
    expect(down.error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(down.text).not.toContain('secret');
  });

  it('is a cancellation when the caller went away', async () => {
    const controller = new AbortController();
    upstream()
      .on(metadataPath(LIFE), delayed(5000, jsonFixture('life-expectancy.metadata.json')))
      .on(csvPath(LIFE), delayed(5000, notPublished))
      .on(lookupPath(LIFE), delayed(5000, notFoundPage));
    setTimeout(() => controller.abort(), 1000);
    const { error } = await refusal(getDataTool, { dataset: LIFE }, controller.signal);
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
