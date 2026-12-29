/**
 * @fileoverview Tests for the indicator search as a caller sees it: both surfaces of the result,
 * every notice, and its errors.
 * @module tests/mcp-server/tools/definitions/search-indicators.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchIndicatorsTool } from '@/mcp-server/tools/definitions/search-indicators.tool.js';
import { OwidClient } from '@/services/owid/owid-client.js';
import {
  type IndicatorHit,
  type IndicatorRelease,
  initSearchService,
} from '@/services/owid/search-service.js';
import type { ErrorResult } from '../../../helpers/error-result.js';
import { FakeUpstream, json, type Reply, status } from '../../../helpers/fake-upstream.js';
import { readSections, readText, textOf } from '../../../helpers/markdown-reader.js';
import { fixtureJson, jsonFixture } from '../../../helpers/owid-site.js';
import { done, failOnUnhandledRejections } from '../../../helpers/virtual-time.js';

const PATH = '/indicators';

/** What `structuredContent` holds when the search succeeds. */
interface Found {
  cap: number;
  indicators: IndicatorHit[];
  notice?: string;
  shown: number;
  truncated: boolean;
}

let upstream: FakeUpstream;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12) });
  upstream = new FakeUpstream().install();
  upstream.on(PATH, jsonFixture('indicator-search.json'));
  initSearchService(new OwidClient({ version: '1.2.3' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

failOnUnhandledRejections();

async function run(input: object) {
  // Some inputs here are invalid on purpose.
  const result = await done(runToolContract(searchIndicatorsTool, input as { query: string }));
  // As a client receives it, where a field that is undefined is absent.
  return { ...JSON.parse(JSON.stringify(result)), text: textOf(result.content) };
}

/** Runs a search that must succeed. */
async function find(input: object = {}): Promise<{ found: Found; text: string }> {
  const { isError, structuredContent, text } = await run({ query: 'child mortality', ...input });
  expect(isError, text).toBeFalsy();
  return { found: structuredContent as unknown as Found, text };
}

/** Runs a search that must fail. */
async function refuse(input: object): Promise<ErrorResult> {
  const { isError, structuredContent, text } = await run(input);
  expect(isError).toBe(true);
  return { ...(structuredContent as Pick<ErrorResult, 'error'>), text };
}

/** The notice, once it is known to be on both surfaces. */
function noticeOf({ found, text }: { found: Found; text: string }): string | undefined {
  if (found.notice === undefined) expect(text).not.toMatch(/^>/m);
  else expect(readText(text)).toContain(`> ${found.notice}`);
  return found.notice;
}

/** So many hits, the best with the given score. */
const hits = (count: number, score = 0.9): Reply =>
  json({
    results: Array.from({ length: count }, (_, index) => ({
      indicator_id: index + 1,
      score: score - index / 1000,
      title: `Indicator ${index + 1}`,
    })),
  });

const LABELS: Readonly<Record<Exclude<keyof IndicatorHit, 'dataset'>, string>> = {
  catalogPath: 'Catalog path',
  chartCount: 'Charts',
  description: 'Description',
  otherReleases: 'Other releases',
  popularity: 'Popularity',
  score: 'Score',
  title: 'Title',
};

function formatExpectedReleases(releases: readonly IndicatorRelease[]): string {
  return releases
    .map(({ dataset, release, title }) =>
      title === undefined ? `${dataset} (${release})` : `${dataset} (${release} — ${title})`,
    )
    .join('; ');
}

/** Every field of every hit is in its own section of the text, and nothing else is. */
function expectSameHits(indicators: readonly IndicatorHit[], text: string): void {
  const sections = readSections(text.split('\n\n\n')[0] ?? '');
  expect(sections.map(({ heading }) => heading)).toEqual(
    indicators.map(({ dataset }) => `Dataset ${dataset}`),
  );
  for (const [index, { dataset: _, ...fields }] of indicators.entries()) {
    const expected = Object.entries(fields).map(([name, value]) => [
      LABELS[name as keyof typeof LABELS],
      name === 'otherReleases'
        ? formatExpectedReleases(value as readonly IndicatorRelease[])
        : String(value),
    ]);
    expect(sections[index]?.fields).toEqual(Object.fromEntries(expected));
  }
}

describe('a page of indicators', () => {
  it('is complete on both surfaces', async () => {
    const result = await find({ limit: 10 });
    const { found, text } = result;
    expect(found).toMatchObject({ cap: 10, shown: 3, truncated: false });
    expect(found.indicators).toHaveLength(3);
    expect(found.indicators[1]).toEqual({
      catalogPath:
        'grapher/un/2024-07-12/un_wpp/mortality_rate#mortality_rate__sex_all__age_0_4__variant_estimates',
      chartCount: 4,
      dataset: 'indicator:950974',
      description: 'Share of children who die before reaching the age of 5.',
      popularity: 0.66467,
      score: 0.8961844444274902,
      title: 'Child mortality rate - Sex: all - Variant: estimates',
    });
    expect(found.indicators[0]).not.toHaveProperty('description');
    expectSameHits(found.indicators, text);
    expect(text).toContain('**Limit reached:** false');
    expect(text).toContain('**Shown:** 3');
    expect(text).toContain('**Limit:** 10');
    expect(noticeOf(result)).toBeUndefined();
  });

  it('keeps Markdown in the upstream’s text as text', async () => {
    const answer = fixtureJson('indicator-search.json');
    Object.assign(answer.results[0], {
      catalog_path: 'grapher/a_b/`c`#d*e*',
      description: '- *Share* of [children](https://example.com)\n- <b>under</b> 5',
      title: '`mortality` __rate__ | *full*',
    });
    upstream.on(PATH, json(answer));
    const { found, text } = await find();
    expect(found.indicators[0]).toMatchObject({
      catalogPath: 'grapher/a_b/`c`#d*e*',
      description: '- *Share* of [children](https://example.com)\n- <b>under</b> 5',
      title: '`mortality` __rate__ | *full*',
    });
    expectSameHits(found.indicators, text);
    expect(text).not.toMatch(/(?<!\\)<b>/);
  });

  it('shows a hit with only an ID', async () => {
    upstream.on(PATH, json({ results: [{ indicator_id: 7 }] }));
    const result = await find();
    expect(result.found.indicators).toEqual([{ dataset: 'indicator:7' }]);
    expectSameHits(result.found.indicators, result.text);
    // Without a score there is nothing to say of how close it is.
    expect(noticeOf(result)).toBeUndefined();
  });

  it('that is empty says so on both surfaces', async () => {
    upstream.on(PATH, json({ results: [] }));
    const result = await find();
    expect(result.found).toMatchObject({ cap: 10, indicators: [], shown: 0, truncated: false });
    expect(result.text).toContain('No indicators.');
    expect(noticeOf(result)).toContain('globalstats_search_charts');
  });

  it('formats otherReleases both with and without an optional title', () => {
    const output = {
      indicators: [
        {
          dataset: 'indicator:10',
          otherReleases: [
            { dataset: 'indicator:11', release: '2025-01-01', title: 'With *title*' },
            { dataset: 'indicator:12', release: '2024-01-01' },
          ],
          title: 'Main',
        },
      ],
    };
    const text = textOf(searchIndicatorsTool.format!(output));
    expectSameHits(output.indicators, text);
  });
});

describe('the limit', () => {
  it('is 10 unless given, while always requesting 100 raw hits upstream', async () => {
    upstream.on(PATH, hits(12));
    const first = await find();
    const second = await find({ limit: 3 });
    expect(first.found).toMatchObject({ cap: 10, shown: 10, truncated: true });
    expect(second.found).toMatchObject({ cap: 3, shown: 3, truncated: true });
    expect(upstream.requests.map(({ url }) => url.searchParams.get('limit'))).toEqual([
      '100',
      '100',
    ]);
  });

  it('is not truncated when all series fit and fewer than 100 raw hits came back', async () => {
    const result = await find({ limit: 3 });
    expect(result.found).toMatchObject({ cap: 3, shown: 3, truncated: false });
    expect(result.text).toContain('**Limit reached:** false');
    expect(noticeOf(result)).toBeUndefined();
  });

  it('when more series exist than limit marks truncated and counts matching series without exact-title guidance', async () => {
    upstream.on(PATH, hits(8));
    const result = await find({ limit: 3 });
    expect(result.found).toMatchObject({ cap: 3, shown: 3, truncated: true });
    expect(result.text).toContain('**Limit reached:** true');
    expect(noticeOf(result)).toBe('Showing 3 of 8 matching series. Raise limit to see the rest.');
    expect(noticeOf(result)).not.toContain('exact title');
  });

  it('when reached at 100 says to refine the query and search by exact title, and offers no next page', async () => {
    upstream.on(PATH, hits(100));
    const result = await find({ limit: 100 });
    expect(upstream.requests).toHaveLength(1);
    expect(result.found).toMatchObject({ cap: 100, shown: 100, truncated: true });
    expect(noticeOf(result)).toBe(
      "100 is the most one search returns, and there is no next page. Use a more specific query to find others. Search by an indicator's exact title to check for newer or charted releases outside the top 100 matches.",
    );
    expect(result.found).not.toHaveProperty('nextPage');
  });

  it('over 100 is served at 100, and says both numbers', async () => {
    upstream.on(PATH, hits(40));
    const result = await find({ limit: 250 });
    expect(upstream.requests[0]?.url.searchParams.get('limit')).toBe('100');
    expect(result.found).toMatchObject({ cap: 100, shown: 40, truncated: false });
    expect(noticeOf(result)).toContain('250');
    expect(noticeOf(result)).toContain('100');
  });
});

describe('a weak match', () => {
  it('is announced with its score', async () => {
    upstream.on(PATH, jsonFixture('indicator-search-unrelated.json'));
    expect(noticeOf(await find({ query: 'xyzzy plugh' }))).toBe(
      'The best match scores 0.72. Text unrelated to any indicator scores about this much, so check the titles before using one.',
    );
  });

  it.each([
    [0.7499, true],
    [0.75, false],
    [0.83, false],
  ])('of %s at best: %s', async (score, isWeak) => {
    upstream.on(PATH, hits(2, score));
    expect(noticeOf(await find()) !== undefined).toBe(isWeak);
  });

  it('is not announced for a later hit when the best is close', async () => {
    upstream.on(
      PATH,
      json({
        results: [
          { indicator_id: 1, score: 0.9 },
          { indicator_id: 2, score: 0.6 },
          { indicator_id: 3 },
        ],
      }),
    );
    expect(noticeOf(await find())).toBeUndefined();
  });
});

describe('an error', () => {
  it.each([[{}], [{ query: '' }], [{ query: ' \n' }], [{ limit: 0, query: 'x' }]])(
    'refuses %j before any request',
    async (input) => {
      const { error } = await refuse(input);
      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(upstream.requests).toHaveLength(0);
    },
  );

  it('for too many requests says how long to wait', async () => {
    upstream.on(PATH, status(429, { 'retry-after': '20' }));
    const { error, text } = await refuse({ query: 'x' });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: {
        reason: 'rate_limited',
        recovery: { hint: 'Wait for the retry time given here, then repeat the same call.' },
        retryAfter: 20,
      },
    });
    expect(text).toContain('20 seconds');
    expect(text).toContain('Recovery: Wait for the retry time');
  });

  it('for a failing upstream has no declared reason', async () => {
    upstream.on(PATH, status(503, {}, 'secret'));
    const { error, text } = await refuse({ query: 'x' });
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(text).not.toContain('secret');
  });
});

describe('release deduplication', () => {
  it('collapses releases of one series, leading with the newest release and listing older ones on both surfaces', async () => {
    upstream.on(
      PATH,
      json({
        results: [
          {
            catalog_path:
              'grapher/core_econ/2019-03-07/te_3_2_gdp/te_3_2_gdp#gdp_per_capita__dollarppp',
            indicator_id: 1229239,
            n_charts: 2,
            popularity: 0.494068,
            score: 0.9928995966911316,
            title: 'GDP per capita ($PPP)',
          },
          {
            catalog_path: 'grapher/worldbank_wdi/2024-05-20/wdi/wdi#ny_gdp_pcap_pp_cd',
            indicator_id: 905520,
            n_charts: 0,
            score: 0.971636176109314,
            title: 'GDP per capita, PPP (current international $)',
          },
          {
            catalog_path: 'grapher/worldbank_wdi/2025-01-24/wdi/wdi#ny_gdp_pcap_pp_cd',
            indicator_id: 1008369,
            n_charts: 0,
            score: 0.971636176109314,
            title: 'GDP per capita, PPP (current international $)',
          },
          {
            catalog_path: 'grapher/worldbank_wdi/2025-09-08/wdi/wdi#ny_gdp_pcap_pp_cd',
            indicator_id: 1107058,
            n_charts: 0,
            score: 0.971636176109314,
            title: 'GDP per capita, PPP (current international $)',
          },
          {
            catalog_path: 'grapher/worldbank_wdi/2026-01-29/wdi/wdi#ny_gdp_pcap_pp_cd',
            indicator_id: 1144913,
            n_charts: 0,
            score: 0.971636176109314,
            title: 'GDP per capita, PPP (current international $)',
          },
          {
            catalog_path: 'grapher/worldbank_wdi/2026-02-27/wdi/wdi#ny_gdp_pcap_pp_cd',
            indicator_id: 1204825,
            n_charts: 0,
            score: 0.971636176109314,
            title: 'GDP per capita, PPP (current international $)',
          },
          {
            catalog_path: 'grapher/worldbank_wdi/2026-07-27/wdi/wdi#ny_gdp_pcap_pp_cd',
            indicator_id: 1294303,
            n_charts: 0,
            score: 0.971636176109314,
            title: 'GDP per capita, PPP (current international $)',
          },
        ],
      }),
    );

    const { found, text } = await find({ limit: 10, query: 'GDP per capita PPP' });
    expect(upstream.requests).toHaveLength(1);
    expect(upstream.requests[0]?.url.searchParams.get('limit')).toBe('100');
    expect(found).toMatchObject({ cap: 10, shown: 2, truncated: false });
    expect(found.indicators.map(({ dataset }) => dataset)).toEqual([
      'indicator:1229239',
      'indicator:1294303',
    ]);
    expect(found.indicators[0]).not.toHaveProperty('otherReleases');
    expect(found.indicators[1]).toMatchObject({
      catalogPath: 'grapher/worldbank_wdi/2026-07-27/wdi/wdi#ny_gdp_pcap_pp_cd',
      dataset: 'indicator:1294303',
      otherReleases: [
        {
          dataset: 'indicator:1204825',
          release: '2026-02-27',
          title: 'GDP per capita, PPP (current international $)',
        },
        {
          dataset: 'indicator:1144913',
          release: '2026-01-29',
          title: 'GDP per capita, PPP (current international $)',
        },
        {
          dataset: 'indicator:1107058',
          release: '2025-09-08',
          title: 'GDP per capita, PPP (current international $)',
        },
        {
          dataset: 'indicator:1008369',
          release: '2025-01-24',
          title: 'GDP per capita, PPP (current international $)',
        },
        {
          dataset: 'indicator:905520',
          release: '2024-05-20',
          title: 'GDP per capita, PPP (current international $)',
        },
      ],
    });
    expect(readText(text)).toContain(
      'indicator:1204825 (2026-02-27 — GDP per capita, PPP (current international $))',
    );
    expectSameHits(found.indicators, text);
  });

  it('surfaces charted older release as leader, keeps untitled and different-title hits separate, and escapes Markdown in otherReleases', async () => {
    upstream.on(
      PATH,
      json({
        results: [
          {
            catalog_path: 'grapher/un/2024-07-08/maternal_mortality/maternal_mortality#mmr',
            indicator_id: 959827,
            n_charts: 8,
            score: 0.8737853765487671,
            title: 'Estimated maternal mortality ratio',
          },
          {
            catalog_path: 'grapher/un/2025-08-29/maternal_mortality/maternal_mortality#mmr',
            indicator_id: 1104683,
            n_charts: 0,
            score: 0.8737853765487671,
            title: 'Estimated maternal mortality ratio',
          },
          {
            catalog_path: 'grapher/un/2025-09-01/maternal_mortality/maternal_mortality#mmr',
            indicator_id: 1104684,
            n_charts: 0,
            score: 0.8737853765487671,
            title: null,
          },
          {
            catalog_path: 'grapher/worldbank_wdi/2026-07-27/wdi/wdi#ny_gdp_pcap_pp_kd',
            indicator_id: 1294305,
            n_charts: 179,
            score: 0.913684606552124,
            title: 'GDP per capita, PPP (constant 2021 international $)',
          },
          {
            catalog_path: 'grapher/worldbank_wdi/2025-01-24/wdi/wdi#ny_gdp_pcap_pp_kd',
            indicator_id: 905491,
            n_charts: 0,
            score: 0.895,
            title: '`GDP` *constant* <b>2017</b> [PPP](https://example.com)',
          },
          {
            catalog_path: 'grapher/worldbank_wdi/2024-05-20/wdi/wdi#ny_gdp_pcap_pp_kd',
            indicator_id: 905490,
            n_charts: 0,
            score: 0.89029860496521,
            title: '`GDP` *constant* <b>2017</b> [PPP](https://example.com)',
          },
        ],
      }),
    );

    const { found, text } = await find({ limit: 10, query: 'maternal' });
    expect(found).toMatchObject({ cap: 10, shown: 4, truncated: false });
    expect(found.indicators[0]).toMatchObject({
      dataset: 'indicator:959827',
      otherReleases: [
        {
          dataset: 'indicator:1104683',
          release: '2025-08-29',
          title: 'Estimated maternal mortality ratio',
        },
      ],
    });
    expect(found.indicators[1]).toEqual({
      catalogPath: 'grapher/un/2025-09-01/maternal_mortality/maternal_mortality#mmr',
      chartCount: 0,
      dataset: 'indicator:1104684',
      score: 0.8737853765487671,
    });
    expect(found.indicators[2]).toMatchObject({
      dataset: 'indicator:1294305',
      title: 'GDP per capita, PPP (constant 2021 international $)',
    });
    expect(found.indicators[2]).not.toHaveProperty('otherReleases');
    expect(found.indicators[3]).toMatchObject({
      dataset: 'indicator:905491',
      otherReleases: [
        {
          dataset: 'indicator:905490',
          release: '2024-05-20',
          title: '`GDP` *constant* <b>2017</b> [PPP](https://example.com)',
        },
      ],
    });
    expectSameHits(found.indicators, text);
    expect(text).not.toMatch(/(?<!\\)<b>/);
  });

  const hundredRawTwentyFiveSeries = Array.from({ length: 100 }, (_, index) => {
    const series = Math.floor(index / 4);
    const release = `202${(index % 4) + 2}-01-01`;
    return {
      catalog_path: `grapher/worldbank_wdi/${release}/wdi/wdi#series_${series}`,
      indicator_id: index + 1,
      n_charts: 0,
      score: 0.95 - series / 1000,
      title: `Series ${series}`,
    };
  });

  it('marks truncated and emits the 100-hit ceiling notice with exact-title guidance when 100 raw hits collapse below limit', async () => {
    upstream.on(PATH, json({ results: hundredRawTwentyFiveSeries }));

    const result = await find({ limit: 50, query: 'GDP per capita PPP' });
    expect(upstream.requests).toHaveLength(1);
    expect(result.found).toMatchObject({ cap: 50, shown: 25, truncated: true });
    expect(noticeOf(result)).toBe(
      "The search reached its 100-match ceiling (25 series after grouping releases), and there is no next page. Use a more specific query to find others. Search by an indicator's exact title to check for newer or charted releases outside the top 100 matches.",
    );
    expectSameHits(result.found.indicators, result.text);
  });

  it('announces both series truncation and the 100-match ceiling with exact-title guidance when limit is below totalSeries and 100 raw hits returned', async () => {
    upstream.on(PATH, json({ results: hundredRawTwentyFiveSeries }));

    const result = await find({ limit: 10, query: 'GDP per capita PPP' });
    expect(upstream.requests).toHaveLength(1);
    expect(result.found).toMatchObject({ cap: 10, shown: 10, truncated: true });
    expect(noticeOf(result)).toBe(
      "Showing 10 of 25 series from the top 100 matches. Raise limit to see the rest, or use a more specific query to find others. Search by an indicator's exact title to check for newer or charted releases outside the top 100 matches.",
    );
  });

  it('separates $2.15 and $3.00 poverty lines on both surfaces in a live 100-hit fixture with one upstream request', async () => {
    upstream.on(PATH, jsonFixture('indicator-search-poverty-215.json'));

    const result = await find({
      limit: 10,
      query: 'Poverty headcount ratio at $2.15 a day (2017 PPP)',
    });
    expect(upstream.requests).toHaveLength(1);
    expect(result.found).toMatchObject({ cap: 10, shown: 10, truncated: true });
    expect(result.found.indicators[0]).toMatchObject({
      dataset: 'indicator:1008763',
      title: 'Poverty headcount ratio at $2.15 a day (2017 PPP) (% of population)',
      otherReleases: [
        {
          dataset: 'indicator:905913',
          release: '2024-05-20',
          title: 'Poverty headcount ratio at $2.15 a day (2017 PPP) (% of population)',
        },
      ],
    });
    expect(result.found.indicators[7]).toMatchObject({
      dataset: 'indicator:1294683',
      title: 'Poverty headcount ratio at $3.00 a day (2021 PPP) (% of population)',
    });
    expect(result.found.indicators[7]?.otherReleases).toHaveLength(3);
    expect(noticeOf(result)).toBe(
      "Showing 10 of 65 series from the top 100 matches. Raise limit to see the rest, or use a more specific query to find others. Search by an indicator's exact title to check for newer or charted releases outside the top 100 matches.",
    );
    expectSameHits(result.found.indicators, result.text);
  });

  it('scopes tool and output descriptions to the top 100 matches and matches path+title grouping', () => {
    const indicatorsSchema = searchIndicatorsTool.output.shape.indicators;
    const itemShape = indicatorsSchema.unwrap().shape;
    const otherReleasesSchema = itemShape.otherReleases;
    const releaseTitleSchema = otherReleasesSchema.unwrap().unwrap().shape.title;

    expect(searchIndicatorsTool.description).toContain('top 100 matches');
    expect(indicatorsSchema.description).toContain('top 100 matches');
    expect(otherReleasesSchema.description).toContain('top 100 matches');
    expect(releaseTitleSchema.description).toBe('Title of this release.');
  });
});
