/**
 * @fileoverview Tests for the life of a staged table: how long it lasts, what is remembered about
 * it, who can see it, and what is left when a query is cancelled or takes too long.
 * @module tests/integration/canvas-bridge.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { DuckDBConnection } from '@duckdb/node-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_LIMITS, getCanvasBridge } from '@/services/canvas/canvas-bridge.js';
import { CANVAS_RECOVERY } from '@/services/canvas/canvas-errors.js';
import { buildTable, numberColumn, textColumn } from '../helpers/build-table.js';
import {
  type Caller,
  datasetOf,
  expectOwnSqlError,
  failureOf,
  openCanvas,
} from '../helpers/sql-canvas.js';
import { failOnUnhandledRejections } from '../helpers/virtual-time.js';

const NOW = Date.UTC(2026, 11, 22, 12);
const MINUTE = 60_000;
const DAY = 86_400_000;

beforeEach(() => {
  // Only the clock is faked. The engine works on real threads.
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

failOnUnhandledRejections();

const setMinute = (minute: number): void => {
  vi.setSystemTime(NOW + minute * MINUTE);
};
const at = (minute: number): string => new Date(NOW + minute * MINUTE).toISOString();

const smallTable = () =>
  buildTable(
    [numberColumn('life')],
    [
      ['France', '2000', 79],
      ['Kenya', '2000', 52],
    ],
  );

/** The table can be neither found nor credited, and nothing of it is left. */
async function expectGone(caller: Caller, name: string): Promise<void> {
  const calls = [() => caller.describe(name), () => caller.query(`SELECT * FROM ${name}`)];
  for (const call of calls) {
    const { code, data } = await failureOf(call());
    expect(code).toBe(JsonRpcErrorCode.NotFound);
    expect(data).toMatchObject({ reason: 'missing_table' });
  }
  expect(await caller.heldTables()).not.toContain(name);
  expect(await caller.recordedTables()).not.toContain(name);
}

describe('a staged table', () => {
  it('is named at random, says when it expires and which column is which', async () => {
    const caller = openCanvas().caller();
    const [one, two] = [await caller.stage(smallTable()), await caller.stage(smallTable())];
    expect(one).toEqual({
      columns: [{ column: 'life', name: 'life' }],
      expiresAt: at(60),
      name: expect.stringMatching(/^df_[A-Z0-9]{5}_[A-Z0-9]{5}$/),
      rowCount: 2,
    });
    expect(two.name).not.toBe(one.name);
  });

  it('is described with where it came from', async () => {
    const caller = openCanvas().caller();
    const details = { citation: 'UN (2024) – processed by Our World in Data', unit: 'years' };
    const table = buildTable(
      [
        numberColumn('life', { ...details, title: 'Life expectancy' }),
        numberColumn('order', { role: 'projection', title: 'Projected life expectancy' }),
        textColumn('region', { role: 'label', title: 'World region' }),
      ],
      [['France', '2000', 79, 80, 'Europe']],
    );
    const filters = { entities: ['FRA'], from: '1990' };
    const dataset = datasetOf(table, {
      dataset: 'life-expectancy',
      note: 'Before 1950, few countries reported.',
      title: 'Life expectancy at birth',
    });
    const { name } = await caller.stage(dataset, {
      columns: ['life', 'order', 'region'],
      filters,
    });
    expect(await caller.describe(name)).toEqual([
      {
        annotations: [],
        columns: [
          { column: 'entity', type: 'VARCHAR' },
          { column: 'code', type: 'VARCHAR' },
          { column: 'kind', type: 'VARCHAR' },
          { column: 'time', type: 'VARCHAR' },
          { column: 'year', type: 'INTEGER' },
          {
            column: 'life',
            isProjection: false,
            name: 'life',
            title: 'Life expectancy',
            type: 'DOUBLE',
            unit: 'years',
          },
          {
            column: 'order_2',
            isProjection: true,
            name: 'order',
            title: 'Projected life expectancy',
            type: 'DOUBLE',
          },
          {
            column: 'region',
            isProjection: false,
            name: 'region',
            title: 'World region',
            type: 'VARCHAR',
          },
        ],
        createdAt: at(0),
        credit: {
          citations: [{ columns: ['life'], text: 'UN (2024) – processed by Our World in Data' }],
          license: 'CC BY 4.0',
          publisher: 'Our World in Data',
          url: 'https://ourworldindata.org/grapher/life-expectancy',
        },
        dataset: 'life-expectancy',
        expiresAt: at(60),
        filters,
        note: 'Before 1950, few countries reported.',
        rowCount: 1,
        table: name,
        title: 'Life expectancy at birth',
        url: 'https://ourworldindata.org/grapher/life-expectancy',
      },
    ]);
  });

  it('keeps its source as long as its canvas can live', async () => {
    const caller = openCanvas().caller();
    const set = vi.spyOn(caller.state, 'set');
    const { name } = await caller.stage(smallTable());
    expect(set).toHaveBeenCalledWith(`df-meta/${name}`, expect.anything(), { ttl: 604_800 });
  });

  it('is of no use without its source', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    await caller.state.delete(`df-meta/${name}`);
    expect((await failureOf(caller.query(`FROM ${name}`))).data).toMatchObject({
      reason: 'missing_table',
      tables: [name],
    });
    expect(await caller.describe()).toEqual([]);
  });
});

describe('describing', () => {
  it('lists every table of the caller, newest first', async () => {
    const caller = openCanvas().caller();
    expect(await caller.describe()).toEqual([]);
    const names: string[] = [];
    for (const minute of [0, 1, 2]) {
      setMinute(minute);
      names.unshift((await caller.stage(smallTable())).name);
    }
    expect((await caller.describe()).map(({ table }) => table)).toEqual(names);
  });

  it('takes a name in any case, and with spaces around it', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    expect(await caller.describe(` ${name.toLowerCase()} `)).toMatchObject([{ table: name }]);
  });

  it.each(['life', 'df_1', '../canvas', "x' OR 1 = 1", 'df_AAAAA_BBBBB'])(
    'and dropping find nothing called %s',
    async (name) => {
      const caller = openCanvas().caller();
      await caller.stage(smallTable());
      const error = await failureOf(caller.describe(name));
      expect(error.data).toEqual({
        reason: 'missing_table',
        recovery: { hint: CANVAS_RECOVERY.missing_table },
        tables: [name],
      });
      expect(error.message).toContain(name);
      expect(await caller.drop(name)).toBe(false);
      expect(await caller.heldTables()).toHaveLength(1);
    },
  );

  it('needs a name where strangers share one canvas', async () => {
    const caller = openCanvas({ canListTables: false }).caller();
    const nothingStaged = await failureOf(caller.describe());
    const { name } = await caller.stage(smallTable());
    for (const error of [nothingStaged, await failureOf(caller.describe())]) {
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data).toEqual({
        reason: 'table_required',
        recovery: { hint: CANVAS_RECOVERY.table_required },
      });
      expect(error.message).not.toContain(name);
    }
    expect(await caller.describe(name)).toMatchObject([{ table: name }]);
  });
});

describe('another tenant', () => {
  it('finds nothing by a table’s name, and drops nothing', async () => {
    const { caller } = openCanvas();
    const [owner, stranger] = [caller('owner'), caller('stranger')];
    const { name } = await owner.stage(smallTable());
    for (const hasTables of [false, true]) {
      if (hasTables) await stranger.stage(smallTable());
      await expectGone(stranger, name);
      expect(await stranger.drop(name)).toBe(false);
      expect((await stranger.describe()).map(({ table }) => table)).not.toContain(name);
    }
    expect(await owner.rows(`SELECT count(*) n FROM ${name}`)).toEqual([{ n: '2' }]);
  });
});

describe('dropping', () => {
  it('removes the table and its source, once', async () => {
    const caller = openCanvas().caller();
    const [kept, dropped] = [await caller.stage(smallTable()), await caller.stage(smallTable())];
    expect(await caller.drop(dropped.name.toLowerCase())).toBe(true);
    expect(await caller.drop(dropped.name)).toBe(false);
    await expectGone(caller, dropped.name);
    expect(await caller.heldTables()).toEqual([kept.name]);
    expect(await caller.recordedTables()).toEqual([kept.name]);
  });

  it('finds nothing when nothing was ever staged', async () => {
    expect(await openCanvas().caller().drop('df_AAAAA_BBBBB')).toBe(false);
  });
});

describe('expiry', () => {
  it('comes an hour after a table was staged', async () => {
    expect(CANVAS_LIMITS.tableTtlMs).toBe(3_600_000);
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    setMinute(59);
    // Describing isn't reading, so it puts nothing off.
    expect(await caller.describe(name)).toMatchObject([{ expiresAt: at(60) }]);
    setMinute(60);
    await expectGone(caller, name);
    expect(await caller.drop(name)).toBe(false);
  });

  it('comes an hour after a query last read it', async () => {
    const caller = openCanvas().caller();
    const [read, other] = [await caller.stage(smallTable()), await caller.stage(smallTable())];
    setMinute(40);
    await caller.query(`SELECT 1 FROM (SELECT * FROM "${read.name.toLowerCase()}")`);
    expect(await caller.describe(read.name)).toMatchObject([{ expiresAt: at(100) }]);
    setMinute(99);
    expect(await caller.rows(`SELECT count(*) n FROM ${read.name}`)).toEqual([{ n: '2' }]);
    await expectGone(caller, other.name);
    setMinute(159);
    await expectGone(caller, read.name);
  });

  it('isn’t put off by a name in a string', async () => {
    const caller = openCanvas().caller();
    const [read, named] = [await caller.stage(smallTable()), await caller.stage(smallTable())];
    setMinute(40);
    await caller.query(`SELECT 1 FROM ${read.name}`);
    expect(await caller.describe(named.name)).toMatchObject([{ expiresAt: at(60) }]);
  });

  it.each<[string, (caller: Caller) => Promise<unknown>]>([
    ['lists tables', (caller) => caller.describe()],
    ['runs SQL', (caller) => caller.query('SELECT 1')],
    ['stages', (caller) => caller.stage(smallTable())],
  ])('is noticed by the next call that %s', async (_, call) => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    setMinute(61);
    expect(await caller.heldTables()).toEqual([name]);
    await call(caller);
    expect(await caller.heldTables()).not.toContain(name);
    expect(await caller.recordedTables()).not.toContain(name);
  });

  it('is made up for, however many tables are gone', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    const lost = Array.from({ length: 1200 }, (_, index) => `df-meta/df_${10_000 + index}_AAAAA`);
    await caller.state.setMany(new Map(lost.map((key) => [key, {}])));
    expect(await caller.describe()).toMatchObject([{ table: name }]);
    const { items } = await caller.state.list('df-meta/', { limit: 1200 });
    expect(items.map(({ key }) => key)).toEqual([`df-meta/${name}`]);
  });

  it('of the whole canvas takes every table and its source along', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    vi.setSystemTime(NOW + 2 * DAY);
    const error = await failureOf(caller.query(`FROM ${name}`));
    expect(error.message).toMatch(/^No table is staged\./);
    expect(error.data).toMatchObject({ reason: 'missing_table' });
    expect((await failureOf(caller.describe(name))).data).toMatchObject({
      reason: 'missing_table',
    });
    expect(await caller.describe()).toEqual([]);
    expect(await caller.drop(name)).toBe(false);
    expect(await caller.recordedTables()).toEqual([]);

    const next = await caller.stage(smallTable());
    expect(await caller.heldTables()).toEqual([next.name]);
    expect(await caller.recordedTables()).toEqual([next.name]);
    expect(await caller.rows(`SELECT count(*) n FROM ${next.name}`)).toEqual([{ n: '2' }]);
  });
});

describe('a query that is stopped', () => {
  /** Never ends by itself. */
  const endless = (table: string) =>
    `SELECT count(*) FROM ${table}, range(1000000000000) r WHERE hash(r.range) = 1`;

  /** Calls back once the engine has begun the endless query. */
  function whenBegun(callback: () => void): void {
    const { startStream } = DuckDBConnection.prototype;
    vi.spyOn(DuckDBConnection.prototype, 'startStream').mockImplementation(async function (
      this: DuckDBConnection,
      sql,
      ...rest
    ) {
      const begun = await startStream.call(this, sql, ...rest);
      // Not when it is only parsed or described.
      if (/(?:^|query\(')SELECT count\(\*\)/.test(sql)) setImmediate(callback);
      return begun;
    });
  }

  /** Fails the engine's planning of a query that calls `repeat`, after calling back. */
  function failPlanning(callback: () => void = () => {}): void {
    const { runAndReadAll } = DuckDBConnection.prototype;
    vi.spyOn(DuckDBConnection.prototype, 'runAndReadAll').mockImplementation(async function (
      this: DuckDBConnection,
      sql,
      ...rest
    ) {
      // The server's own queries that parse and describe the SQL are planned before it.
      const isPlanned = /^EXPLAIN \(FORMAT JSON\) SELECT (?!json_).*\brepeat\(/s.test(sql);
      if (!isPlanned) return await runAndReadAll.call(this, sql, ...rest);
      callback();
      throw new Error('Out of Memory Error: failed to allocate data of size 1.8 GiB');
    });
  }

  /** Puts the time limit of the next query in the test's hands. */
  function holdDeadline() {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    const pass = () => deadline.abort(new DOMException('It took too long', 'TimeoutError'));
    return { pass, timeout };
  }

  it('by the caller is cancelled, and the next one runs', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    const controller = new AbortController();
    whenBegun(() => controller.abort());
    const error = await failureOf(caller.query(endless(name), { signal: controller.signal }));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(error.message).toBe('The call was cancelled.');
    expect(error.data?.reason).toBeUndefined();
    expectOwnSqlError(error);
    expect(await caller.rows(`SELECT count(*) n FROM ${name}`)).toEqual([{ n: '2' }]);
  });

  it('by the time limit has timed out, and the next one runs', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    const { pass, timeout } = holdDeadline();
    whenBegun(pass);
    const error = await failureOf(caller.query(endless(name)));
    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    expect(error.message).toBe('The query did not finish within 30 seconds.');
    expect(error.data).toEqual({
      reason: 'query_timeout',
      recovery: { hint: CANVAS_RECOVERY.query_timeout },
    });
    expectOwnSqlError(error);
    expect(await caller.rows(`SELECT count(*) n FROM ${name}`)).toEqual([{ n: '2' }]);
  });

  it('by the time limit while it is planned has timed out too', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    const { pass } = holdDeadline();
    failPlanning(pass);
    const error = await failureOf(caller.query(`SELECT repeat('x', 9) FROM ${name}`));
    expect(error.data).toMatchObject({ reason: 'query_timeout' });
    expectOwnSqlError(error);
  });

  it('by a failure to plan it is not told that it is no SELECT', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    failPlanning();
    const error = await failureOf(caller.query(`SELECT repeat('x', 9) FROM ${name}`));
    expect(error.data).toMatchObject({ reason: 'invalid_sql' });
    expect(error.message).toBe('DuckDB could not plan this SELECT. Send a simpler one.');
    expectOwnSqlError(error);
  });

  it('by both is cancelled', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    const controller = new AbortController();
    const { pass } = holdDeadline();
    whenBegun(() => {
      pass();
      controller.abort();
    });
    const error = await failureOf(caller.query(endless(name), { signal: controller.signal }));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(error.data?.reason).toBeUndefined();
  });

  it('leaves another that runs at the same time alone', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    const controller = new AbortController();
    const other = Promise.withResolvers<unknown>();
    whenBegun(() => {
      caller.rows(`SELECT sum(life) total FROM ${name}`).then(other.resolve, other.reject);
      controller.abort();
    });
    await failureOf(caller.query(endless(name), { signal: controller.signal }));
    expect(await other.promise).toEqual([{ total: 131 }]);
  });

  it('before it began never reaches the engine', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    const begin = vi.spyOn(DuckDBConnection.prototype, 'startStream');
    const signal = AbortSignal.abort();
    const error = await failureOf(caller.query(`FROM ${name}`, { signal }));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(begin).not.toHaveBeenCalled();
  });

  describe('while others run', () => {
    /** A caller whose endless queries hold every place there is, until `finish` ends them. */
    async function holdPlaces(limits: Partial<Record<keyof typeof CANVAS_LIMITS, number>>) {
      const caller = openCanvas({ limits }).caller();
      const { name } = await caller.stage(smallTable());
      const controller = new AbortController();
      const places = limits.concurrentQueries ?? CANVAS_LIMITS.concurrentQueries;
      const allBegun = Promise.withResolvers<void>();
      let begun = 0;
      whenBegun(() => {
        begun += 1;
        if (begun === places) allBegun.resolve();
      });
      const held = Array.from({ length: places }, () =>
        failureOf(caller.query(endless(name), { signal: controller.signal })),
      );
      await allBegun.promise;
      const finish = async () => {
        controller.abort();
        await Promise.all(held);
      };
      return { caller, finish, name };
    }

    it('waits for one of two places, and then runs', async () => {
      expect(CANVAS_LIMITS.concurrentQueries).toBe(2);
      const { caller, finish, name } = await holdPlaces({});
      const { calls } = vi.mocked(DuckDBConnection.prototype.startStream).mock;
      const sent = calls.length;
      const waiting = caller.rows(`SELECT sum(life) total FROM ${name}`);
      // Everything but SQL goes on meanwhile.
      const other = await caller.stage(smallTable());
      expect(await caller.describe(name)).toMatchObject([{ table: name }]);
      expect(await caller.drop(other.name)).toBe(true);
      expect(calls).toHaveLength(sent);
      await finish();
      expect(await waiting).toEqual([{ total: 131 }]);
    });

    it('is told so at once when no more can wait', async () => {
      const { caller, finish, name } = await holdPlaces({ concurrentQueries: 1, queuedQueries: 1 });
      const waiting = caller.rows(`SELECT count(*) n FROM ${name}`);
      const error = await failureOf(caller.query(`FROM ${name}`));
      expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(error.message).toBe(
        'Other queries are running, and this one did not get its turn in time.',
      );
      expect(error.data).toEqual({
        reason: 'sql_busy',
        recovery: { hint: CANVAS_RECOVERY.sql_busy },
        retryable: true,
      });
      expectOwnSqlError(error);
      await finish();
      expect(await waiting).toEqual([{ n: '2' }]);
    });

    it('is told so when its time runs out before it starts', async () => {
      const { caller, finish, name } = await holdPlaces({ concurrentQueries: 1 });
      const { pass } = holdDeadline();
      const waiting = failureOf(caller.query(`FROM ${name}`));
      pass();
      const error = await waiting;
      expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(error.data).toMatchObject({ reason: 'sql_busy', retryable: true });
      expectOwnSqlError(error);
      await finish();
      expect(await caller.rows(`SELECT count(*) n FROM ${name}`)).toEqual([{ n: '2' }]);
    });

    it('is told so too when it starts with most of its time gone', async () => {
      const { caller, finish, name } = await holdPlaces({ concurrentQueries: 1 });
      const { pass } = holdDeadline();
      const waiting = failureOf(caller.query(endless(name)));
      // Of the 30 seconds it has, 24.
      setMinute(0.4);
      await finish();
      pass();
      expect((await waiting).data).toMatchObject({ reason: 'sql_busy', retryable: true });
    });

    it('leaves the queue as soon as its caller cancels', async () => {
      const { caller, finish, name } = await holdPlaces({ concurrentQueries: 1, queuedQueries: 1 });
      const controller = new AbortController();
      const cancelled = failureOf(caller.query(`FROM ${name}`, { signal: controller.signal }));
      controller.abort();
      const error = await cancelled;
      expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
      expect(error.data?.reason).toBeUndefined();
      // Its place in the queue is free again, for a call that then gets to run.
      const next = caller.rows(`SELECT count(*) n FROM ${name}`);
      await finish();
      expect(await next).toEqual([{ n: '2' }]);
    });
  });
});

describe('the size of a result', () => {
  /**
   * What each of these counts: 48 a cell, its column's name in quotes, and 8 for each byte of its
   * text, or 24 when it holds other values.
   */
  const SIZES: [what: string, sql: string, bytes: number][] = [
    ['text', "SELECT 'abc' AS x", 51 + 8 * 3],
    ['text beyond ASCII, in UTF-8', "SELECT 'é漢' AS x", 51 + 8 * 5],
    ['a number, as it is written', 'SELECT 12.5::DOUBLE AS x', 51 + 8 * 4],
    ['a longer name', "SELECT 'abc' AS population", 60 + 8 * 3],
    ['a missing value, by its cell', 'SELECT NULL AS x', 51],
    ['every column', "SELECT 'abc' AS x, NULL AS x, 1 AS yy", 75 + 51 + 52 + 8],
    ['every row', "SELECT 'abc' AS x FROM range(3)", 3 * 75],
    ['a list, as [1, 2]', 'SELECT [1, 2] AS x', 51 + 24 * 6],
    ['a list of fixed length', 'SELECT array_value(1, 2) AS x', 51 + 24 * 6],
    ["a struct, as {'k': v}", "SELECT {'k': 'v'} AS x", 51 + 24 * 8],
    ['a list in a struct in a list', "SELECT [{'k': [1, 2]}] AS x", 51 + 24 * 15],
    ['a map, as {1=2}', 'SELECT MAP {1: 2} AS x', 51 + 24 * 5],
    ['a union, as 1 and {"tag":1}', 'SELECT union_value(tag := 1) AS x', 51 + 24 * (1 + 9)],
    ['a union in a list', 'SELECT [union_value(tag := 1)] AS x', 51 + 24 * (3 + 11)],
    ['a variant', "SELECT {'k': [1]}::VARIANT AS x", 51 + 24 * 10],
    ['JSON, as it was written', "SELECT '[1,  2]'::JSON AS x", 51 + 8 * 7],
    ['JSON in a list', "SELECT ['[1,  2]'::JSON] AS x", 51 + 24 * 9],
    ['no rows', "SELECT 'abc' AS x WHERE false", 0],
  ];

  it.each(SIZES)('counts %s: %s', async (_, sql, bytes) => {
    const limits = (resultBytes: number) => ({ limits: { resultBytes } });
    const fits = openCanvas(limits(bytes)).caller();
    await fits.stage(smallTable());
    expect((await fits.query(sql)).columns).not.toEqual([]);
    if (bytes === 0) return;
    const tooSmall = openCanvas(limits(bytes - 1)).caller();
    await tooSmall.stage(smallTable());
    expect((await failureOf(tooSmall.query(sql))).data).toMatchObject({
      reason: 'result_too_large',
    });
  });

  it('is at most a limit, past which the query fails and gives no rows', async () => {
    const caller = openCanvas({ limits: { resultBytes: 100 } }).caller();
    const { name } = await caller.stage(smallTable());
    const error = await failureOf(caller.query(`SELECT entity, kind FROM ${name}`));
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.message).toBe(
      'The result would take more than 0.0001 MB of memory, the most one result may take. Every cell counts, long text and nested values most.',
    );
    expect(error.data).toEqual({
      limitBytes: 100,
      reason: 'result_too_large',
      recovery: { hint: CANVAS_RECOVERY.result_too_large },
    });
    expectOwnSqlError(error);
    expect(await caller.rows(`SELECT count(*) n FROM ${name}`)).toEqual([{ n: '2' }]);
  });

  it('leaves out the rows past the limit, but for the one that shows there are more', async () => {
    const caller = openCanvas({ limits: { resultBytes: 3 * 75 } }).caller();
    await caller.stage(smallTable());
    const sql = "SELECT 'abc' AS x FROM range(5000)";
    expect(await caller.query(sql, { limit: 2 })).toMatchObject({
      isTruncated: true,
      rows: [{ x: 'abc' }, { x: 'abc' }],
    });
    expect((await failureOf(caller.query(sql, { limit: 3 }))).data).toMatchObject({
      reason: 'result_too_large',
    });
  });

  it('is not affected by how large the rows past the limit are', async () => {
    const caller = openCanvas({ limits: { resultBytes: 1000 } }).caller();
    await caller.stage(smallTable());
    const sql =
      "SELECT CASE WHEN range < 3 THEN 'abc' ELSE repeat('abc', 1000) END AS x FROM range(9)";
    expect(await caller.query(sql, { limit: 2 })).toMatchObject({
      isTruncated: true,
      rows: [{ x: 'abc' }, { x: 'abc' }],
    });
  });

  it('includes how many columns it has', async () => {
    const caller = openCanvas({ limits: { resultColumns: 3 } }).caller();
    await caller.stage(smallTable());
    expect((await caller.query('SELECT 1, 2, 3')).columns).toHaveLength(3);
    const error = await failureOf(caller.query('SELECT 1, 2, 3, 4'));
    expect(error.message).toBe('The result has more than 3 columns, the most one may have.');
    expect(error.data).toEqual({
      limitColumns: 3,
      reason: 'result_too_large',
      recovery: { hint: CANVAS_RECOVERY.result_too_large },
    });
    expectOwnSqlError(error);
  });

  it('is more than enough for every row of a wide table', async () => {
    const names = Array.from(
      { length: 20 },
      (_, index) => `${'long_column_name_'.repeat(3)}${index}`,
    );
    const table = buildTable(
      names.map((name) => numberColumn(name)),
      Array.from({ length: 5000 }, (_, row) => [
        'Bosnia and Herzegovina',
        String(row - 2500),
        ...names.map((_, column) => 1234.56789 + row + column),
      ]),
    );
    const caller = openCanvas().caller();
    const { name } = await caller.stage(table);
    const { rows } = await caller.query(`FROM ${name}`, { limit: 5000 });
    expect(rows).toHaveLength(5000);
  });

  it.each([
    'SELECT * FROM {t} ORDER BY kind',
    'SELECT * FROM {t} ORDER BY life DESC, year',
    'SELECT a.year, b.year, a.life FROM {t} a JOIN {t} b USING (code) ORDER BY ALL',
    'SELECT kind, count(*), sum(life), list(year ORDER BY year) FROM {t} GROUP BY ALL ORDER BY ALL',
    'FROM {t} SELECT entity, row_number() OVER (ORDER BY life) AS place',
    'WITH x AS (FROM {t}) SELECT * FROM x UNION ALL SELECT * FROM x',
    '(SELECT entity FROM {t}) EXCEPT (SELECT entity FROM {t} WHERE year = 2000) -- no more',
    'SELECT entity, year FROM {t} LIMIT 3 OFFSET 1;',
    'SELECT * FROM {t} WHERE false; -- nothing',
    'VALUES (1, NULL), (2, $$it\'s; "so"$$)',
    'TABLE {t}',
    'SELECT * FROM range(300)',
    "SELECT count(*), 1 + 1, 'it''s', [1, NULL], {'k': [1.5, 2]}, MAP {'a': 1}, NULL",
    'SELECT 1 AS a, 2 AS a, 3 AS A, 4 AS a_1, 5 AS "b c", 6 AS c0, 7 AS n, 8 AS total, 9 AS "é"',
    "SELECT DATE '2020-01-02', TIME '10:00', INTERVAL '1' DAY, 1::HUGEINT, 1.50::DECIMAL(9, 2), '\\x00'::BLOB, true",
  ])('changes nothing else about it: %s', async (sql) => {
    const { bridge, caller: callerOf, canvas } = openCanvas();
    const caller = callerOf();
    const table = buildTable(
      [numberColumn('life')],
      ['France', 'Kenya', 'World', 'Peru'].flatMap((entity, index) =>
        ['2000', '2001', '2002'].map((year) => [entity, year, 50 + (index % 2)] as const),
      ),
    );
    const { name } = await caller.stage(table);
    const instance = await canvas.acquireShared(caller.context(), { create: false });
    const text = sql.replaceAll('{t}', name);
    const straight = await instance?.query(text, { rowLimit: 5 });
    const answer = await bridge.query(text, 5, caller.context());
    expect(answer.rows).toStrictEqual(straight?.rows);
    expect(answer.isTruncated).toBe(straight?.truncated ?? false);
    expect(answer.columns.map((column) => column.replace(/:\d+$/, ''))).toEqual(straight?.columns);
  });
});

describe('the bridge', () => {
  it('is the one that was made last', () => {
    const { bridge } = openCanvas();
    expect(getCanvasBridge()).toBe(bridge);
  });

  it('says nothing of how storage failed', async () => {
    const caller = openCanvas().caller();
    const { name } = await caller.stage(smallTable());
    vi.spyOn(caller.state, 'getMany').mockRejectedValue(new Error(`EIO: ${process.cwd()}`));
    for (const call of [() => caller.query(`FROM ${name}`), () => caller.describe()]) {
      const error = await failureOf(call());
      expect(error.code).toBe(JsonRpcErrorCode.InternalError);
      expectOwnSqlError(error);
    }
  });

  it('takes a table that another call drops first as dropped', async () => {
    const caller = openCanvas().caller();
    const [expired, dropped] = [await caller.stage(smallTable()), await caller.stage(smallTable())];
    setMinute(30);
    await caller.query(`SELECT 1 FROM ${dropped.name}`);
    setMinute(60);
    // Two calls find the same table to drop, and the other one is quicker.
    const { run } = DuckDBConnection.prototype;
    const quicker = vi.spyOn(DuckDBConnection.prototype, 'run').mockImplementation(async function (
      this: DuckDBConnection,
      sql,
      ...rest
    ) {
      if (sql.startsWith('DROP TABLE')) await run.call(this, sql);
      return await run.call(this, sql, ...rest);
    });
    const outcomes = await Promise.allSettled([caller.describe(), caller.drop(dropped.name)]);
    quicker.mockRestore();
    expect(outcomes.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
    await expectGone(caller, expired.name);
    await expectGone(caller, dropped.name);
  });

  it('serves calls that stage, read, list and drop all at once', async () => {
    const caller = openCanvas().caller();
    const kept = await Promise.all(
      Array.from({ length: 4 }, async (_, index) => {
        const { name } = await caller.stage(smallTable());
        expect(await caller.rows(`SELECT count(*) n FROM ${name}`)).toEqual([{ n: '2' }]);
        await caller.describe();
        if (index % 2 === 0) return name;
        expect(await caller.drop(name)).toBe(true);
        return;
      }),
    );
    const names = kept.filter((name) => name !== undefined).sort();
    expect(names).toHaveLength(2);
    expect(await caller.heldTables()).toEqual(names);
    expect(await caller.recordedTables()).toEqual(names);
  });
});
