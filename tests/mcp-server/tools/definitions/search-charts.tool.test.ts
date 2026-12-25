/**
 * @fileoverview Tests for the chart search as a caller sees it: both surfaces of the result, every
 * notice, and every declared error.
 * @module tests/mcp-server/tools/definitions/search-charts.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchChartsTool } from '@/mcp-server/tools/definitions/search-charts.tool.js';
import { OwidClient } from '@/services/owid/owid-client.js';
import { currentCountries } from '@/services/owid/regions.js';
import { type ChartHit, initSearchService } from '@/services/owid/search-service.js';
import type { ErrorResult } from '../../../helpers/error-result.js';
import { FakeUpstream, json, type Reply, status } from '../../../helpers/fake-upstream.js';
import { readSections, readText, textOf } from '../../../helpers/markdown-reader.js';
import { fixtureJson, fixtureText, jsonFixture } from '../../../helpers/owid-site.js';
import { done, failOnUnhandledRejections } from '../../../helpers/virtual-time.js';

const PATH = '/api/search';

/** What `structuredContent` holds when the search succeeds. */
interface Found {
  charts: ChartHit[];
  effectiveCountries?: string[];
  nextPage?: number;
  notice?: string;
  totalCount: number;
  totalIsEstimate: boolean;
}

let upstream: FakeUpstream;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12) });
  upstream = new FakeUpstream().install();
  upstream.on(PATH, jsonFixture('search-measles.json'));
  initSearchService(new OwidClient({ version: '1.2.3' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

failOnUnhandledRejections();

async function run(input: object = {}) {
  const result = await done(runToolContract(searchChartsTool, input));
  // As a client receives it, where a field that is undefined is absent.
  return { ...JSON.parse(JSON.stringify(result)), text: textOf(result.content) };
}

/** Runs a search that must succeed. */
async function find(input: object = {}): Promise<{ found: Found; text: string }> {
  const { isError, structuredContent, text } = await run(input);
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

const sent = (index = 0) =>
  Object.fromEntries(upstream.requests[index]?.url.searchParams ?? new URLSearchParams());

/** A page of the search with the given counts. */
const page = (fields: object, results: object[] = []): Reply =>
  json({ hitsPerPage: 20, nbHits: results.length, nbPages: 1, page: 0, results, ...fields });
const nothing = jsonFixture('search-none.json');
const hit = (slug: string, availableEntities: string[] = ['France']) => ({
  availableEntities,
  slug,
  type: 'chart',
});

/** The label each field of a hit has in `content[]`. */
const LABELS: Readonly<Record<Exclude<keyof ChartHit, 'dataset'>, string>> = {
  entityCount: 'Entities',
  matchedCountries: 'Matched countries',
  parentTitle: 'Part of',
  sources: 'Sources',
  subtitle: 'Subtitle',
  title: 'Title',
  type: 'Type',
  updatedAt: 'Updated',
  url: 'URL',
  variant: 'Variant',
};

/** Every field of every hit is in its own section of the text, and nothing else is. */
function expectSameHits(charts: readonly ChartHit[], text: string): void {
  const sections = readSections(text.split('\n\n\n')[0] ?? '');
  expect(sections.map(({ heading }) => heading)).toEqual(
    charts.map(({ dataset }) => `Dataset ${dataset}`),
  );
  for (const [index, { dataset: _, url, ...fields }] of charts.entries()) {
    const { URL: link, ...shown } = sections[index]?.fields ?? {};
    expect(link).toContain(`<${url}>`);
    const expected = Object.entries(fields).map(([name, value]) => [
      LABELS[name as keyof typeof LABELS],
      Array.isArray(value) ? value.join(', ') || 'none' : String(value),
    ]);
    expect(shown).toEqual(Object.fromEntries(expected));
  }
}

describe('a page of charts', () => {
  it('is complete on both surfaces', async () => {
    const { found, text } = await find({ countries: ['FRA', 'UK', 'Vietnam'], query: 'measles' });
    expect(found.charts).toHaveLength(3);
    expect(found.charts[1]).toEqual({
      dataset: 'vaccination-coverage-who-unicef?antigen=mcv2&metric=coverage',
      entityCount: 9,
      matchedCountries: ['France', 'Vietnam'],
      parentTitle: 'Childhood vaccination coverage',
      sources: 'WHO & UNICEF (2026); UN, World Population Prospects (2024)',
      subtitle: 'Share of children who have had two doses of the measles vaccine in a given year.',
      title: 'Share of children fully vaccinated against measles',
      type: 'view',
      updatedAt: '2026-12-10T21:25:57.000Z',
      url: 'https://ourworldindata.org/grapher/vaccination-coverage-who-unicef?antigen=mcv2&metric=coverage',
    });
    expectSameHits(found.charts, text);

    expect(found).toMatchObject({
      effectiveCountries: ['France', 'United Kingdom', 'Vietnam'],
      totalCount: 25,
      totalIsEstimate: false,
    });
    expect(text).toContain('**25 total**');
    expect(text).toContain('**Total is a lower bound:** false');
    expect(text).toContain('**Countries searched:** `France`, `United Kingdom`, `Vietnam`');
  });

  it('keeps Markdown in the upstream’s text as text', async () => {
    const answer = fixtureJson('search-measles.json');
    Object.assign(answer.results[0], {
      source: '[WHO](https://example.com) & `UNICEF`',
      subtitle: '# Doses\n- *first*\n1. __second__',
      title: 'Cases <b>per</b> 100,000 | *measles*',
      variantName: 'since 1980 ~~or 1990~~',
    });
    answer.results[0].availableEntities = ['Fra*nce*', 'France', 'Bonaire `x`, Saba'];
    upstream.on(PATH, json(answer));
    const { found, text } = await find({ countries: ['France', 'bonaire `x`, saba'] });
    expect(found.charts[0]).toMatchObject({
      matchedCountries: ['France', 'Bonaire `x`, Saba'],
      sources: '[WHO](https://example.com) & `UNICEF`',
      subtitle: '# Doses\n- *first*\n1. __second__',
      title: 'Cases <b>per</b> 100,000 | *measles*',
      variant: 'since 1980 ~~or 1990~~',
    });
    expectSameHits(found.charts, text);
    expect(text).not.toMatch(/(?<!\\)<b>/);
    expect(text).not.toContain('[WHO](');
  });

  it('shows a hit with almost nothing in it, and none for a filter it does not meet', async () => {
    upstream.on(PATH, page({}, [{ slug: 'a', type: 'chart' }, hit('b', ['Peru'])]));
    const { found, text } = await find({ countries: ['France'] });
    expect(found.charts).toEqual([
      { dataset: 'a', type: 'chart', url: 'https://ourworldindata.org/grapher/a' },
      {
        dataset: 'b',
        entityCount: 1,
        matchedCountries: [],
        type: 'chart',
        url: 'https://ourworldindata.org/grapher/b',
      },
    ]);
    expectSameHits(found.charts, text);
  });

  it('offers the next page, and has no notice when there is nothing to say', async () => {
    upstream.on(PATH, page({ nbHits: 45, nbPages: 3, page: 1 }, [hit('a')]));
    const result = await find({ page: 1 });
    expect(result.found.nextPage).toBe(2);
    expect(result.text).toContain('**Next page:** 2');
    expect(noticeOf(result)).toBeUndefined();
    expect(result.found).not.toHaveProperty('effectiveCountries');
    expect(result.text).not.toContain('Countries searched');
  });

  it('offers none on the last page', async () => {
    upstream.on(PATH, page({ nbHits: 45, nbPages: 3, page: 2 }, [hit('a')]));
    const { found, text } = await find({ page: 2 });
    expect(found).not.toHaveProperty('nextPage');
    expect(text).not.toContain('Next page');
  });
});

describe('the input', () => {
  it('defaults to the first 20 charts of all', async () => {
    await find({});
    expect(sent()).toEqual({ hitsPerPage: '20', page: '0', type: 'charts' });
  });

  it('takes a blank query and topic as unset', async () => {
    await find({ query: ' ', topic: '' });
    expect(sent()).toEqual({ hitsPerPage: '20', page: '0', type: 'charts' });
  });

  it('passes on every filter', async () => {
    await find({
      countries: ['FRA', 'Tuvalu'],
      limit: 7,
      page: 999,
      query: 'energy',
      require_all_countries: true,
      topic: 'Energy',
    });
    expect(sent()).toEqual({
      countries: 'France~Tuvalu',
      hitsPerPage: '7',
      page: '999',
      q: 'energy',
      requireAllCountries: 'true',
      topics: 'Energy',
      type: 'charts',
    });
  });

  it('serves a limit over 100 at 100, and says so', async () => {
    const result = await find({ limit: 500 });
    expect(sent().hitsPerPage).toBe('100');
    expect(noticeOf(result)).toContain('500');
    expect(noticeOf(result)).toContain('100');
    expect(noticeOf(await find({ limit: 100 }))).toBeUndefined();
  });

  it.each([
    [{ page: 1000 }],
    [{ page: -1 }],
    [{ page: 0.5 }],
    [{ limit: 0 }],
    [{ limit: 2.5 }],
    [{ countries: Array(501).fill('France') }],
    [{ countries: ['x'.repeat(201)] }],
  ])('refuses %j before any request', async (input) => {
    const { error } = await refuse(input);
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(upstream.requests).toHaveLength(0);
  });

  it('refuses a limit over 100 when the operator turned the clamp off', async () => {
    vi.resetModules();
    vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', 'false');
    try {
      const strict = await import('@/mcp-server/tools/definitions/search-charts.tool.js');
      const result = await runToolContract(strict.searchChartsTool, { limit: 101 });
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe('matches out of reach', () => {
  const REACH =
    'Only the first 1,000 of 12,718 matches can be paged. Add words to query, or set topic or countries, to reach the rest.';

  it('are announced on every page', async () => {
    upstream.on(PATH, jsonFixture('search-browse.json'));
    const result = await find({ limit: 1 });
    expect(result.found).toMatchObject({ nextPage: 1, totalCount: 12718 });
    expect(noticeOf(result)).toBe(REACH);
  });

  it('are not offered as a next page', async () => {
    upstream.on(PATH, jsonFixture('search-last-page.json'));
    const result = await find({ limit: 100, page: 9 });
    expect(result.found.charts).toHaveLength(2);
    expect(result.found).not.toHaveProperty('nextPage');
    expect(noticeOf(result)).toBe(REACH);
  });

  it('are none at exactly 1,000', async () => {
    upstream.on(PATH, page({ nbHits: 1000, nbPages: 50 }, [hit('a')]));
    expect(noticeOf(await find())).toBeUndefined();
  });

  it('probably exist on the last page of a total that is a lower bound', async () => {
    const uncertain = { exhaustiveNbHits: false, nbHits: 73, nbPages: 4 };
    upstream.on(PATH, page({ ...uncertain, page: 3 }, [hit('a')]));
    const last = await find({ page: 3 });
    expect(last.found.totalIsEstimate).toBe(true);
    expect(last.text).toContain('**Total is a lower bound:** true');
    expect(noticeOf(last)).toContain('more than 73 charts probably match');

    upstream.on(PATH, page({ ...uncertain, page: 0 }, [hit('a')]));
    const first = await find();
    expect(first.found).toMatchObject({ nextPage: 1, totalIsEstimate: true });
    expect(noticeOf(first)).toBeUndefined();
  });
});

describe('a page with no chart', () => {
  it('past the end names the last page the upstream serves', async () => {
    upstream.on(PATH, jsonFixture('search-past-the-end.json'));
    const result = await find({ limit: 100, page: 10 });
    expect(result.found).toMatchObject({ charts: [], totalCount: 12718 });
    expect(result.found).not.toHaveProperty('nextPage');
    // 12,718 matches would fill 128 pages. The upstream serves ten.
    expect(noticeOf(result)).toContain('Page 10 is past the last page, 9.');
    expect(result.text).toContain('No charts on this page.');
  });

  it.each([
    [
      'without a filter',
      { query: 'xyzzy' },
      'No chart matched. Try fewer or broader words, or globalstats_search_indicators, which matches by meaning.',
    ],
    [
      'with a topic',
      { topic: 'Energy' },
      'No chart in topic Energy matched. Call again without topic.',
    ],
    [
      'with a country',
      { countries: ['FRA'] },
      'No chart matched with these countries: France. Call again without countries.',
    ],
    [
      'with one country that had to match',
      { countries: ['FRA'], require_all_countries: true },
      'No chart matched with these countries: France. Call again without countries.',
    ],
    [
      'with countries that all had to match',
      { countries: ['FRA', 'Tuvalu'], require_all_countries: true },
      'No chart matched with these countries: France; Tuvalu. Call again without countries, or without require_all_countries.',
    ],
  ])('%s says what to change', async (_, input, notice) => {
    upstream.on(PATH, nothing);
    const result = await find(input);
    expect(result.found).toMatchObject({ charts: [], totalCount: 0, totalIsEstimate: false });
    expect(result.found).not.toHaveProperty('nextPage');
    expect(noticeOf(result)).toBe(notice);
  });

  it('of a search that found nothing at all is not called past the end', async () => {
    upstream.on(PATH, nothing);
    expect(noticeOf(await find({ page: 3, query: 'xyzzy' }))).toMatch(/^No chart matched\./);
  });

  it('with both filters names both and offers dropping either', async () => {
    upstream.on(PATH, nothing);
    const notice = noticeOf(await find({ countries: ['FRA', 'Peru'], topic: 'Energy' }));
    expect(notice).toContain('Energy');
    expect(notice).toContain('France; Peru');
    expect(notice).toMatch(/without countries, or without topic/);
  });

  it('names the countries the table does not know, and only those', async () => {
    upstream.on(PATH, nothing);
    const notice = noticeOf(await find({ countries: ['France', 'Germny', 'Atlantis'] }));
    expect(notice).toContain('France; Germny; Atlantis');
    expect(notice).toMatch(/misspelled: Germny \(did you mean Germany\?\); Atlantis\./);
  });

  it.each([
    ['Middle income countries', 'Middle-income countries or '],
    ['Sub Saharan Africa', 'Sub-Saharan Africa or '],
    // A group that only shares a word doesn't crowd out a place.
    ['Micronesia', 'Micronesia (FAO) or Micronesia (UN M49) or Micronesia (country)?'],
  ])('suggests a group spelled nearly like %j before other places', async (name, first) => {
    upstream.on(PATH, nothing);
    expect(noticeOf(await find({ countries: [name] }))).toContain(
      `Possibly misspelled: ${name} (did you mean ${first}`,
    );
  });

  it('does not call a group of countries misspelled', async () => {
    upstream.on(PATH, nothing);
    expect(noticeOf(await find({ countries: ['sub-saharan africa'] }))).toBe(
      'No chart matched with these countries: Sub-Saharan Africa. Call again without countries.',
    );
  });

  const AS_WORDS =
    "The search matches query as words, so a place there hides charts that cover it but don't name it.";

  it.each([
    [
      { query: 'homicide rate in Brazil vs Mexico' },
      `No chart matched. Try fewer or broader words, or globalstats_search_indicators, which matches by meaning. ${AS_WORDS} If you mean a place by Brazil, Mexico, pass it in countries instead.`,
    ],
    [
      { countries: ['NGA'], query: 'population of Nigeria' },
      `No chart matched with these countries: Nigeria. ${AS_WORDS} If you mean a place by Nigeria, take it out of query.`,
    ],
    [
      { countries: ['Sub-Saharan Africa'], query: 'poverty in Sub-Saharan Africa' },
      `No chart matched with these countries: Sub-Saharan Africa. ${AS_WORDS} If you mean a place by Sub-Saharan Africa, take it out of query.`,
    ],
  ])('for a query that names places says where they go: %j', async (input, notice) => {
    upstream.on(PATH, nothing);
    expect(noticeOf(await find(input))).toBe(notice);
  });

  it('because its matches cannot be read does not claim that nothing matched', async () => {
    const explorer = { queryParams: '?fuel=coal', slug: 'energy', type: 'explorerView' };
    upstream.on(PATH, page({ nbHits: 2 }, [explorer, explorer]));
    const result = await find({ query: 'coal' });
    expect(result.found.charts).toEqual([]);
    const notice = noticeOf(result);
    expect(notice).toMatch(/^2 matches are missing from this page/);
    expect(notice).not.toContain('No chart matched');
  });
});

describe('a page with something missing', () => {
  it('counts one hit that no dataset value can name', async () => {
    upstream.on(PATH, page({}, [hit('a'), { slug: 'energy', type: 'explorerView' }]));
    const result = await find();
    expect(result.found.charts).toHaveLength(1);
    expect(noticeOf(result)).toMatch(/^1 match is missing from this page/);
  });

  it('says so of a query that names a place, though charts matched', async () => {
    upstream.on(PATH, page({}, [hit('a')]));
    expect(noticeOf(await find({ query: 'life expectancy Japan' }))).toMatch(
      /^The search matches query as words.* by Japan, pass it in countries instead\.$/,
    );
  });

  it('says so of a place written with another dash than its own', async () => {
    upstream.on(PATH, page({}, [hit('a')]));
    expect(noticeOf(await find({ query: 'life expectancy guinea\u2013bissau' }))).toMatch(
      / by Guinea-Bissau, pass it in countries instead\.$/,
    );
  });

  it('points at a misspelled country beside a good one', async () => {
    upstream.on(PATH, page({}, [hit('a', ['France', 'Peru'])]));
    const notice = noticeOf(await find({ countries: ['France', 'Germny'] }));
    expect(notice).toContain('No chart on this page covers Germny (did you mean Germany?).');
    expect(notice).not.toContain('France');
  });

  it('has nothing to say of a country it knows and no chart on the page covers', async () => {
    upstream.on(PATH, page({ nbHits: 40, nbPages: 2 }, [hit('a', ['France'])]));
    expect(noticeOf(await find({ countries: ['France', 'Peru'] }))).toBeUndefined();
  });

  it('has nothing to say of an unlisted name that a chart does cover', async () => {
    upstream.on(PATH, page({}, [hit('a', ['France', 'Rest of World'])]));
    expect(noticeOf(await find({ countries: ['France', 'rest of world'] }))).toBeUndefined();
  });

  it('has nothing to say of a group of countries it knows and no chart covers', async () => {
    upstream.on(PATH, page({}, [hit('a', ['France'])]));
    const result = await find({ countries: ['France', 'asean (ember)'] });
    expect(sent().countries).toBe('France~ASEAN (Ember)');
    expect(result.found.effectiveCountries).toEqual(['France', 'ASEAN (Ember)']);
    expect(readText(result.text)).toContain('**Countries searched:** France, ASEAN (Ember)');
    expect(noticeOf(result)).toBeUndefined();
  });

  it('puts everything it has to say in one notice', async () => {
    upstream.on(PATH, page({ nbHits: 12718, nbPages: 10 }, [hit('a')]));
    const notice = noticeOf(await find({ countries: ['Germny'], limit: 200 }));
    for (const part of ['limit 200', 'Germny', '12,718']) expect(notice).toContain(part);
  });
});

describe('an error', () => {
  it('for an unknown topic lists the topics on both surfaces', async () => {
    upstream.on(PATH, json(fixtureText('unknown-topic.json'), { status: 400 }));
    const { error, text } = await refuse({ topic: 'Bogus' });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'unknown_topic',
        recovery: {
          hint: 'Use one of the topic names in this message, or drop topic and put the words in query.',
        },
      },
    });
    for (const surface of [error.message, readText(text)]) {
      expect(surface).toContain('CO2 & Greenhouse Gas Emissions');
      expect(surface).toContain('Living Conditions, Community and Wellbeing');
    }
    expect(text).toContain('Recovery: Use one of the topic names');
  });

  it('is none for a topic in the wrong case', async () => {
    upstream.on(
      PATH,
      json(fixtureText('unknown-topic.json'), { status: 400 }),
      jsonFixture('search-measles.json'),
    );
    const { found } = await find({ topic: 'energy' });
    expect(found.charts).toHaveLength(3);
    expect(sent(1).topics).toBe('Energy');
  });

  it('for an unknown country code names it on both surfaces', async () => {
    const { error, text } = await refuse({ countries: ['France', 'OWID_XYZ'] });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'unknown_country',
        recovery: {
          hint: "Use the country's English name or its ISO alpha-3 code in countries.",
        },
      },
    });
    expect(error.message).toContain('OWID_XYZ');
    expect(text).toContain('`OWID_XYZ`');
    expect(upstream.requests).toHaveLength(0);
  });

  it('for too many requests says how long to wait', async () => {
    upstream.on(PATH, status(429, { 'retry-after': '20' }));
    const { error, text } = await refuse({ query: 'x' });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 20, retryable: true },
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

describe('punctuation-only query guard (#18)', () => {
  it.each(['!!!', '...', '—', '---', '?!'])(
    'rejects punctuation-only query %j before any upstream request',
    async (query) => {
      const { error, text } = await refuse({ query });
      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.message).toContain('Expected some words to look for');
      expect(text).toContain('Expected some words to look for');
      expect(upstream.requests).toHaveLength(0);
    },
  );

  it.each(['$', '%', '‰', '€', '£', '°C', '1.5°C', 'CO₂', '2024', '中国', '日本語'])(
    'accepts meaningful symbol or non-Latin query %j',
    async (query) => {
      await find({ query });
      expect(sent().q).toBe(query);
    },
  );

  it('keeps over-500-char punctuation reporting only too_big and emits clean JSON Schema', () => {
    const issues = searchChartsTool.input.safeParse({ query: '!'.repeat(501) }).error?.issues ?? [];
    expect(issues.map(({ code }) => code)).toEqual(['too_big']);

    const schema = z.toJSONSchema(searchChartsTool.input, { io: 'input' }) as {
      properties?: { query?: { maxLength?: number; pattern?: string; type?: string } };
    };
    expect(schema.properties?.query).toMatchObject({ maxLength: 500, type: 'string' });
    expect(schema.properties?.query?.pattern).toBeUndefined();
    expect(JSON.stringify(schema.properties?.query)).not.toContain('\\p{');
  });
});

describe('post-translation country clamping (#15) and notice code spans (#16)', () => {
  const CODES = currentCountries.slice(0, 55).map(({ code }) => code);

  it('clamps 49 codes + EU atomically to 49 names and names EU in a code span', async () => {
    const result = await find({ countries: [...CODES.slice(0, 49), 'EU'] });
    expect(result.found.effectiveCountries).toHaveLength(49);
    expect(result.found.effectiveCountries).not.toContain('European Union (27)');
    expect(result.found.effectiveCountries).not.toContain('EU');
    const notice = noticeOf(result);
    expect(notice).toContain('EU');
    expect(notice).toContain('49');
    const [, trailer = ''] = result.text.split('\n\n\n');
    expect(trailer).toContain('`EU`');
    expect(trailer).not.toContain('&#32;');
  });

  it('clamps 51 distinct codes to 50 and does not clamp 50 distinct + duplicates + blanks', async () => {
    const padded = await find({
      countries: ['', '  ', '\u200b', ...CODES.slice(0, 50), CODES[0] as string, ' \u00ad '],
      require_all_countries: true,
    });
    expect(padded.found.effectiveCountries).toHaveLength(50);
    expect(noticeOf(padded)).toBeUndefined();

    const droppedCode = CODES[50] as string;
    const clamped = await find({ countries: ['', ...CODES.slice(0, 51), '  '] });
    expect(clamped.found.effectiveCountries).toHaveLength(50);
    const notice = noticeOf(clamped);
    expect(notice).toContain('50 country names were searched');
    expect(notice).toContain(droppedCode);
    const [, trailer = ''] = clamped.text.split('\n\n\n');
    expect(trailer).toContain(`\`${droppedCode}\``);
  });

  it('keeps 49 codes + EU at 50 names when require_all_countries is true, and rejects 50 codes + EU', async () => {
    const fits = await find({
      countries: [...CODES.slice(0, 49), 'EU'],
      require_all_countries: true,
    });
    expect(fits.found.effectiveCountries).toHaveLength(50);
    expect(fits.found.effectiveCountries).toContain('European Union (27)');
    expect(noticeOf(fits)).toBeUndefined();

    upstream.requests.length = 0;
    const { error, text } = await refuse({
      countries: [...CODES.slice(0, 50), 'EU'],
      require_all_countries: true,
    });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'too_many_countries',
        recovery: {
          hint: expect.stringContaining('require_all_countries'),
        },
      },
    });
    expect(error.message).toContain('51');
    expect(text).toContain('require_all_countries');
    expect(upstream.requests).toHaveLength(0);
  });

  it('rejects post-translation overflow when GLOBALSTATS_CLAMP_LIMITS=false', async () => {
    vi.resetModules();
    vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', 'false');
    try {
      const strict = await import('@/mcp-server/tools/definitions/search-charts.tool.js');
      const { initSearchService: initStrict } = await import('@/services/owid/search-service.js');
      const { OwidClient: StrictClient } = await import('@/services/owid/owid-client.js');
      initStrict(new StrictClient({ version: '1.2.3' }));

      const overSchema = await runToolContract(strict.searchChartsTool, {
        countries: CODES.slice(0, 51),
      });
      expect(overSchema.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });

      const overTranslated = await runToolContract(strict.searchChartsTool, {
        countries: [...CODES.slice(0, 49), 'EU'],
      });
      expect(overTranslated.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'too_many_countries' },
        },
      });
      const strictError = strict.searchChartsTool.errors?.find(
        ({ reason }) => reason === 'too_many_countries',
      );
      expect(strictError?.recovery).not.toContain('require_all_countries');
      expect(upstream.requests).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('renders topic, countries, suggestions, and places as code spans in content[] (#16)', async () => {
    upstream.on(PATH, nothing);
    const empty = await find({
      countries: ['France', 'Germny', 'bad__name'],
      topic: '*Energy* [now]',
    });
    const emptyNotice = noticeOf(empty) as string;
    const [, emptyTrailer = ''] = empty.text.split('\n\n\n');
    expect(emptyTrailer).toContain('`*Energy* [now]`');
    expect(emptyTrailer).toContain('`France`; `Germny`; `bad__name`');
    expect(emptyTrailer).toContain('`Germny` (did you mean `Germany`?)');
    expect(emptyTrailer).not.toContain('\\_\\_');
    expect(emptyTrailer).not.toContain('&#32;');
    expect(readText(emptyTrailer.replace(/^> /gm, ''))).toContain(emptyNotice);

    upstream.on(PATH, page({}, [hit('a', ['France'])]));
    const unmatched = await find({
      countries: ['France', 'Germny'],
      query: 'life expectancy Japan',
    });
    const unmatchedNotice = noticeOf(unmatched) as string;
    const [, unmatchedTrailer = ''] = unmatched.text.split('\n\n\n');
    expect(unmatchedTrailer).toContain('by `Japan`, pass it in countries instead.');
    expect(unmatchedTrailer).toContain('`Germny` (did you mean `Germany`?)');
    expect(unmatchedTrailer).not.toContain('&#32;');
    expect(readText(unmatchedTrailer.replace(/^> /gm, ''))).toContain(unmatchedNotice);
  });
});
