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
      if (sql.startsWith('SELECT count(*)')) setImmediate(callback);
      return begun;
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
