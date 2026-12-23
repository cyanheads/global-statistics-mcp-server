/**
 * @fileoverview Tests for both searches: what the upstream is asked, how its hits are read, and how
 * countries and topics are put into the words it knows.
 * @module tests/services/owid/search-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OwidClient } from '@/services/owid/owid-client.js';
import { type ChartSearch, SearchService } from '@/services/owid/search-service.js';
import { FakeUpstream, json, type Reply, silence, status } from '../../helpers/fake-upstream.js';
import {
  blockedByEdge,
  fixtureJson,
  fixtureText,
  jsonFixture,
  newCall,
  notPublished,
} from '../../helpers/owid-site.js';
import { expectOwnWords } from '../../helpers/own-words.js';
import { done, failed, failOnUnhandledRejections } from '../../helpers/virtual-time.js';

const CHARTS = '/api/search';
const INDICATORS = '/indicators';

/** The upstream's refusal of a topic, with all 141 it has. */
const refusedTopic: Reply = json(fixtureText('unknown-topic.json'), { status: 400 });

let upstream: FakeUpstream;
let service: SearchService;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12) });
  upstream = new FakeUpstream().install();
  upstream.on(CHARTS, jsonFixture('search-measles.json'));
  upstream.on(INDICATORS, jsonFixture('indicator-search.json'));
  service = new SearchService(new OwidClient({ version: '1.2.3' }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

failOnUnhandledRejections();

const search = (fields: Partial<ChartSearch> = {}, call = newCall()) =>
  service.searchCharts(
    { countries: [], limit: 20, page: 0, requireAllCountries: false, ...fields },
    call,
  );

/** The parameters of each search sent so far. */
const sentParameters = () =>
  upstream.requests.map(({ url }) => Object.fromEntries(url.searchParams));

/** One hit with only what names it, and whatever a test adds. */
const page = (hits: object[], fields: object = {}): Reply =>
  json({ hitsPerPage: 20, nbHits: hits.length, nbPages: 1, page: 0, results: hits, ...fields });

describe('a chart search', () => {
  it('asks for one page, and leaves out what was not given', async () => {
    await done(search());
    expect(upstream.requests[0]?.url.origin).toBe('https://ourworldindata.org');
    expect(sentParameters()).toEqual([{ hitsPerPage: '20', page: '0', type: 'charts' }]);
  });

  it('passes every filter on, with countries joined by a tilde', async () => {
    await done(
      search({
        countries: ['France', 'Tuvalu'],
        limit: 2,
        page: 3,
        query: 'energy & CO₂',
        requireAllCountries: true,
        topic: 'Energy',
      }),
    );
    expect(sentParameters()).toEqual([
      {
        countries: 'France~Tuvalu',
        hitsPerPage: '2',
        page: '3',
        q: 'energy & CO₂',
        requireAllCountries: 'true',
        topics: 'Energy',
        type: 'charts',
      },
    ]);
  });

  it('reads charts and views of charts, each with a dataset value', async () => {
    const { hits, ...found } = await done(search({ query: 'measles' }));
    expect(found).toEqual({
      countries: [],
      omittedCount: 0,
      pageCount: 1,
      totalCount: 25,
      totalIsLowerBound: false,
    });
    expect(hits).toHaveLength(3);
    expect(hits[0]).toEqual({
      dataset: 'share-of-children-vaccinated-with-mcv2',
      entityCount: 9,
      matchedCountries: undefined,
      parentTitle: undefined,
      sources: 'WHO & UNICEF (2026); UN, World Population Prospects (2024)',
      subtitle:
        'Share of children who have received the second and final dose of the measles vaccine (MCV2).',
      title: 'Share of children fully vaccinated against measles',
      type: 'chart',
      updatedAt: '2026-12-02T12:28:40.000Z',
      url: 'https://ourworldindata.org/grapher/share-of-children-vaccinated-with-mcv2',
      variant: undefined,
    });
    expect(hits[1]).toMatchObject({
      dataset: 'vaccination-coverage-who-unicef?antigen=mcv2&metric=coverage',
      parentTitle: 'Childhood vaccination coverage',
      type: 'view',
      url: 'https://ourworldindata.org/grapher/vaccination-coverage-who-unicef?antigen=mcv2&metric=coverage',
    });
  });

  it('counts every entity of a chart whose list the upstream cut short', async () => {
    // Browsing without words, life expectancy comes with 84 of its 265 entities and the full list.
    upstream.on(CHARTS, jsonFixture('search-browse.json'));
    const { hits, pageCount, totalCount } = await done(search({ countries: ['VNM'], limit: 1 }));
    expect({ pageCount, totalCount }).toEqual({ pageCount: 1000, totalCount: 12718 });
    expect(hits).toMatchObject([
      {
        dataset: 'life-expectancy',
        entityCount: 265,
        matchedCountries: ['Vietnam'],
        variant: 'over the long-run',
      },
    ]);
  });

  it('puts a view’s parameters in one order, however the hit has them', async () => {
    upstream.on(
      CHARTS,
      page([
        {
          queryParams: 'source=solar&metric=generation',
          slug: 'electricity-mix',
          type: 'multiDimView',
        },
        {
          queryParams: '?metric=generation&source=solar',
          slug: 'electricity-mix',
          type: 'multiDimView',
        },
      ]),
    );
    const { hits } = await done(search());
    expect(hits.map(({ dataset }) => dataset)).toEqual([
      'electricity-mix?metric=generation&source=solar',
      'electricity-mix?metric=generation&source=solar',
    ]);
  });

  it('takes a hit with only a slug and a type', async () => {
    upstream.on(
      CHARTS,
      page([{ slug: 'life-expectancy', subtitle: '', title: null, type: 'chart' }]),
    );
    const { hits } = await done(search({ countries: ['France'] }));
    expect(JSON.parse(JSON.stringify(hits))).toEqual([
      {
        dataset: 'life-expectancy',
        type: 'chart',
        url: 'https://ourworldindata.org/grapher/life-expectancy',
      },
    ]);
  });

  it('leaves out and counts hits that no dataset value can name', async () => {
    upstream.on(
      CHARTS,
      page([
        { queryParams: '?fuel=coal', slug: 'energy', type: 'explorerView' },
        { slug: 'life-expectancy', type: 'chart' },
        { slug: 'not a slug', type: 'chart' },
      ]),
    );
    const { hits, omittedCount } = await done(search());
    expect(hits.map(({ dataset }) => dataset)).toEqual(['life-expectancy']);
    expect(omittedCount).toBe(2);
  });

  it('says when the total is only a lower bound', async () => {
    upstream.on(CHARTS, jsonFixture('search-energy-covering.json'));
    expect(await done(search())).toMatchObject({
      pageCount: 40,
      totalCount: 80,
      totalIsLowerBound: true,
    });
  });

  it('logs a parameter the upstream does not know, and answers', async () => {
    const warning = vi.spyOn(logger, 'warning').mockImplementation(() => {});
    await done(search());
    expect(warning).not.toHaveBeenCalled();
    upstream.on(CHARTS, jsonFixture('search-unknown-parameter.json'));
    expect((await done(search())).hits).toHaveLength(1);
    expect(warning).toHaveBeenCalledOnce();
    expect(JSON.stringify(warning.mock.calls[0])).toContain('bogus');
  });

  it('is asked again every time', async () => {
    await done(search());
    await done(search());
    expect(upstream.requests).toHaveLength(2);
  });
});

describe('the countries of a search', () => {
  it('go out as names, whether given as names, codes or aliases', async () => {
    const countries = [
      'FRA',
      'vn',
      'UK',
      'OWID_WRL',
      'owid_eur',
      'Czech Republic',
      'cote d’ivoire',
    ];
    const found = await done(search({ countries }));
    const names = [
      'France',
      'Vietnam',
      'United Kingdom',
      'World',
      'Europe',
      'Czechia',
      "Cote d'Ivoire",
    ];
    expect(sentParameters()[0]).toMatchObject({
      countries: names.join('~'),
      requireAllCountries: 'false',
    });
    expect(found.countries).toEqual(names.map((name) => ({ isKnown: true, name })));
  });

  it('go out once each', async () => {
    const found = await done(
      search({ countries: ['FRA', 'France', ' france ', 'Scotland', 'scotland'] }),
    );
    expect(found.countries.map(({ name }) => name)).toHaveLength(2);
    expect(sentParameters()[0]?.countries?.split('~')[0]).toBe('France');
  });

  it('pass through under a name the table does not know, and are marked', async () => {
    const found = await done(search({ countries: ['France', '  Ember   region '] }));
    expect(found.countries).toEqual([
      { isKnown: true, name: 'France' },
      { isKnown: false, name: 'Ember region' },
    ]);
    expect(sentParameters()[0]?.countries).toBe('France~Ember region');
  });

  it.each([
    ['Guinea\u2013Bissau', 'Guinea-Bissau', true],
    // Not in the table, so all but the punctuation goes out as it was written.
    ['Ember\u2013R\u00e9gion X', 'Ember-R\u00e9gion X', false],
    ['Em\u00adber\u200b Region', 'Ember Region', false],
    ['People\u2019s\u00a0 Region\u2011ONE', "People's Region-ONE", false],
  ])('go out with plain punctuation: %j', async (input, name, isKnown) => {
    const found = await done(search({ countries: [input] }));
    expect(sentParameters()[0]?.countries).toBe(name);
    expect(found.countries).toEqual([{ isKnown, name }]);
  });

  it.each([
    ['sub-saharan africa', 'Sub-Saharan Africa'],
    ['Sub\u2013Saharan  \u00c1frica', 'Sub-Saharan Africa'],
    ['mena', 'MENA'],
    [
      'europe, northern america, australia and new zealand (un sdg)',
      'Europe, Northern America, Australia and New Zealand  (UN SDG)',
    ],
    // Two spellings, of which the first is on more charts.
    ['ARAB WORLD', 'Arab world'],
    ['eastern mediterranean', 'Eastern Mediterranean'],
    ['small island developing states (sids)', 'Small Island Developing States (SIDS)'],
    // Written exactly as some charts have it, so those are the charts meant.
    ['Arab World', 'Arab World'],
    ['Small island developing states (SIDS)', 'Small island developing states (SIDS)'],
  ])('go out as the list of groups spells them: %j', async (input, name) => {
    const found = await done(search({ countries: [input] }));
    expect(sentParameters()[0]?.countries).toBe(name);
    expect(found.countries).toEqual([{ isKnown: true, name }]);
  });

  it.each([
    ['OECD', 'OECD countries~OECD', ['OECD countries', 'OECD']],
    ['oecd', 'OECD countries~OECD', ['OECD countries', 'OECD']],
    ['EU-27', 'European Union (27)~EU-27', ['European Union (27)', 'EU-27']],
    ['Global', 'World~Global', ['World', 'Global']],
    ['OECD countries', 'OECD countries', ['OECD countries']],
    // No chart has this one as a name.
    ['EU27', 'European Union (27)', ['European Union (27)']],
  ])('go out under both names when charts also have the alias: %j', async (input, sent, names) => {
    const found = await done(search({ countries: [input] }));
    expect(sentParameters()[0]).toMatchObject({ countries: sent, requireAllCountries: 'false' });
    expect(found.countries).toEqual(names.map((name) => ({ isKnown: true, name })));
  });

  it('go out under one name when a chart has to cover them all', async () => {
    await done(search({ countries: ['OECD', 'France'], requireAllCountries: true }));
    expect(sentParameters()[0]?.countries).toBe('OECD countries~France');
  });

  it('go out once each when several aliases stand for one name', async () => {
    const found = await done(search({ countries: ['european union', 'EU-27'] }));
    expect(found.countries.map(({ name }) => name)).toEqual([
      ...['European Union (27)', 'European Union', 'EU-27'],
    ]);
  });

  it('are blank or a code whatever invisible characters they hold', async () => {
    await done(search({ countries: ['\u200b', ' \u00ad '] }));
    expect(sentParameters()[0]).not.toHaveProperty('countries');
    const error = await failed(search({ countries: ['Z\u200bZZ'] }));
    expect(error.data).toMatchObject({ codes: ['ZZZ'], reason: 'unknown_country' });
  });

  it('are two when a tilde, which separates them in the request, stands between', async () => {
    const found = await done(search({ countries: ['France~DEU'] }));
    expect(found.countries.map(({ name }) => name)).toEqual(['France', 'Germany']);
  });

  it('are left out when blank, and then there is no filter', async () => {
    const { hits } = await done(search({ countries: ['', '  '], requireAllCountries: true }));
    expect(sentParameters()[0]).not.toHaveProperty('countries');
    expect(sentParameters()[0]).not.toHaveProperty('requireAllCountries');
    expect(hits[0]?.matchedCountries).toBeUndefined();
  });

  it('are refused together when they look like codes and are none, before any request', async () => {
    const error = await failed(search({ countries: ['ZZZ', 'FRA', 'qq', 'OWID_XYZ'] }));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { codes: ['ZZZ', 'qq', 'OWID_XYZ'], reason: 'unknown_country' },
    });
    for (const code of ['ZZZ', 'qq', 'OWID_XYZ']) expect(error.message).toContain(code);
    expect(error.message).not.toContain('FRA');
    expect(upstream.requests).toHaveLength(0);
  });

  it.each(['Tea', 'Ankh_large', 'Zz'])(
    'are not taken for a code when written like %s',
    async (name) => {
      const found = await done(search({ countries: [name] }));
      expect(found.countries).toEqual([{ isKnown: false, name }]);
    },
  );

  it('are named on each hit that covers them, as the chart spells them', async () => {
    upstream.on(
      CHARTS,
      page([
        { availableEntities: ['Côte d’Ivoire', 'France', 'Peru'], slug: 'a', type: 'chart' },
        { availableEntities: ['Peru'], slug: 'b', type: 'chart' },
      ]),
    );
    const { hits } = await done(search({ countries: ['FRA', 'CIV', 'VNM'] }));
    expect(hits.map(({ matchedCountries }) => matchedCountries)).toEqual([
      ['Côte d’Ivoire', 'France'],
      [],
    ]);
  });

  it('are found on a hit that spells them with another dash', async () => {
    upstream.on(
      CHARTS,
      page([
        { availableEntities: ['Ember\u2013region', 'Ember region'], slug: 'a', type: 'chart' },
      ]),
    );
    const { hits } = await done(search({ countries: ['ember-region'] }));
    expect(hits[0]?.matchedCountries).toEqual(['Ember\u2013region']);
  });
});

describe('the topic of a search', () => {
  it.each([
    ['energy', 'Energy'],
    [' LIFE expectancy ', 'Life Expectancy'],
    // The one name that contains the separator of the list.
    ['living conditions, community and wellbeing', 'Living Conditions, Community and Wellbeing'],
    ['COVID\u201119', 'COVID-19'],
    ['covid\u201319', 'COVID-19'],
    ['Women\u2019s Rights', "Women's Rights"],
    [
      'Living\u200b Con\u00additions,\u00a0 Community and Wellbeing\u200e',
      'Living Conditions, Community and Wellbeing',
    ],
    // The last of the list.
    ['working\u200b hours', 'Working Hours'],
  ])('given as %j is sent again as the upstream lists it', async (topic, listed) => {
    upstream.on(CHARTS, refusedTopic, jsonFixture('search-measles.json'));
    const { hits } = await done(search({ query: 'x', topic }));
    expect(hits).toHaveLength(3);
    expect(sentParameters().map(({ topics }) => topics)).toEqual([topic, listed]);
    expect(sentParameters()[1]?.q).toBe('x');
  });

  it('that is unknown fails with every name there is, without a second request', async () => {
    upstream.on(CHARTS, refusedTopic);
    const error = await failed(search({ topic: 'Bogus' }));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unknown_topic', topic: 'Bogus' },
    });
    for (const text of [error.message, String(error.data?.availableTopics)]) {
      expect(text).toContain('Access to Energy');
      expect(text).toContain('Living Conditions, Community and Wellbeing');
    }
    expect(upstream.requests).toHaveLength(1);
  });

  it.each(['\u200b', ',', 'Covid 19', 'Energy, Energy', 'Energ', 'nergy', '-19'])(
    'that is only near one of them, or nothing at all, is unknown: %j',
    async (topic) => {
      upstream.on(CHARTS, refusedTopic);
      const error = await failed(search({ topic }));
      expect(error.data).toMatchObject({ reason: 'unknown_topic', topic });
      expect(upstream.requests).toHaveLength(1);
    },
  );

  it.each(['Community and Wellbeing', 'Energy'])(
    'ends when %s is refused although it reads as listed',
    async (topic) => {
      upstream.on(CHARTS, refusedTopic);
      expect((await failed(search({ topic }))).data).toMatchObject({ reason: 'unknown_topic' });
      expect(upstream.requests.length).toBeLessThanOrEqual(2);
    },
  );

  it('is not blamed for another refusal', async () => {
    const invalid = json({ details: 'secret', error: 'Invalid page parameter' }, { status: 400 });
    for (const reply of [invalid, status(400, {}, 'secret')]) {
      upstream.on(CHARTS, reply);
      const error = await failed(search({ topic: 'Energy' }));
      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data).not.toHaveProperty('reason');
      expectOwnWords(error);
    }
  });
});

describe('an indicator search', () => {
  it('asks the search host for a number of hits', async () => {
    await done(service.searchIndicators('child mortality & sex', 3, newCall()));
    const [request] = upstream.requests;
    expect(request?.url.origin).toBe('https://search.owid.io');
    expect(sentParameters()).toEqual([{ limit: '3', q: 'child mortality & sex' }]);
  });

  it('reads each hit with its score unchanged, and leaves out what is blank', async () => {
    const hits = await done(service.searchIndicators('child mortality', 3, newCall()));
    expect(hits).toHaveLength(3);
    expect(hits[1]).toEqual({
      catalogPath:
        'grapher/un/2024-07-12/un_wpp/mortality_rate#mortality_rate__sex_all__age_0_4__variant_estimates',
      chartCount: 4,
      dataset: 'indicator:950974',
      description: 'Share of children who die before reaching the age of 5.',
      popularity: 0.66467,
      score: 0.8961844444274902,
      title: 'Child mortality rate - Sex: all - Variant: estimates',
    });
    expect(hits[0]).toMatchObject({
      chartCount: 0,
      dataset: 'indicator:1027764',
      description: undefined,
      popularity: 0,
    });
  });

  it('takes the glossary links out of a description', async () => {
    upstream.on(INDICATORS, jsonFixture('indicator-search-glossary.json'));
    const [hit] = await done(service.searchIndicators('solar', 1, newCall()));
    expect(hit?.description).toBe('Measured as a percentage of total energy supply.');
  });

  it('takes a hit with only an ID', async () => {
    upstream.on(INDICATORS, json({ results: [{ indicator_id: 7, title: null }] }));
    const hits = await done(service.searchIndicators('x', 1, newCall()));
    expect(JSON.parse(JSON.stringify(hits))).toEqual([{ dataset: 'indicator:7' }]);
  });
});

describe('a search the upstream does not answer', () => {
  const both = [
    ['charts', CHARTS, () => search({ topic: 'Energy' })],
    ['indicators', INDICATORS, () => service.searchIndicators('x', 5, newCall())],
  ] as const;

  it.each(both)('for %s says so, and never blames a dataset', async (_, path, run) => {
    const { results: __, ...headless } = fixtureJson('search-none.json');
    const replies: Reply[] = [
      status(503, {}, 'secret'),
      blockedByEdge,
      notPublished,
      json(headless),
      json({ detail: 'secret' }, { status: 422 }),
    ];
    for (const reply of replies) {
      upstream.on(path, reply);
      const error = await failed(run());
      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data).not.toHaveProperty('reason');
      expectOwnWords(error);
    }
  });

  it.each(both)('for %s passes on how long to wait after a 429', async (_, path, run) => {
    upstream.on(path, status(429, { 'retry-after': '30' }));
    expect(await failed(run())).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 30 },
    });
  });

  it('ends with the call when it is cancelled', async () => {
    const caller = new AbortController();
    upstream.on(CHARTS, silence);
    setTimeout(() => caller.abort(), 100);
    const error = await failed(search({}, newCall(caller.signal)));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(upstream.requests[0]?.signal.aborted).toBe(true);
  });
});
