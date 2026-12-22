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
import { type IndicatorHit, initSearchService } from '@/services/owid/search-service.js';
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
  popularity: 'Popularity',
  score: 'Score',
  title: 'Title',
};

/** Every field of every hit is in its own section of the text, and nothing else is. */
function expectSameHits(indicators: readonly IndicatorHit[], text: string): void {
  const sections = readSections(text.split('\n\n\n')[0] ?? '');
  expect(sections.map(({ heading }) => heading)).toEqual(
    indicators.map(({ dataset }) => `Dataset ${dataset}`),
  );
  for (const [index, { dataset: _, ...fields }] of indicators.entries()) {
    const expected = Object.entries(fields).map(([name, value]) => [
      LABELS[name as keyof typeof LABELS],
      String(value),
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
});

describe('the limit', () => {
  it('is 10 unless given', async () => {
    await find();
    await find({ limit: 3 });
    expect(upstream.requests.map(({ url }) => url.searchParams.get('limit'))).toEqual(['10', '3']);
  });

  it('when reached marks the page as cut off, with no more to say below 100', async () => {
    const result = await find({ limit: 3 });
    expect(result.found).toMatchObject({ cap: 3, shown: 3, truncated: true });
    expect(result.text).toContain('**Limit reached:** true');
    expect(noticeOf(result)).toBeUndefined();
  });

  it('when reached at 100 says to refine the query, and offers no next page', async () => {
    upstream.on(PATH, hits(100));
    const result = await find({ limit: 100 });
    expect(result.found).toMatchObject({ cap: 100, shown: 100, truncated: true });
    expect(noticeOf(result)).toContain('more specific query');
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
