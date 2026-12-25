/**
 * @fileoverview Tests for single indicators: what a record says, how its values become a table, a
 * batch of records with one missing, and what several of them cover together.
 * @module tests/services/owid/indicator-service.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Coverage, coverageOf, IndicatorService } from '@/services/owid/indicator-service.js';
import { OwidClient } from '@/services/owid/owid-client.js';
import { readAxisLabel, type TimeKind } from '@/services/owid/periods.js';
import {
  csv,
  FakeUpstream,
  json,
  type Reply,
  silence,
  status,
} from '../../helpers/fake-upstream.js';
import {
  blockedByEdge,
  fixtureJson,
  newCall,
  notFoundPage,
  recordPath,
  serveOwid,
  valuesPath,
} from '../../helpers/owid-site.js';
import { expectOwnWords } from '../../helpers/own-words.js';
import { tableRows } from '../../helpers/table-rows.js';
import { done, failed, failOnUnhandledRejections } from '../../helpers/virtual-time.js';

const NOW = Date.UTC(2026, 11, 22, 12);
const MINUTE_MS = 60_000;
const LIFE_EXPECTANCY = 1118466;
const MATERNAL_MORTALITY = 1325528;

const down: Reply = status(503, {}, 'secret upstream stack');
/** What the API answers for values a producer doesn't let it share: a plain sentence. */
const restricted: Reply = status(
  403,
  { 'content-type': 'text/plain;charset=UTF-8' },
  'Data for this indicator can not be shared.',
);

let upstream: FakeUpstream;
let indicators: IndicatorService;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  upstream = serveOwid(new FakeUpstream().install());
  indicators = new IndicatorService(new OwidClient({ version: '1.2.3' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

failOnUnhandledRejections();

const load = (id: number, call = newCall()) => indicators.load({ id, kind: 'indicator' }, call);
const record = (id: number, call = newCall()) => indicators.record(id, call);

/** An indicator with the parts every record has, and whatever a test adds. */
function serve(id: number, fields: object, values?: object): void {
  upstream.on(
    recordPath(id),
    json({
      dimensions: {
        entities: {
          values: [
            { code: 'FRA', id: 3, name: 'France' },
            { code: null, id: 9, name: 'Africa (EI)' },
          ],
        },
        years: { values: [{ id: 0 }, { id: 7 }] },
      },
      id,
      name: 'Tests carried out',
      type: 'int',
      unit: 'thousand tests',
      ...fields,
    }),
  );
  upstream.on(valuesPath(id), json(values ?? { entities: [3], values: [1], years: [0] }));
}

describe('a record', () => {
  it('describes the indicator in the words a chart uses', async () => {
    const { column, isRedistributable, nextUpdate, processing, ref } = await done(
      record(LIFE_EXPECTANCY),
    );
    expect(ref).toEqual({ id: LIFE_EXPECTANCY, kind: 'indicator' });
    expect(column).toMatchObject({
      annotations: [],
      citation:
        'Riley (2005); Zijdeman et al. (2015); HMD (2025); UN WPP (2024) – with major processing by Our World in Data',
      indicatorId: LIFE_EXPECTANCY,
      lastUpdated: '2025-10-22',
      name: 'life_expectancy_0',
      role: 'observation',
      timespan: '1543-2023',
      title: 'Life expectancy',
      unit: 'years',
      valueType: 'number',
    });
    // The link to the site's glossary goes; the words stay.
    expect(column.description).toMatch(/^Period life expectancy is the number of years/);
    expect(processing).toMatch(/^This chart combines data from several sources/);
    expect(isRedistributable).toBe(true);
    // 365 days after the release has passed, so it says nothing of the next one.
    expect(nextUpdate).toBeUndefined();
  });

  it('lists its entities by name and its times in order', async () => {
    const { entities, timeAxis } = await done(record(LIFE_EXPECTANCY));
    expect(entities).toEqual([
      { code: 'OWID_AFR', kind: 'aggregate', name: 'Africa' },
      { code: 'FRA', kind: 'country', name: 'France' },
      { kind: 'aggregate', name: 'Less developed regions, excluding China' },
      { kind: 'aggregate', name: 'Less developed regions, excluding least developed countries' },
      { code: 'OWID_WRL', kind: 'aggregate', name: 'World' },
    ]);
    expect(timeAxis.kind).toBe('year');
    expect(timeAxis.periods.map(({ label }) => label)).toEqual([
      '1770',
      '1816',
      '1900',
      '1950',
      '2000',
      '2023',
    ]);
  });

  it('names each source once, although the file repeats some', async () => {
    const { producers } = await done(record(LIFE_EXPECTANCY));
    // The file lists eleven, seven of them the same edition of one publication.
    expect(producers.map(({ producer, title }) => `${producer}: ${title}`)).toEqual([
      'Human Mortality Database: Human Mortality Database',
      'United Nations: World Population Prospects',
      'United Nations: World Population Prospects – Interim Update',
      'Zijdeman et al.: Life Expectancy at birth',
      'James C. Riley: Estimates of Regional and Global Life Expectancy, 1800–2001',
    ]);
    expect(producers[0]).toMatchObject({
      accessed: '2025-10-22',
      license: { name: 'CC BY 4.0', url: 'https://www.mortality.org/Data/UserAgreement' },
      published: '2025-09-25',
      url: 'https://www.mortality.org/Data/ZippedDataFiles',
    });
  });

  it('carries its notes, and its next update while that is still to come', async () => {
    const { column, nextUpdate } = await done(record(MATERNAL_MORTALITY));
    expect(column.annotations).toHaveLength(1);
    expect(column.annotations[0]).toMatchObject({
      entities: ['United States'],
      timing: { from: { label: '2003' }, kind: 'range', to: { label: '2017' } },
    });
    // 365 days after its release of 2026-10-13.
    expect(nextUpdate).toBe('2027-10-13');
  });

  it('that is older has one source under other names, and notes in its display settings', async () => {
    serve(5, {
      datasetName: 'Tests by country',
      display: { entityAnnotationsMap: 'France: Includes repeated tests' },
      origins: null,
      source: {
        dataPublishedBy: 'Eurostat (2019)',
        dataPublisherSource: 'National surveys',
        link: 'See the Eurostat site',
        name: 'Eurostat',
        retrievedDate: '12-March-2019',
      },
    });
    const { column, isRedistributable, producers } = await done(record(5));
    expect(producers).toEqual([
      {
        accessed: '12-March-2019',
        citation: 'National surveys',
        producer: 'Eurostat (2019)',
        title: 'Tests by country',
        url: 'See the Eurostat site',
      },
    ]);
    expect(column.citation).toBe('Eurostat – processed by Our World in Data');
    expect(column.annotations).toMatchObject([
      { entities: ['France'], text: 'Includes repeated tests', timing: { kind: 'always' } },
    ]);
    expect(isRedistributable).toBeUndefined();
  });

  it('with almost nothing in it still names a column', async () => {
    serve(5, { display: null, name: null, type: null, unit: '' });
    const { column, producers, ...rest } = await done(record(5));
    expect(column).toEqual({
      annotations: [],
      indicatorId: 5,
      name: 'indicator_5',
      role: 'observation',
      title: 'indicator_5',
      valueType: 'text',
    });
    expect(producers).toEqual([]);
    for (const absent of ['keyPoints', 'nextUpdate', 'processing', 'producerDescription']) {
      expect(rest).not.toHaveProperty(absent);
    }
  });

  it('is kept for an hour', async () => {
    await done(record(LIFE_EXPECTANCY));
    vi.setSystemTime(NOW + 59 * MINUTE_MS);
    await done(record(LIFE_EXPECTANCY));
    expect(upstream.sent(recordPath(LIFE_EXPECTANCY))).toHaveLength(1);
    vi.setSystemTime(NOW + 61 * MINUTE_MS);
    await done(record(LIFE_EXPECTANCY));
    expect(upstream.sent(recordPath(LIFE_EXPECTANCY))).toHaveLength(2);
  });

  it('that does not exist is not found', async () => {
    expect(await failed(record(99999999))).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { dataset: 'indicator:99999999', reason: 'dataset_not_found' },
    });
  });

  it('promotes blank-code country aliases on a record and skips colliding or excluded names', async () => {
    serve(
      7,
      {
        dimensions: {
          entities: {
            values: [
              { code: null, id: 1, name: 'Swaziland' },
              { code: null, id: 2, name: 'Timor-Leste' },
              { code: null, id: 3, name: 'Macedonia' },
              { code: 'MKD', id: 4, name: 'North Macedonia' },
              { code: null, id: 5, name: 'UK' },
              { code: null, id: 6, name: 'Global' },
              { code: null, id: 7, name: 'Micronesia' },
            ],
          },
          years: { values: [{ id: 2020 }] },
        },
      },
      { entities: [1, 2, 3, 4], values: [1, 2, 3, 4], years: [2020, 2020, 2020, 2020] },
    );
    const { entities } = await done(record(7));
    expect(entities).toEqual([
      { kind: 'aggregate', name: 'Global' },
      { kind: 'other', name: 'Macedonia' },
      { kind: 'other', name: 'Micronesia' },
      { code: 'MKD', kind: 'country', name: 'North Macedonia' },
      { code: 'SWZ', kind: 'country', name: 'Swaziland' },
      { code: 'TLS', kind: 'country', name: 'Timor-Leste' },
      { kind: 'other', name: 'UK' },
    ]);
    const { table } = await done(load(7));
    expect(table.entities).toEqual([
      { kind: 'other', name: 'Macedonia' },
      { code: 'MKD', kind: 'country', name: 'North Macedonia' },
      { code: 'SWZ', kind: 'country', name: 'Swaziland' },
      { code: 'TLS', kind: 'country', name: 'Timor-Leste' },
    ]);
  });

  it('refused by the edge is not taken for a restriction', async () => {
    upstream.on(recordPath(LIFE_EXPECTANCY), blockedByEdge);
    const error = await failed(record(LIFE_EXPECTANCY));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).not.toHaveProperty('reason');
  });
});

describe('the values', () => {
  it('are joined with the names in the record', async () => {
    const { record: described, table } = await done(load(LIFE_EXPECTANCY));
    expect(described.column.name).toBe('life_expectancy_0');
    expect(table.columns[0]).toMatchObject({ indicatorId: LIFE_EXPECTANCY, unit: 'years' });
    const rows = tableRows(table);
    expect(rows).toHaveLength(20);
    expect(rows.at(-1)).toEqual(['World', '2023', 73.1694]);
    expect(rows[4]).toEqual(['France', '1816', 40.1]);
  });

  it('are converted as a chart converts them, and carry the unit that results', async () => {
    serve(
      5,
      { display: { conversionFactor: 1000, shortUnit: 'tests', unit: 'tests' } },
      { entities: [3, 3], values: [0.5, 0], years: [2000, 2001] },
    );
    const { table } = await done(load(5));
    expect(tableRows(table)).toEqual([
      ['France', '2000', 500],
      ['France', '2001', 0],
    ]);
    expect(table.columns[0]).toMatchObject({ shortUnit: 'tests', unit: 'tests' });
  });

  it('of a projection are marked as one in the name and the role', async () => {
    serve(5, { display: { isProjection: true }, shortName: 'population' });
    const { table } = await done(load(5));
    expect(table.columns[0]).toMatchObject({ name: 'population__projected', role: 'projection' });
  });

  it.each<[TimeKind, string | null, number[], string[]]>([
    // Day 0 is 2020-01-21 unless the record says otherwise.
    ['day', null, [0, 11], ['2020-01-21', '2020-02-01']],
    ['day', '2021-12-31', [0, 1], ['2021-12-31', '2022-01-01']],
    // 2009-09-28 was the Monday of week 40.
    ['week', '2009-09-28', [0, 7], ['2009-W40', '2009-W41']],
    ['month', '2020-01-01', [0, 31], ['2020-01', '2020-02']],
    ['quarter', '2020-01-01', [0, 91], ['2020-Q1', '2020-Q2']],
    ['year', null, [-500, 1900], ['-500', '1900']],
  ])(
    'by %s from %s are spelled as the CSV of a chart spells them',
    async (kind, zeroDay, years, labels) => {
      serve(
        5,
        { display: { timeInterval: kind, zeroDay } },
        { entities: [3, 3], values: [1, 2], years },
      );
      const { table } = await done(load(5));
      expect(table.timeAxis.kind).toBe(kind);
      expect(tableRows(table)).toEqual([
        ['France', labels[0], 1],
        ['France', labels[1], 2],
      ]);
    },
  );

  it('that are missing or blank are missing, never 0', async () => {
    serve(5, {}, { entities: [9, 3, 3], values: ['', null, 0], years: [2000, 2000, 2001] });
    expect(tableRows((await done(load(5))).table)).toEqual([
      ['Africa (EI)', '2000', undefined],
      ['France', '2000', undefined],
      ['France', '2001', 0],
    ]);
  });

  it('of a type that is not a number stay as they were written', async () => {
    serve(5, { type: 'mixed' }, { entities: [3, 3], values: [5, '<5'], years: [2000, 2001] });
    const { table } = await done(load(5));
    expect(table.columns[0]?.valueType).toBe('text');
    expect(tableRows(table).map((row) => row[2])).toEqual(['5', '<5']);
  });

  it.each([
    [
      'for an entity the record does not list',
      {},
      { entities: [8], values: [1], years: [2000] },
      JsonRpcErrorCode.ServiceUnavailable,
    ],
    [
      'in lists of different lengths',
      {},
      { entities: [3], values: [1], years: [2000, 2001] },
      JsonRpcErrorCode.ServiceUnavailable,
    ],
    [
      'given twice for one time',
      {},
      { entities: [3, 3], values: [1, 2], years: [2000, 2000] },
      JsonRpcErrorCode.SerializationError,
    ],
    [
      'given twice for one week, on two of its days',
      { display: { timeInterval: 'week' } },
      { entities: [3, 3], values: [1, 2], years: [0, 1] },
      JsonRpcErrorCode.SerializationError,
    ],
    [
      'with text among numbers',
      {},
      { entities: [3], values: ['secret'], years: [2000] },
      JsonRpcErrorCode.SerializationError,
    ],
  ])('%s are refused whole', async (_, fields, values, code) => {
    serve(5, fields, values);
    const error = await failed(load(5));
    expect(error.code).toBe(code);
    expectOwnWords(error);
  });

  it('are asked for beside a record no more than five minutes old', async () => {
    await done(record(LIFE_EXPECTANCY));
    vi.setSystemTime(NOW + 4 * MINUTE_MS);
    await done(load(LIFE_EXPECTANCY));
    expect(upstream.sent(recordPath(LIFE_EXPECTANCY))).toHaveLength(1);
    vi.setSystemTime(NOW + 6 * MINUTE_MS);
    await done(load(LIFE_EXPECTANCY));
    expect(upstream.sent(recordPath(LIFE_EXPECTANCY))).toHaveLength(2);
  });
});

describe('values that cannot be had', () => {
  it.each<[string, () => void]>([
    [
      'the record says so',
      () => {
        const metadata = fixtureJson('indicator-1118466.metadata.json');
        upstream.on(recordPath(LIFE_EXPECTANCY), json({ ...metadata, nonRedistributable: true }));
      },
    ],
    [
      'the API refuses them in plain text',
      () => upstream.on(valuesPath(LIFE_EXPECTANCY), restricted),
    ],
    [
      'both',
      () => {
        const metadata = fixtureJson('indicator-1118466.metadata.json');
        upstream
          .on(recordPath(LIFE_EXPECTANCY), json({ ...metadata, nonRedistributable: true }))
          .on(valuesPath(LIFE_EXPECTANCY), restricted);
      },
    ],
  ])('are the producer’s to share when %s', async (_, arrange) => {
    arrange();
    expect(await failed(load(LIFE_EXPECTANCY))).toMatchObject({
      code: JsonRpcErrorCode.Forbidden,
      data: { dataset: 'indicator:1118466', reason: 'not_redistributable' },
    });
  });

  it('because the edge refused the request say nothing of the producer', async () => {
    upstream.on(valuesPath(LIFE_EXPECTANCY), blockedByEdge);
    const error = await failed(load(LIFE_EXPECTANCY));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).not.toHaveProperty('reason');
  });

  it('because only they are missing say so', async () => {
    upstream.on(valuesPath(LIFE_EXPECTANCY), notFoundPage);
    const error = await failed(load(LIFE_EXPECTANCY));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.message).toContain('has no values for it');
  });

  it('because the ID is unknown are not found', async () => {
    expect((await failed(load(99999999))).data).toMatchObject({ reason: 'dataset_not_found' });
  });

  it('because they are over 64 MB name the file', async () => {
    const oversized = csv([new Uint8Array(64 * 1024 * 1024 + 1)]);
    upstream.on(valuesPath(LIFE_EXPECTANCY), async (request) => {
      const { body } = await oversized(request);
      return new Response(body, { headers: { 'content-type': 'application/json' } });
    });
    const error = await failed(load(LIFE_EXPECTANCY));
    expect(error.data).toMatchObject({
      dataset: 'indicator:1118466',
      reason: 'dataset_too_large',
      url: 'https://api.ourworldindata.org/v1/indicators/1118466.data.json',
    });
  });

  it.each<[string, Reply]>([
    ['fails', down],
    ['is unknown', notFoundPage],
  ])('are given up at once when the record %s', async (_, reply) => {
    upstream.on(recordPath(LIFE_EXPECTANCY), reply).on(valuesPath(LIFE_EXPECTANCY), silence);
    const error = await failed(load(LIFE_EXPECTANCY));
    expectOwnWords(error);
    expect(upstream.sent(valuesPath(LIFE_EXPECTANCY))[0]?.signal.aborted).toBe(true);
    // Before the 20 seconds one attempt may take.
    expect(Date.now() - NOW).toBeLessThan(20_000);
  });
});

describe('records for the columns of a chart', () => {
  it('come once for each ID, with the ones that failed listed apart', async () => {
    upstream.on(recordPath(900801), down);
    const ids = [LIFE_EXPECTANCY, 900801, LIFE_EXPECTANCY, 99999999, 900801, MATERNAL_MORTALITY];
    const { failed: missing, records } = await done(indicators.records(ids, newCall()));
    expect([...records.keys()]).toEqual([LIFE_EXPECTANCY, MATERNAL_MORTALITY]);
    expect(records.get(MATERNAL_MORTALITY)?.column.name).toBe('mmr');
    expect(missing).toEqual([900801, 99999999]);
    expect(upstream.sent(recordPath(LIFE_EXPECTANCY))).toHaveLength(1);
  });

  it('that failed are asked for again by the next call', async () => {
    upstream.on(recordPath(LIFE_EXPECTANCY), down);
    expect((await done(indicators.records([LIFE_EXPECTANCY], newCall()))).failed).toEqual([
      LIFE_EXPECTANCY,
    ]);
    serveOwid(upstream);
    expect((await done(indicators.records([LIFE_EXPECTANCY], newCall()))).failed).toEqual([]);
  });

  it('that run out of time are listed as failed', async () => {
    upstream.on(recordPath(LIFE_EXPECTANCY), silence);
    const { failed: missing, records } = await done(
      indicators.records([LIFE_EXPECTANCY, MATERNAL_MORTALITY], newCall()),
    );
    expect(missing).toEqual([LIFE_EXPECTANCY]);
    expect(records.size).toBe(1);
  });

  it('end with the call when it is cancelled', async () => {
    const caller = new AbortController();
    upstream.on(recordPath(LIFE_EXPECTANCY), silence).on(recordPath(MATERNAL_MORTALITY), down);
    setTimeout(() => caller.abort(), 100);
    const error = await failed(
      indicators.records([LIFE_EXPECTANCY, MATERNAL_MORTALITY], newCall(caller.signal)),
    );
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(upstream.sent(recordPath(LIFE_EXPECTANCY))[0]?.signal.aborted).toBe(true);
  });

  it('are none for a chart without any', async () => {
    expect(await done(indicators.records([], newCall()))).toEqual({
      failed: [],
      records: new Map(),
    });
  });
});

describe('what several records cover together', () => {
  function covering(kind: TimeKind, labels: string[], names: string[]): Coverage {
    const periods = labels.map((label) => {
      const period = readAxisLabel(label, kind);
      if (!period) throw new Error(`Not a ${kind}: ${label}`);
      return period;
    });
    return {
      entities: names.map((name) => ({ kind: 'other', name })),
      timeAxis: { kind, periods },
    };
  }
  const summary = (coverage: Coverage | undefined) =>
    coverage && {
      kind: coverage.timeAxis.kind,
      names: coverage.entities.map(({ name }) => name),
      times: coverage.timeAxis.periods.map(({ label }) => label),
    };

  it('is nothing without a record', () => {
    expect(coverageOf([])).toBeUndefined();
  });

  it('is every entity and time of any, once and in order', () => {
    const coverage = coverageOf([
      covering('year', ['1990', '2000'], ['Chad', 'Peru']),
      covering('year', ['-500', '2000', '2010'], ['Angola', 'Peru']),
    ]);
    expect(summary(coverage)).toEqual({
      kind: 'year',
      names: ['Angola', 'Chad', 'Peru'],
      times: ['-500', '1990', '2000', '2010'],
    });
  });

  it('leaves out yearly records beside finer ones, which set the rows of the chart', () => {
    const coverage = coverageOf([
      covering('year', ['1990'], ['Angola']),
      covering('day', ['2020-03-01', '2020-03-02'], ['Peru']),
    ]);
    expect(summary(coverage)).toEqual({
      kind: 'day',
      names: ['Peru'],
      times: ['2020-03-01', '2020-03-02'],
    });
  });

  it('is of a loaded table’s own entities and times for its one record', async () => {
    const { record: own, table } = await done(load(LIFE_EXPECTANCY));
    expect(coverageOf([own])).toEqual({ entities: table.entities, timeAxis: table.timeAxis });
  });

  it('re-runs two-pass alias classification across merged records so collisions demote cleanly', async () => {
    serve(11, {
      dimensions: {
        entities: {
          values: [
            { code: null, id: 1, name: 'Macedonia' },
            { code: null, id: 2, name: 'Swaziland' },
          ],
        },
        years: { values: [{ id: 2020 }] },
      },
    });
    serve(12, {
      dimensions: {
        entities: {
          values: [{ code: 'MKD', id: 3, name: 'North Macedonia' }],
        },
        years: { values: [{ id: 2020 }] },
      },
    });
    const legacy = await done(record(11));
    const standard = await done(record(12));
    // Alone, legacy promotes Macedonia -> MKD and Swaziland -> SWZ.
    expect(legacy.entities).toEqual([
      { code: 'MKD', kind: 'country', name: 'Macedonia' },
      { code: 'SWZ', kind: 'country', name: 'Swaziland' },
    ]);
    // Merged with standard (which has North Macedonia MKD), Macedonia demotes back to other
    // while Swaziland stays promoted, in either record order.
    for (const ordered of [
      [legacy, standard],
      [standard, legacy],
    ]) {
      expect(coverageOf(ordered)?.entities).toEqual([
        { kind: 'other', name: 'Macedonia' },
        { code: 'MKD', kind: 'country', name: 'North Macedonia' },
        { code: 'SWZ', kind: 'country', name: 'Swaziland' },
      ]);
    }
  });
});
