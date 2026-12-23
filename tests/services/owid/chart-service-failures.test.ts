/**
 * @fileoverview Tests for charts when part of the upstream fails: the two checks a load can go on
 * without, refusals, damaged files, and one request failing while the others are in flight.
 * @module tests/services/owid/chart-service-failures.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartService, type LoadedChart } from '@/services/owid/chart-service.js';
import { type ChartRef, formatDatasetRef, parseDatasetRef } from '@/services/owid/dataset-ref.js';
import { OwidClient } from '@/services/owid/owid-client.js';
import {
  csv,
  FakeUpstream,
  json,
  type Reply,
  redirect,
  silence,
  status,
} from '../../helpers/fake-upstream.js';
import {
  blockedByEdge,
  configPath,
  csvPath,
  delayed,
  fixtureJson,
  jsonFixture,
  lookupPath,
  metadataPath,
  newCall,
  noDimensions,
  notPublished,
  restrictedCsv,
  SOLAR,
  serveOwid,
} from '../../helpers/owid-site.js';
import { expectOwnWords } from '../../helpers/own-words.js';
import { done, failed, failOnUnhandledRejections } from '../../helpers/virtual-time.js';

const NOW = Date.UTC(2026, 11, 22, 12);
const UNCHECKED =
  'The view could not be checked for completeness. A globalstats_search_charts hit always carries the full view.';
const MISSPELLED = 'electricity-mix?frequency=annual&metric=share_of_generation&sourc=solar';

const down: Reply = status(503, {}, 'secret upstream stack');
const garbage: Reply = json({ dimensions: 'secret' });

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

const load = (dataset: string, call = newCall()): Promise<LoadedChart> =>
  charts.followRedirects(chart(dataset), (ref) => charts.load(ref, call));
const describeChart = (dataset: string, call = newCall()) => charts.describe(chart(dataset), call);

/** Seconds on the fake clock since the test began. */
const secondsPassed = () => (Date.now() - NOW) / 1000;

/** Paths whose request ended because this server gave it up. */
const abandoned = () =>
  upstream.requests.filter(({ signal }) => signal.aborted).map(({ url }) => url.pathname);

/** The upstream fills in a default for what it doesn't know, and repeats only the rest. */
function answerWithDefault(activeFilters: Record<string, string>): void {
  upstream
    .on(
      metadataPath('electricity-mix'),
      json({ ...fixtureJson('electricity-mix.metadata.json'), activeFilters }),
    )
    .on(
      csvPath('electricity-mix'),
      csv(['entity,code,year,total_generation__twh\nFrance,FRA,2000,532.56\n']),
    );
}

describe.each<[string, Reply]>([
  ['answers with a 404', noDimensions],
  ['answers with a 503', down],
  ['is blocked by the edge', blockedByEdge],
  ['sends another shape', garbage],
  ['never answers', silence],
])('when the dimension lookup %s', (_, reply) => {
  beforeEach(() => {
    upstream
      .on(lookupPath('electricity-mix'), reply)
      .on(lookupPath('life-expectancy'), reply)
      .on(lookupPath('no-such-chart'), reply);
  });

  it('serves a view the upstream confirms, and says that it was not checked', async () => {
    const loaded = await done(load(SOLAR));
    expect(formatDatasetRef(loaded.ref)).toBe(SOLAR);
    expect(loaded.table.rowCount).toBe(9);
    expect(loaded.notices).toEqual([UNCHECKED]);
    expect((await done(describeChart(SOLAR))).notices).toEqual([UNCHECKED]);
  });

  it('refuses a multi-view chart with no view, on the word of its config', async () => {
    const error = await failed(load('electricity-mix'));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { dataset: 'electricity-mix', reason: 'view_required', unset: [] },
    });
    expect(error.message).toContain('could not be listed');
  });

  it('describes such a chart as one whose dimensions are not known', async () => {
    const described = await done(describeChart('electricity-mix'));
    expect(described).toMatchObject({
      dimensions: [],
      isComplete: false,
      title: 'electricity-mix',
      unset: [],
    });
    expect(described.notices).toHaveLength(1);
    expect(described.notices[0]).toContain('could not be listed');
  });

  it('still refuses a parameter the upstream did not use', async () => {
    answerWithDefault({ frequency: 'annual', metric: 'share_of_generation' });
    const error = await failed(load(MISSPELLED));
    expect(error.data).toMatchObject({ dataset: 'electricity-mix', reason: 'unknown_view' });
    expect(error.message).toContain('does not take sourc');
  });

  it('serves a chart with one view without a word', async () => {
    const loaded = await done(load('life-expectancy'));
    expect(loaded).toMatchObject({ isViewChecked: true, notices: [] });
    expect(loaded.table.rowCount).toBe(20);
  });
});

describe('when the dimension lookup has no list', () => {
  it('calls a chart unknown only when the lookup answered', async () => {
    expect((await failed(load('no-such-chart'))).data).toMatchObject({
      reason: 'dataset_not_found',
    });
    // Its default view may be unpublished, which looks the same from the metadata.
    upstream.on(lookupPath('no-such-chart'), down);
    const error = await failed(load('no-such-chart'));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).not.toHaveProperty('reason');
    expectOwnWords(error);
  });

  it('says how long it waited for one that hangs, not how long a call may take', async () => {
    upstream.on(lookupPath('no-such-chart'), silence);
    const error = await failed(load('no-such-chart'));
    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    expect(error.message).toContain('15 seconds');
    expect(secondsPassed()).toBe(15);
  });

  it('keeps what the config says of a chart the lookup does not know', async () => {
    upstream.on(lookupPath('electricity-mix'), noDimensions);
    expect((await done(describeChart(SOLAR))).notices).toEqual([UNCHECKED]);
    expect((await done(describeChart(SOLAR))).notices).toEqual([UNCHECKED]);
    expect(upstream.sent(lookupPath('electricity-mix'))).toHaveLength(1);
    expect(upstream.sent(configPath('electricity-mix'))).toHaveLength(1);
  });

  it.each([
    ['fails', down],
    ['hangs', silence],
  ])('forgets everything concluded from one that %s', async (_, reply) => {
    upstream.on(lookupPath('electricity-mix'), reply);
    expect((await done(load(SOLAR))).isViewChecked).toBe(false);
    expect((await failed(load('electricity-mix'))).message).toContain('could not be listed');

    upstream.on(lookupPath('electricity-mix'), jsonFixture('electricity-mix.dimensions.json'));
    expect(await done(load(SOLAR))).toMatchObject({ isViewChecked: true, notices: [] });
    expect((await failed(load('electricity-mix'))).message).toContain('fossil (Fossil fuels)');
  });
});

describe('when the config check fails too', () => {
  it.each<[string, Reply]>([
    ['with a 503', down],
    ['at the edge', blockedByEdge],
    ['by hanging', silence],
  ])('%s, the load goes on with a notice', async (_, reply) => {
    for (const slug of ['electricity-mix', 'life-expectancy']) {
      upstream.on(lookupPath(slug), reply).on(configPath(slug), reply);
    }
    for (const dataset of [SOLAR, 'electricity-mix', 'life-expectancy']) {
      const loaded = await done(load(dataset));
      expect(loaded).toMatchObject({ isViewChecked: false, notices: [UNCHECKED] });
      expect(loaded.table.rowCount).toBeGreaterThan(0);
    }
  });

  it('takes 15 seconds for each at most, so the load ends within the call', async () => {
    upstream.on(lookupPath('life-expectancy'), silence).on(configPath('life-expectancy'), silence);
    expect((await done(load('life-expectancy'))).notices).toEqual([UNCHECKED]);
    expect(secondsPassed()).toBe(30);
  });

  it('counts the retries of the checks in those 15 seconds', async () => {
    const slow = delayed(9000, down);
    upstream.on(lookupPath('life-expectancy'), slow).on(configPath('life-expectancy'), slow);
    expect((await done(load('life-expectancy'))).notices).toEqual([UNCHECKED]);
    expect(secondsPassed()).toBeLessThanOrEqual(30);
  });

  it('checks again on the next call', async () => {
    upstream.on(lookupPath('electricity-mix'), down).on(configPath('electricity-mix'), down);
    expect((await done(describeChart('electricity-mix'))).isComplete).toBe(true);
    serveOwid(upstream);
    expect((await done(describeChart('electricity-mix'))).isComplete).toBe(false);
  });
});

describe('a refusal', () => {
  it('of the values in JSON is the producer’s, and names the page to view them on', async () => {
    const error = await failed(load('homicide-rate'));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.Forbidden,
      data: {
        dataset: 'homicide-rate',
        reason: 'not_redistributable',
        url: 'https://ourworldindata.org/grapher/homicide-rate',
      },
    });
    expect(error.message).toContain('https://ourworldindata.org/grapher/homicide-rate');
    expect(upstream.sent(csvPath('homicide-rate'))).toHaveLength(1);
  });

  it.each([
    ['values', csvPath],
    ['metadata', metadataPath],
  ])('of the %s in HTML is the edge’s, and says nothing of the producer', async (_, path) => {
    upstream.on(path('life-expectancy'), blockedByEdge);
    const error = await failed(load('life-expectancy'));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false },
    });
    expect(error.data).not.toHaveProperty('reason');
    expect(error.message).toContain('says nothing about the dataset');
  });

  it('of a default no one chose does not hide that a view is missing', async () => {
    upstream.on(csvPath('electricity-mix'), restrictedCsv);
    expect((await failed(load('electricity-mix'))).data).toMatchObject({
      reason: 'view_required',
    });
  });
});

describe('a file of values', () => {
  it('that is missing beside metadata that is not says so', async () => {
    upstream.on(csvPath('life-expectancy'), notPublished);
    const error = await failed(load('life-expectancy'));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.message).toContain('has no file for it');
  });

  it('over 64 MB is refused with the address to download it from', async () => {
    upstream.on(csvPath('life-expectancy'), csv([new Uint8Array(64 * 1024 * 1024 + 1)]));
    const error = await failed(load('life-expectancy'));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { dataset: 'life-expectancy', reason: 'dataset_too_large' },
    });
    expect(error.message).toContain('64 MB');
    expect(error.message).toContain('https://ourworldindata.org/grapher/life-expectancy.csv');
    expect(upstream.sent(csvPath('life-expectancy'))).toHaveLength(1);
  });

  it('for another chart than its metadata is never read as this one', async () => {
    upstream.on(
      csvPath('life-expectancy'),
      redirect('/grapher/maternal-mortality.csv?useColumnShortNames=true', 302),
    );
    const error = await failed(load('life-expectancy'));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.message).toContain('for another dataset');
    expect(upstream.sent(csvPath('life-expectancy'))).toHaveLength(3);
  });

  const header = 'entity,code,year,life_expectancy_0';
  it.each([
    ['cut short in a row', `${header}\nFrance,FRA,2000,70\nFran`],
    ['with an open quote', `${header}\n"France,FRA,2000,70\n`],
    ['that is JSON inside', '{"error":"secret"}'],
    ['with columns its metadata does not have', 'entity,code,year,a,b\nFrance,FRA,2000,1,2\n'],
  ])('%s is asked for again, then given up', async (_, text) => {
    upstream.on(csvPath('life-expectancy'), csv([text]));
    const error = await failed(load('life-expectancy'));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: true },
    });
    expectOwnWords(error);
    expect(upstream.sent(csvPath('life-expectancy'))).toHaveLength(3);
  });

  it('that comes whole the second time is served', async () => {
    const whole = `${header}\nFrance,FRA,2000,70\n`;
    upstream.on(csvPath('life-expectancy'), csv([`${header}\nFran`]), csv([whole]));
    expect((await done(load('life-expectancy'))).table.rowCount).toBe(1);
  });

  it.each([
    ['two values for one key', `${header}\nFrance,FRA,2000,70\nFrance,FRA,2000,71\n`, 'one entity'],
    ['text among numbers', `${header}\nFrance,FRA,2000,secret\n`, 'Row 2'],
    ['a time of another kind', `${header}\nFrance,FRA,2000-01,70\n`, 'not a year'],
    ['no entity', `${header}\n,FRA,2000,70\n`, 'Row 2'],
    ['a column twice', `${header},life_expectancy_0\nFrance,FRA,2000,1,2\n`, 'same name'],
    ['an unknown unit of time', 'entity,code,hour,life_expectancy_0\nFrance,FRA,1,7\n', 'unit'],
  ])('with %s fails at once, since it will not change', async (_, text, said) => {
    upstream.on(csvPath('life-expectancy'), csv([text]));
    const error = await failed(load('life-expectancy'));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { dataset: 'life-expectancy' },
    });
    expect(error.message).toContain(said);
    expectOwnWords(error);
    expect(upstream.sent(csvPath('life-expectancy'))).toHaveLength(1);
  });
});

describe('a failure while other requests are in flight', () => {
  /** A download that has begun and doesn't end. */
  const stalled = csv(['entity,code,year,life_expectancy_0\n'], 'stalls');

  it.each<[string, Reply, object]>([
    ['a 503', down, { code: JsonRpcErrorCode.ServiceUnavailable }],
    [
      'a 429',
      status(429),
      { code: JsonRpcErrorCode.RateLimited, data: { reason: 'rate_limited' } },
    ],
    ['another shape', json({ chart: 1 }), { code: JsonRpcErrorCode.ServiceUnavailable }],
    ['a refusal', blockedByEdge, { code: JsonRpcErrorCode.ServiceUnavailable }],
  ])('of the metadata, with %s, ends the load and the rest', async (_, reply, expected) => {
    upstream
      .on(metadataPath('life-expectancy'), reply)
      .on(lookupPath('life-expectancy'), silence)
      .on(csvPath('life-expectancy'), stalled);
    const error = await failed(load('life-expectancy'));
    expect(error).toMatchObject(expected);
    expectOwnWords(error);
    // It came of the metadata's own retries, not of a check that ran out of its 15 seconds.
    expect(secondsPassed()).toBeLessThan(15);
    expect(abandoned()).toEqual(
      expect.arrayContaining([lookupPath('life-expectancy'), csvPath('life-expectancy')]),
    );
  });

  it('is not needed when the lookup alone can settle the view', async () => {
    upstream.on(metadataPath('electricity-mix'), silence).on(csvPath('electricity-mix'), stalled);
    expect((await failed(load('electricity-mix'))).data).toMatchObject({
      reason: 'view_required',
    });
    expect(secondsPassed()).toBe(0);
    expect(abandoned()).toEqual(
      expect.arrayContaining([metadataPath('electricity-mix'), csvPath('electricity-mix')]),
    );
  });

  it('of the values waits for the view, which explains it better', async () => {
    upstream
      .on(csvPath('electricity-mix'), down)
      .on(metadataPath('electricity-mix'), delayed(5000, notPublished));
    const error = await failed(
      load('electricity-mix?frequency=annual&metric=net_imports&source=solar'),
    );
    expect(error.data).toMatchObject({ reason: 'unknown_view' });
  });

  it('of the values alone is reported as it is', async () => {
    upstream.on(csvPath('life-expectancy'), down);
    const error = await failed(load('life-expectancy'));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.message).toContain('503');
    expectOwnWords(error);
  });

  it.each<[string, Reply]>([
    ['a 503', down],
    ['a 404', notPublished],
  ])('is not kept: %s is asked for again by the next call', async (_, reply) => {
    upstream.on(metadataPath('life-expectancy'), reply).on(csvPath('life-expectancy'), reply);
    await failed(load('life-expectancy'));
    serveOwid(upstream);
    expect((await done(load('life-expectancy'))).table.rowCount).toBe(20);
  });
});

describe('a cancelled call', () => {
  it('stops every request at once and is never reported as anything else', async () => {
    const caller = new AbortController();
    for (const path of [metadataPath, csvPath, lookupPath]) {
      upstream.on(path('life-expectancy'), silence);
    }
    for (const read of [load, describeChart]) {
      const reading = failed(read('life-expectancy', newCall(caller.signal)));
      setTimeout(() => caller.abort(new Error('secret')), 1000);
      const error = await reading;
      expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
      expectOwnWords(error);
    }
    expect(abandoned()).toHaveLength(upstream.requests.length);
    expect(secondsPassed()).toBeLessThan(15);
  });

  it('during a check is not taken for a failure of the upstream', async () => {
    const caller = new AbortController();
    upstream.on(lookupPath('life-expectancy'), silence);
    setTimeout(() => caller.abort(), 1000);
    const error = await failed(load('life-expectancy', newCall(caller.signal)));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
