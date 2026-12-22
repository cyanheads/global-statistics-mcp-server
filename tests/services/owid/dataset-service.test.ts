/**
 * @fileoverview Tests for loading any `dataset` value: what a result carries, one download for every
 * caller, how long tables are kept, and how many load at once.
 * @module tests/services/owid/dataset-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartService } from '@/services/owid/chart-service.js';
import { type DatasetLoad, DatasetService } from '@/services/owid/dataset-service.js';
import { IndicatorService } from '@/services/owid/indicator-service.js';
import { type OwidCall, OwidClient } from '@/services/owid/owid-client.js';
import { errorResult } from '../../helpers/error-result.js';
import { csv, FakeUpstream, type Reply, silence, status } from '../../helpers/fake-upstream.js';
import {
  configPath,
  csvFixture,
  csvPath,
  delayed,
  jsonFixture,
  lookupPath,
  metadataPath,
  newCall,
  notPublished,
  recordPath,
  SOLAR,
  serveOwid,
  valuesPath,
} from '../../helpers/owid-site.js';
import { tableRows } from '../../helpers/table-rows.js';
import { done, failed, failOnUnhandledRejections, quiet } from '../../helpers/virtual-time.js';

const NOW = Date.UTC(2026, 11, 22, 12);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const UNCHECKED =
  'The view could not be checked for completeness. A globalstats_search_charts hit always carries the full view.';

const down: Reply = status(503);

let upstream: FakeUpstream;
let datasets: DatasetService;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  upstream = serveOwid(new FakeUpstream().install());
  const client = new OwidClient({ version: '1.2.3' });
  datasets = new DatasetService(new ChartService(client), new IndicatorService(client));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

failOnUnhandledRejections();

const load = (dataset: string, call: OwidCall = newCall()) => datasets.load(dataset, call);

/** Requests a load adds to those already sent. */
async function added(dataset: string): Promise<string[]> {
  const before = upstream.requests.length;
  await done(load(dataset));
  return upstream.requests.slice(before).map(({ url }) => url.pathname);
}

describe('a loaded dataset', () => {
  it('says what it is, where it is published and when it was read', async () => {
    const { dataset, ...outcome } = await done(load('maternal-mortality'));
    expect(outcome).toEqual({ notices: [] });
    expect(dataset).toMatchObject({
      dataset: 'maternal-mortality',
      retrievedAt: '2026-12-22T12:00:00.000Z',
      title: 'Maternal mortality ratio',
      url: 'https://ourworldindata.org/grapher/maternal-mortality',
    });
    expect(dataset.note).toMatch(/^Prior to 1985/);
    expect(dataset.subtitle).toMatch(/^Estimated number of women/);
    expect(dataset.table.rowCount).toBe(10);
  });

  it('keeps the view of a chart in its name and its address', async () => {
    const shuffled = 'electricity-mix?source=solar&metric=share_of_generation&frequency=annual';
    const { dataset, redirectedFrom } = await done(load(shuffled));
    expect(dataset.dataset).toBe(SOLAR);
    expect(dataset.url).toBe(`https://ourworldindata.org/grapher/${SOLAR}`);
    expect(redirectedFrom).toBeUndefined();
  });

  it('is an indicator’s, under its title', async () => {
    const { dataset, notices } = await done(load('1118466'));
    expect(notices).toEqual([]);
    expect(dataset).toMatchObject({
      dataset: 'indicator:1118466',
      ref: { id: 1118466, kind: 'indicator' },
      title: 'Life expectancy',
    });
  });

  it('has the same rows, column and wording from an indicator as from its chart', async () => {
    const [indicator, chart] = await done(
      Promise.all([load('indicator:1118466'), load('life-expectancy')]),
    );
    const rows = tableRows(indicator.dataset.table);
    expect(rows).toHaveLength(20);
    expect(rows).toEqual(tableRows(chart.dataset.table));
    expect(rows[4]).toEqual(['France', '1816', 40.1]);
    expect(indicator.dataset.table.entities).toEqual(chart.dataset.table.entities);
    expect(indicator.dataset.table.timeAxis).toEqual(chart.dataset.table.timeAxis);

    const words = ({ dataset }: DatasetLoad) => {
      const [column] = dataset.table.columns;
      const { citation, description, lastUpdated, name, role, timespan, title, unit, valueType } =
        column ?? {};
      return { citation, description, lastUpdated, name, role, timespan, title, unit, valueType };
    };
    expect(words(indicator)).toEqual(words(chart));
    expect(words(indicator)).toMatchObject({
      citation:
        'Riley (2005); Zijdeman et al. (2015); HMD (2025); UN WPP (2024) – with major processing by Our World in Data',
      name: 'life_expectancy_0',
      unit: 'years',
    });
  });
});

describe('an input', () => {
  it('copied from the site loses its selection, with a word on how to make it here', async () => {
    const link =
      'https://ourworldindata.org/grapher/Life-Expectancy.csv?tab=chart&country=~FRA&time=2000';
    const { dataset, notices, redirectedFrom } = await done(load(link));
    expect(dataset.dataset).toBe('life-expectancy');
    expect(redirectedFrom).toBeUndefined();
    expect(notices).toEqual([
      'The country and time selection in the link was not applied. Choose places and times with the inputs of the data tools.',
    ]);
  });

  it('copied from the site without a selection needs no word', async () => {
    const link = 'https://ourworldindata.org/grapher/life-expectancy?tab=chart&utm_source=x';
    expect((await done(load(link))).notices).toEqual([]);
  });

  it('carries both kinds of notice when there are two', async () => {
    upstream.on(lookupPath('electricity-mix'), down);
    const { notices } = await done(load(`grapher/${SOLAR}&country=~FRA`));
    expect(notices).toHaveLength(2);
    expect(notices[0]).toContain('country');
    expect(notices[1]).toBe(UNCHECKED);
  });

  it.each([
    ['', undefined],
    ['solar power share', undefined],
    ['https://ourworldindata.org/explorers/energy', 'An explorer page is not a chart'],
    ['https://ourworldindata.org/energy', '/grapher/'],
    ['https://example.com/grapher/life-expectancy', 'ourworldindata.org'],
    ['electricity-mix?source=solar&source=wind', 'two different choices'],
    ['indicator:0', 'whole number'],
  ])('of %j is refused before any request', async (input, said) => {
    const error = await failed(load(input));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { dataset: input, reason: 'invalid_dataset' },
    });
    if (said) expect(error.message).toContain(said);
    expect((await errorResult(error)).text).toContain('globalstats_search_charts');
    expect(upstream.requests).toHaveLength(0);
  });

  it.each([
    ['no-such-chart', 'no-such-chart'],
    ['indicator:99999999', 'indicator:99999999'],
  ])('of %s that names nothing is not found', async (input, dataset) => {
    expect(await failed(load(input))).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { dataset, reason: 'dataset_not_found' },
    });
  });
});

describe('a renamed chart', () => {
  it('shares one table with its new name, whichever comes first', async () => {
    const old = await done(load('share-electricity-solar'));
    expect(old.redirectedFrom).toBe('share-electricity-solar');
    expect(old.dataset.dataset).toBe(SOLAR);

    const before = upstream.requests.length;
    const current = await done(load(SOLAR));
    expect(current.dataset).toBe(old.dataset);
    expect(current.redirectedFrom).toBeUndefined();
    const again = await done(load('share-electricity-solar'));
    expect(again.dataset).toBe(old.dataset);
    expect(again.redirectedFrom).toBe('share-electricity-solar');
    expect(upstream.requests).toHaveLength(before);
  });

  it('shares the download when both names are asked for at once', async () => {
    const [old, current] = await done(Promise.all([load('share-electricity-solar'), load(SOLAR)]));
    expect(old.dataset).toBe(current.dataset);
    expect(old.redirectedFrom).toBe('share-electricity-solar');
    expect(current.redirectedFrom).toBeUndefined();
  });

  it('is served within its 45 seconds when the lookup and the config check hang', async () => {
    for (const slug of ['share-electricity-solar', 'electricity-mix']) {
      upstream.on(lookupPath(slug), silence).on(configPath(slug), silence);
    }
    const { dataset, notices } = await done(load('share-electricity-solar'));
    expect(dataset.dataset).toBe(SOLAR);
    expect(notices).toEqual([UNCHECKED]);
  });
});

describe('calls for one dataset at the same time', () => {
  it('share one set of requests and one table', async () => {
    const [first, ...rest] = await done(
      Promise.all(Array.from({ length: 5 }, () => load('life-expectancy'))),
    );
    for (const other of rest) expect(other.dataset).toBe(first?.dataset);
    expect(upstream.requests).toHaveLength(4);
  });

  it.each([
    ['life-expectancy', csvPath('life-expectancy'), csvFixture('life-expectancy.csv')],
    ['indicator:1118466', valuesPath(1118466), jsonFixture('indicator-1118466.data.json')],
  ])('for %s let one cancel and another run out of time', async (dataset, path, reply) => {
    upstream.on(path, delayed(5000, reply));
    const leaver = new AbortController();
    setTimeout(() => leaver.abort(), 1000);
    let wasStopped: boolean | undefined;
    setTimeout(() => {
      wasStopped = upstream.sent(path)[0]?.signal.aborted;
    }, 4000);
    const [left, late, served] = await done(
      Promise.allSettled([
        load(dataset, newCall(leaver.signal)),
        load(dataset, { ...newCall(), deadlineAt: NOW + 2000 }),
        load(dataset),
      ]),
    );
    expect(left).toMatchObject({ reason: { code: JsonRpcErrorCode.RequestCancelled } });
    expect(late).toMatchObject({ reason: { code: JsonRpcErrorCode.Timeout } });
    if (served.status === 'rejected') throw served.reason;
    expect(served.value.dataset.table.rowCount).toBe(20);
    expect(upstream.sent(path)).toHaveLength(1);
    expect(wasStopped).toBe(false);
  });

  it('stop the download only when the last of them cancels', async () => {
    const path = csvPath('life-expectancy');
    upstream.on(path, csv(['entity,code,year,life_expectancy_0\n'], 'stalls'));
    const [first, second] = [new AbortController(), new AbortController()];
    const settled = Promise.allSettled([
      load('life-expectancy', newCall(first.signal)),
      load('life-expectancy', newCall(second.signal)),
    ]);
    await quiet();
    first.abort();
    await quiet();
    expect(upstream.sent(path)[0]?.signal.aborted).toBe(false);

    second.abort();
    const outcomes = await done(settled);
    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({ reason: { code: JsonRpcErrorCode.RequestCancelled } });
    }
    expect(upstream.sent(path)[0]?.signal.aborted).toBe(true);

    serveOwid(upstream);
    expect((await done(load('life-expectancy'))).dataset.table.rowCount).toBe(20);
  });

  it('keep a new name going when the call for the old one cancels', async () => {
    upstream.on(csvPath('electricity-mix'), delayed(3000, csvFixture('electricity-mix.solar.csv')));
    const leaver = new AbortController();
    setTimeout(() => leaver.abort(), 1000);
    const [old, current] = await done(
      Promise.allSettled([load('share-electricity-solar', newCall(leaver.signal)), load(SOLAR)]),
    );
    expect(old).toMatchObject({ reason: { code: JsonRpcErrorCode.RequestCancelled } });
    expect(current).toMatchObject({ status: 'fulfilled', value: { dataset: { dataset: SOLAR } } });
  });

  it('start nothing for a call that was cancelled before', async () => {
    const error = await failed(load('life-expectancy', newCall(AbortSignal.abort())));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(upstream.requests).toHaveLength(0);
  });

  it('all get the error when the one download fails, and the next call tries again', async () => {
    upstream.on(csvPath('life-expectancy'), down);
    const outcomes = await done(
      Promise.allSettled([load('life-expectancy'), load('life-expectancy')]),
    );
    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({ reason: { code: JsonRpcErrorCode.ServiceUnavailable } });
    }
    expect(upstream.sent(csvPath('life-expectancy'))).toHaveLength(3);
    serveOwid(upstream);
    expect(await added('life-expectancy')).toContain(csvPath('life-expectancy'));
  });
});

describe('a table', () => {
  it.each([
    ['life-expectancy', csvPath('life-expectancy')],
    ['indicator:1118466', valuesPath(1118466)],
  ])('of %s is kept for an hour, with the time it was read', async (dataset, path) => {
    const first = await done(load(dataset));
    vi.setSystemTime(NOW + HOUR_MS - MINUTE_MS);
    const kept = await done(load(dataset));
    expect(kept.dataset).toBe(first.dataset);
    expect(kept.dataset.retrievedAt).toBe('2026-12-22T12:00:00.000Z');

    vi.setSystemTime(NOW + HOUR_MS + MINUTE_MS);
    const reread = await done(load(dataset));
    expect(reread.dataset.retrievedAt).toBe('2026-12-22T13:01:00.000Z');
    expect(upstream.sent(path)).toHaveLength(2);
  });

  it('is never read beside a record more than five minutes old', async () => {
    await done(load('indicator:1118466'));
    vi.setSystemTime(NOW + HOUR_MS + MINUTE_MS);
    expect((await added('indicator:1118466')).toSorted()).toEqual([
      valuesPath(1118466),
      recordPath(1118466),
    ]);
  });

  it('loaded with its view unchecked is kept, and checked again on every call', async () => {
    upstream.on(lookupPath('electricity-mix'), down);
    const first = await done(load(SOLAR));
    expect(first.notices).toEqual([UNCHECKED]);

    const second = await done(load(SOLAR));
    expect(second.dataset).toBe(first.dataset);
    expect(second.notices).toEqual([UNCHECKED]);
    expect(upstream.sent(csvPath('electricity-mix'))).toHaveLength(1);

    serveOwid(upstream);
    const third = await done(load(SOLAR));
    expect(third.dataset).toBe(first.dataset);
    expect(third.notices).toEqual([]);
    expect(upstream.sent(csvPath('electricity-mix'))).toHaveLength(1);
  });

  it('loaded for a chart with no view is refused once the dimensions are known', async () => {
    upstream.on(lookupPath('electricity-mix'), down).on(configPath('electricity-mix'), down);
    const first = await done(load('electricity-mix'));
    expect(first.notices).toEqual([UNCHECKED]);
    expect(first.dataset.title).toBe('Electricity generation');

    serveOwid(upstream);
    const error = await failed(load('electricity-mix'));
    expect(error.data).toMatchObject({ dataset: 'electricity-mix', reason: 'view_required' });
    expect(error.message).toContain('fossil (Fossil fuels)');
  });
});

describe('loads of different datasets', () => {
  const HEADER = 'entity,code,year,life_expectancy_0\n';
  const slugs = Array.from({ length: 6 }, (_, index) => `chart-${index}`);

  beforeEach(() => {
    for (const slug of slugs) {
      upstream
        .on(metadataPath(slug), jsonFixture('life-expectancy.metadata.json'))
        .on(configPath(slug), jsonFixture('maternal-mortality.config.json'))
        .on(lookupPath(slug), notPublished)
        .on(csvPath(slug), delayed(4000, csv([`${HEADER}France,FRA,2000,79.0438\n`])));
    }
  });

  it('run four at a time, and all are served', async () => {
    const loads = done(Promise.all(slugs.map((slug) => load(slug))));
    await quiet();
    const started = () => slugs.filter((slug) => upstream.sent(csvPath(slug)).length > 0);
    expect(started()).toHaveLength(4);
    expect((await loads).map(({ dataset }) => dataset.dataset)).toEqual(slugs);
    expect(started()).toHaveLength(6);
  });

  it('count their wait for a turn against their own deadline', async () => {
    const waiting = Promise.allSettled([
      ...slugs.slice(0, 4).map((slug) => load(slug)),
      load('chart-4', { ...newCall(), deadlineAt: NOW + 1000 }),
      load('chart-5'),
    ]);
    const outcomes = await done(waiting);
    expect(outcomes.map(({ status: state }) => state)).toEqual([
      ...Array(4).fill('fulfilled'),
      'rejected',
      'fulfilled',
    ]);
    expect(outcomes[4]).toMatchObject({ reason: { code: JsonRpcErrorCode.Timeout } });
    expect(upstream.sent(csvPath('chart-4'))).toHaveLength(0);
  });

  it('do not lock up when more old names than turns lead to one chart', async () => {
    const names = Array.from({ length: 8 }, (_, index) => `alias-${index}`);
    const target = `/grapher/electricity-mix`;
    const view = SOLAR.slice(SOLAR.indexOf('?'));
    for (const name of names) {
      upstream
        .on(metadataPath(name), status(301, { location: `${target}.metadata.json${view}` }))
        .on(csvPath(name), status(301, { location: `${target}.csv${view}` }))
        .on(lookupPath(name), notPublished);
    }
    const loads = await done(Promise.all(names.map((name) => load(name))));
    expect(new Set(loads.map(({ dataset }) => dataset)).size).toBe(1);
    expect(loads.map(({ redirectedFrom }) => redirectedFrom)).toEqual(names);
  });
});
