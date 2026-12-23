/**
 * @fileoverview Tests for every error globalstats_rank_entities declares: its code, its reason, how
 * to recover, and that the message carries what the recovery refers to on both surfaces.
 * @module tests/mcp-server/tools/definitions/rank-entities-errors.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { rankEntitiesTool } from '@/mcp-server/tools/definitions/rank-entities.tool.js';
import { refusal, serveChart, type ToolInput, withOwid } from '../../../helpers/dataset-tool.js';
import { readRanking } from '../../../helpers/expected-ranking.js';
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
import { COWS, serveCows } from '../../../helpers/small-chart.js';
import { failOnUnhandledRejections } from '../../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

const LIFE = 'life-expectancy';
const MATERNAL = 'maternal-mortality';
const DAILY = 'daily-covid-cases-deaths-7-day-ra';
const POPULATION = 'population-with-un-projections';
const VS_GDP = 'life-expectancy-vs-gdp-per-capita';

/** Every declared reason, with its code and the way out of it. */
const DECLARED = {
  change_from_required: [
    JsonRpcErrorCode.ValidationError,
    'Pass change_from with the earlier time to measure from, or set rank_by to value.',
  ],
  column_not_numeric: [
    JsonRpcErrorCode.ValidationError,
    'Choose a numeric column, or read the categories with globalstats_get_data. A category that only labels each entity, such as its region, needs a column with values beside it in columns.',
  ],
  column_required: [
    JsonRpcErrorCode.ValidationError,
    'Pass one of the column names in this message as column.',
  ],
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
  unknown_region: [
    JsonRpcErrorCode.NotFound,
    'Use a region name suggested in this message, such as Africa, European Union (27) or High-income countries. For a group that is not a listed region, such as the G7, leave within out and name its members in entities: positions gives the value and rank of each.',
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
  const { error, text } = await refusal(rankEntitiesTool, input);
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
  const reasons = (rankEntitiesTool.errors ?? []).map(({ reason }) => reason as string);
  expect(reasons.sort()).toEqual(Object.keys(DECLARED).sort());
});

describe('the dataset', () => {
  it('invalid_dataset is for what is no chart or indicator', async () => {
    await declined('invalid_dataset', { dataset: 'cows per person' }, [
      '"cows per person" is not a chart slug',
    ]);
    expect(upstream().requests).toHaveLength(0);
  });

  it('dataset_not_found is for a chart or an indicator that does not exist', async () => {
    await declined('dataset_not_found', { dataset: 'no-such-chart' }, ['no-such-chart']);
    await declined('dataset_not_found', { dataset: '99999999' }, ['indicator:99999999']);
  });

  it('view_required lists each unset dimension with its choices', async () => {
    await declined('view_required', { dataset: 'electricity-mix?source=solar' }, [
      ...['metric', 'share_of_generation (Share of generation)', 'frequency', 'annual (Annual)'],
    ]);
  });

  it('unknown_view is for a choice the chart does not have', async () => {
    const view = 'frequency=annual&metric=share_of_generation&source=peat';
    await declined('unknown_view', { dataset: `electricity-mix?${view}` }, ['source', 'peat']);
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

  it('rate_limited says how long to wait', async () => {
    upstream().on(csvPath(LIFE), status(429, { 'retry-after': '20' }));
    const data = await declined('rate_limited', { dataset: LIFE }, ['20 seconds']);
    expect(data).toMatchObject({ retryAfter: 20, retryable: true });
  });
});

describe('the column', () => {
  it('unknown_column lists the columns there are', async () => {
    serveChart(upstream(), VS_GDP);
    const input = { column: 'GDP per capita', dataset: VS_GDP };
    const data = await declined('unknown_column', input, [
      'GDP per capita',
      'life_expectancy_0, gdp_per_capita, population_historical, owid_region',
    ]);
    expect(data).toMatchObject({ unknown: ['GDP per capita'] });
  });

  it('column_required lists the numeric ones with their titles, and no label', async () => {
    serveChart(upstream(), VS_GDP);
    const data = await declined('column_required', { dataset: VS_GDP }, [
      `${VS_GDP} has several numeric columns: life_expectancy_0 (Life expectancy), gdp_per_capita (GDP per capita), population_historical (Population).`,
    ]);
    expect(data.columns).toEqual(['life_expectancy_0', 'gdp_per_capita', 'population_historical']);

    // Following the message works.
    const ranking = await readRanking({ column: 'population_historical', dataset: VS_GDP });
    expect(ranking.rankedCount).toBeGreaterThan(0);
  });

  it('column_required is for several observed ones, or several projected and none observed', async () => {
    const columns = { cows__projected: {}, goats__projected: {} };
    serveCows(upstream(), ['Chad,TCD,2050,1,2'], { columns });
    await declined('column_required', { dataset: COWS }, [
      'cows__projected (Title of cows__projected, projected)',
      'goats__projected (Title of goats__projected, projected)',
    ]);
    serveChart(upstream(), POPULATION);
    expect((await readRanking({ dataset: POPULATION })).column).toMatch(/estimates$/);
  });

  it('column_not_numeric is for a text column, and names the numeric ones', async () => {
    const input = { column: 'owid_region', dataset: MATERNAL };
    const data = await declined('column_not_numeric', input, [
      `The column owid_region of ${MATERNAL} holds text, which has no order to rank by.`,
      'Its numeric columns: mmr (',
    ]);
    expect(data).toMatchObject({ column: 'owid_region', columns: ['mmr'], dataset: MATERNAL });
  });

  it('column_not_numeric is for a dataset with nothing but text, though a value looks like a number', async () => {
    serveCows(upstream(), ['Chad,TCD,2020,3', 'Peru,PER,2020,Free'], {
      columns: { regime: { type: 'Ordinal', unit: '' } },
    });
    for (const column of [undefined, 'regime']) {
      const data = await declined('column_not_numeric', { column, dataset: COWS }, [
        ...['holds text', 'The dataset has no numeric column.'],
      ]);
      expect(data.columns).toEqual([]);
    }
  });
});

describe('invalid_time', () => {
  it.each([
    ['finer than the dataset', MATERNAL, { time: '2020-03' }, '"2020-03" is finer', '2020'],
    ['finer, as a start', MATERNAL, { change_from: '2000-Q1' }, '"2000-Q1" is finer', '2020'],
    ['not on the calendar', DAILY, { time: '2021-02-29' }, '"2021-02-29" is not on', '2021-02-13'],
    [
      ...(['a start that is not on the calendar', DAILY] as const),
      ...([{ change_from: '2021-13' }, '"2021-13"', '2021-02-13'] as const),
    ],
    [
      ...(['a start at the time ranked at', MATERNAL] as const),
      { change_from: '2010', time: '2010' },
      ...(['change_from "2010" is not before "2010", the time ranked at.', '2020'] as const),
    ],
    [
      ...(['a start after it', MATERNAL] as const),
      { change_from: '2017', time: '2010' },
      ...(['change_from "2017" is not before "2010"', '2020'] as const),
    ],
    [
      ...(['a start after the time that was picked', MATERNAL] as const),
      ...([{ change_from: '2024' }, 'change_from "2024" is not before "2020"', '2020'] as const),
    ],
    [
      ...(['a longer period that begins after it', DAILY] as const),
      { change_from: '2021-02', time: '2020-01-09' },
      ...(['change_from "2021-02" is not before "2020-01-09"', '2021-02-13'] as const),
    ],
    [
      ...(['a longer period that begins with it', DAILY] as const),
      { change_from: '2021-W06', time: '2021-02-08' },
      ...(['change_from "2021-W06" is not before "2021-02-08"', '2021-02-13'] as const),
    ],
  ])('is for a time that is %s', async (_, dataset, times, shown, example) => {
    serveChart(upstream(), DAILY);
    const column = dataset === DAILY ? 'Deaths' : undefined;
    const data = await declined('invalid_time', { column, dataset, ...times }, [
      ...[shown, `This dataset writes times like ${example}.`],
    ]);
    expect(data.example).toBe(example);
  });

  it('is not for a longer period with days before the time', async () => {
    serveChart(upstream(), DAILY);
    const input = { change_from: '2021', column: 'Deaths', dataset: DAILY, time: '2021-02-13' };
    expect((await readRanking(input)).changeFrom).toBe('2021-02-12');
  });
});

describe('before anything is downloaded', () => {
  it.each(['change', 'percent_change'])('change_from_required is for %s', async (rankBy) => {
    const input = { dataset: LIFE, rank_by: rankBy };
    const data = await declined('change_from_required', input, [
      `rank_by ${rankBy} needs an earlier time to measure change from, and change_from is not set.`,
    ]);
    expect(data.rankBy).toBe(rankBy);
    // A blank one is not set either.
    await declined('change_from_required', { ...input, change_from: '' }, []);
    expect(upstream().requests).toHaveLength(0);
  });

  it.each([
    ['Afrika', ['"Afrika" is not the full name of a region.', 'Africa']],
    ['Sub-Saharan Africa', ['Sub-Saharan Africa (WB)', 'Sub-Saharan Africa (UN M49)']],
    ['France', ['France is not a region with countries in it.']],
    // Known to be a group, but not which countries are in it.
    [
      'Least developed countries',
      ['"Least developed countries" is not the full name of a region.'],
    ],
    ['Atlantis', ['"Atlantis"', 'South America', 'Low-income countries']],
    ['<b>*Asia*</b>', ['"<b>*Asia*</b>" is not the full name', 'Asia (']],
  ])('unknown_region suggests what %s could have been', async (within, shown) => {
    const data = await declined('unknown_region', { dataset: LIFE, within }, shown);
    expect(data.input).toBe(within);
    expect(data.suggestions).not.toHaveLength(0);
    expect(upstream().requests).toHaveLength(0);
  });

  it('takes every suggested region', async () => {
    const { suggestions } = await declined('unknown_region', { dataset: LIFE, within: 'xyz' }, []);
    for (const within of suggestions as string[]) {
      const ranking = await readRanking({ dataset: LIFE, within });
      expect(ranking.within?.name).toBe(within);
    }
  });
});

describe('a failure without a declared reason', () => {
  it('is not taken for one of the dataset’s', async () => {
    upstream().on(csvPath(LIFE), blockedByEdge);
    const blocked = await refusal(rankEntitiesTool, { dataset: LIFE });
    expect(blocked.error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(blocked.error.data).not.toHaveProperty('reason');
  });

  it('is an unreadable file when a pinned value has a time that makes no sense', async () => {
    const columns = { goats__in_2020: {}, goats__in_2020__original_year: {} };
    serveCows(upstream(), ['Chad,TCD,2018,5,spring'], { columns });
    const { error, text } = await refusal(rankEntitiesTool, { dataset: COWS });
    expect(error.code).toBe(JsonRpcErrorCode.SerializationError);
    expect(error.data).not.toHaveProperty('reason');
    expect(text).toContain('make no sense');
    expect(text).not.toContain('spring');
  });

  it('is a cancellation when the caller went away', async () => {
    const controller = new AbortController();
    upstream()
      .on(metadataPath(LIFE), delayed(5000, jsonFixture('life-expectancy.metadata.json')))
      .on(csvPath(LIFE), delayed(5000, notPublished))
      .on(lookupPath(LIFE), delayed(5000, notFoundPage));
    setTimeout(() => controller.abort(), 1000);
    const { error } = await refusal(rankEntitiesTool, { dataset: LIFE }, controller.signal);
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
