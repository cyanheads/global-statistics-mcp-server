/**
 * @fileoverview Tests for the errors a dataset read can end in, as a caller sees them: the reason,
 * the recovery, and values that can be copied out of `content[]` as well as read from `data`.
 * @module tests/services/owid/dataset-errors.test
 */

import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  callCancelled,
  DATASET_RECOVERY,
  type DatasetErrorReason,
  type DimensionChoices,
  datasetNotFound,
  datasetTooLarge,
  invalidDataset,
  invalidTime,
  noEntitiesMatched,
  notRedistributable,
  rateLimited,
  requestBlocked,
  sourceUnavailable,
  timedOut,
  unknownColumn,
  unknownView,
  viewRequired,
} from '@/services/owid/dataset-errors.js';
import { errorResult } from '../../helpers/error-result.js';

const POVERTY_LINE: DimensionChoices = {
  choices: [{ title: '$3 a day', value: '_300' }, { value: 'relative_50_median' }],
  dimension: 'poverty_line',
  title: 'Poverty line',
};
const FILE = 'https://ourworldindata.org/grapher/daily_deaths.csv?useColumnShortNames=true';

/** Every declared reason, with its code and the recovery it promises. */
const DECLARED: readonly [DatasetErrorReason, McpError, JsonRpcErrorCode, string][] = [
  [
    'invalid_dataset',
    invalidDataset('gdp per capita'),
    JsonRpcErrorCode.ValidationError,
    'Pass the dataset value of a globalstats_search_charts or globalstats_search_indicators hit, a chart URL from ourworldindata.org/grapher, or indicator:<id>.',
  ],
  [
    'dataset_not_found',
    datasetNotFound('no_such_chart'),
    JsonRpcErrorCode.NotFound,
    'Find the current dataset value with globalstats_search_charts, or with globalstats_search_indicators for an indicator.',
  ],
  [
    'view_required',
    viewRequired('poverty', [POVERTY_LINE]),
    JsonRpcErrorCode.ValidationError,
    'Add one of the choices in this message for each unset dimension, as slug?dimension=choice, or take the dataset value from a globalstats_search_charts hit.',
  ],
  [
    'unknown_view',
    unknownView('poverty', [{ kind: 'ignored_parameter', parameter: 'x' }]),
    JsonRpcErrorCode.NotFound,
    'Take the dataset value from a globalstats_search_charts hit, or call globalstats_describe_dataset with the slug alone for its dimensions and choices. A chart with one view takes its slug alone.',
  ],
  [
    'not_redistributable',
    notRedistributable('homicide-rate', 'https://ourworldindata.org/grapher/homicide-rate'),
    JsonRpcErrorCode.Forbidden,
    'Call globalstats_describe_dataset for its definition, its producers and any column that can still be read, or find another dataset with globalstats_search_charts. A person can view a chart at the URL in this message.',
  ],
  [
    'dataset_too_large',
    datasetTooLarge('daily_deaths', FILE, 64 * 1024 * 1024),
    JsonRpcErrorCode.ValidationError,
    'If it has several columns, call globalstats_describe_dataset and read one through its own indicator. Otherwise download the file from the URL in this message.',
  ],
  [
    'unknown_column',
    unknownColumn('life-expectancy', ['gdp'], ['life_expectancy_0']),
    JsonRpcErrorCode.ValidationError,
    "Use one of the column names in this message; globalstats_describe_dataset gives each one's title and unit.",
  ],
  [
    'invalid_time',
    invalidTime({ input: '2020-13', kind: 'impossible_date' }, '2023'),
    JsonRpcErrorCode.ValidationError,
    'Write times the way this message shows, or as a longer period such as a year. A start must not be later than its end.',
  ],
  [
    'no_entities_matched',
    noEntitiesMatched('life-expectancy', [{ input: 'Atlantis', suggestions: [] }]),
    JsonRpcErrorCode.NotFound,
    'Use a name suggested in this message, or call globalstats_describe_dataset with include_entities for the full list.',
  ],
  [
    'rate_limited',
    rateLimited(30),
    JsonRpcErrorCode.RateLimited,
    'Wait for the retry time given here, then repeat the same call.',
  ],
];

describe('declared reasons', () => {
  it('are all covered here', () => {
    expect(DECLARED.map(([reason]) => reason).sort()).toEqual(Object.keys(DATASET_RECOVERY).sort());
  });

  it.each(DECLARED)('%s keeps its code and recovery on both surfaces', async (...entry) => {
    const [reason, error, code, recovery] = entry;
    const result = await errorResult(error);
    expect(result.error.code).toBe(code);
    expect(result.error.data).toMatchObject({ reason, recovery: { hint: recovery } });
    // A placeholder is shown as a code literal, so nothing in it is escaped.
    expect(result.text.replaceAll('`', '')).toContain(recovery);
    expect(result.text).toContain(reason);
  });
});

describe('values a caller sends back', () => {
  it('lists each unset dimension with its choices and titles', async () => {
    const source = { choices: [{ value: 'solar' }], dimension: 'source' };
    const { error, text } = await errorResult(
      viewRequired('electricity-mix', [POVERTY_LINE, source]),
    );
    for (const value of ['poverty_line', '_300', 'relative_50_median'])
      expect(text).toContain(`\`${value}\``);
    expect(text).toContain('electricity-mix');
    expect(text).toContain('solar');
    expect(text).toContain('Poverty line');
    expect(text).toContain('$3 a day');
    expect(error.data).toMatchObject({
      dataset: 'electricity-mix',
      unset: [POVERTY_LINE, source],
    });
  });

  it('says so when the dimensions could not be listed', async () => {
    const { error, text } = await errorResult(viewRequired('electricity-mix', []));
    expect(text).toContain('could not be listed');
    expect(error.data).toMatchObject({ unset: [] });
  });

  it('keeps a value whole when it is part of another one', async () => {
    const { text } = await errorResult(
      viewRequired('electricity_mix', [
        { choices: [{ value: '_mix' }, { value: '_mix_all' }], dimension: 'electricity' },
      ]),
    );
    for (const value of ['electricity_mix', '_mix', '_mix_all'])
      expect(text).toContain(`\`${value}\``);
  });

  it('leaves the titles beside the choices as they are', async () => {
    const choices = [
      { title: 'Wind', value: 'wind' },
      { title: 'Solar and wind', value: 'solar_wind' },
    ];
    const { text } = await errorResult(
      viewRequired('electricity-mix', [
        { choices, dimension: 'source', title: 'Electricity by source' },
      ]),
    );
    expect(text).toContain('source (Electricity by source), one of wind (Wind), ');
    expect(text).toContain('`solar_wind` (Solar and wind)');
  });

  it('reports every problem with a view, each with the valid values', async () => {
    const { error, text } = await errorResult(
      unknownView('poverty', [
        { dimension: 'povertyline', dimensions: ['poverty_line'], kind: 'unknown_dimension' },
        {
          choices: POVERTY_LINE.choices,
          dimension: 'poverty_line',
          kind: 'unknown_choice',
          value: '_301',
        },
        { kind: 'unpublished_combination', view: 'poverty_line=_300&table=income_only' },
        { kind: 'ignored_parameter', parameter: 'no_such' },
      ]),
    );
    for (const value of [
      ...['poverty_line', '_301', '_300', 'relative_50_median'],
      ...['poverty_line=_300&table=income_only', 'no_such'],
    ])
      expect(text).toContain(`\`${value}\``);
    expect(text).toContain('The chart poverty has no dimension povertyline.');
    expect(text).not.toContain('Closest published views:');
    expect(error.data?.problems).toHaveLength(4);
  });

  it('lists closest published views for an unpublished combination in code spans', async () => {
    const closest = [
      'electricity-mix?frequency=annual&metric=net_imports&source=total',
      'electricity-mix?frequency=annual&metric=generation&source=solar',
    ];
    const { error, text } = await errorResult(
      unknownView('electricity-mix', [
        {
          closest,
          kind: 'unpublished_combination',
          view: 'frequency=annual&metric=net_imports&source=solar',
        },
      ]),
    );
    expect(error.message).toContain(`Closest published views: ${closest[0]}, ${closest[1]}.`);
    for (const view of closest) expect(text).toContain(`\`${view}\``);
    expect(text).not.toContain('\\_');
    expect(error.data?.problems).toEqual([
      {
        closest,
        kind: 'unpublished_combination',
        view: 'frequency=annual&metric=net_imports&source=solar',
      },
    ]);
  });

  it('names the unknown columns and every column there is', async () => {
    const columns = ['life_expectancy_0', 'gdp_per_capita', 'x__in_2020__original_year'];
    const { error, text } = await errorResult(unknownColumn('a-b', ['gdp_pc'], columns));
    for (const name of ['gdp_pc', ...columns]) expect(text).toContain(`\`${name}\``);
    expect(error.data).toMatchObject({ columns, dataset: 'a-b', unknown: ['gdp_pc'] });
  });

  it('gives suggestions for each unmatched name', async () => {
    const names = [
      {
        input: 'Micronesia',
        reason: 'unknown',
        suggestions: ['Micronesia (country)', 'Micronesia (UN M49)'],
      },
      { input: 'At_lantis', reason: 'unknown', suggestions: [] },
    ];
    const { error, text } = await errorResult(noEntitiesMatched('life-expectancy', names));
    for (const value of ['Micronesia', 'Micronesia (country)', 'Micronesia (UN M49)', 'At_lantis'])
      expect(text).toContain(`\`${value}\``);
    expect(error.data?.unmatched).toEqual([
      { input: 'Micronesia', suggestions: ['Micronesia (country)', 'Micronesia (UN M49)'] },
      { input: 'At_lantis', suggestions: [] },
    ]);
  });

  it.each([
    [notRedistributable('homicide-rate', FILE), FILE],
    [datasetTooLarge('daily_deaths', FILE, 1), FILE],
    [sourceUnavailable('It failed.', FILE), FILE],
    [datasetNotFound('no_such_chart'), 'no_such_chart'],
    [invalidDataset('GDP_per *capita*'), 'GDP_per *capita*'],
  ])('keeps the underscores of %s', async (error, value) => {
    const result = await errorResult(error);
    expect(result.text).toContain(`\`${value}\``);
    expect(result.error.message).toContain(value);
  });
});

describe('invalidTime', () => {
  it.each([
    [{ input: '2020-13', kind: 'impossible_date' }, ['2020-13']],
    [{ input: '2020-03', kind: 'finer_than_dataset' }, ['2020-03']],
    [{ input: 'last year', kind: 'malformed' }, ['last year']],
    [{ from: '2021', kind: 'reversed', to: '2019' }, ['2021', '2019']],
  ] as const)('shows what was sent and how this dataset writes a time: %j', async (...entry) => {
    const [problem, values] = entry;
    const { error, text } = await errorResult(invalidTime(problem, '2009-W40'));
    for (const value of [...values, '2009-W40']) expect(text).toContain(`\`${value}\``);
    expect(error.data).toMatchObject({ example: '2009-W40', problem });
  });

  it('words each problem differently', () => {
    const messages = (['impossible_date', 'finer_than_dataset', 'malformed'] as const).map(
      (kind) => invalidTime({ input: '2020-03', kind }, '2023').message,
    );
    expect(new Set(messages).size).toBe(3);
  });
});

describe('datasetTooLarge', () => {
  it('states the limit in megabytes', () => {
    const { message } = datasetTooLarge('daily_deaths', FILE, 64 * 1024 * 1024);
    expect(message).toContain('64 MB');
  });
});

describe('rateLimited', () => {
  it("passes on the upstream's wait", async () => {
    const { error, text } = await errorResult(rateLimited(30));
    expect(text).toContain('30 seconds');
    expect(error.data).toMatchObject({ retryable: true, retryAfter: 30 });
  });

  it('suggests a wait in words only when the upstream gave none', async () => {
    const { error, text } = await errorResult(rateLimited());
    expect(text).toContain('60 seconds');
    expect(error.data).toMatchObject({ retryable: true });
    expect(error.data).not.toHaveProperty('retryAfter');
  });
});

describe('failures of the source', () => {
  it('can be retried unless it says otherwise', async () => {
    const plain = await errorResult(sourceUnavailable('It failed.', FILE));
    expect(plain.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: true, url: FILE },
    });
    const final = await errorResult(
      sourceUnavailable('It failed.', FILE, { retryAfterSeconds: 5, retryable: false }),
    );
    expect(final.error.data).toEqual({ retryAfter: 5, retryable: false, url: FILE });
  });

  it('does not call a blocked request a restriction on the data', () => {
    const error = requestBlocked(FILE);
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({ retryable: false, url: FILE });
    expect(error.data).not.toHaveProperty('reason');
  });

  it('keeps the original failure out of what the caller sees', async () => {
    const cause = new Error('ECONNRESET at 10.0.0.1');
    for (const error of [
      sourceUnavailable('It failed.', FILE, { cause }),
      rateLimited(1, cause),
      timedOut(45, cause),
      callCancelled(cause),
    ]) {
      const result = await errorResult(error);
      expect(JSON.stringify(result)).not.toContain('ECONNRESET');
      expect(error.cause).toBe(cause);
    }
  });

  it('tells a timeout from a cancellation', () => {
    expect(timedOut(45)).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { retryable: true },
    });
    expect(timedOut(45).message).toContain('45 seconds');
    expect(callCancelled().code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
