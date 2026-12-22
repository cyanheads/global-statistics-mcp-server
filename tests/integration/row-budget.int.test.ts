/**
 * @fileoverview Tests for how much a tenant can stage: what is refused, what makes way, and what
 * calls that stage at the same time leave for each other.
 * @module tests/integration/row-budget.int.test
 */

import { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_LIMITS } from '@/services/canvas/canvas-bridge.js';
import { CANVAS_RECOVERY } from '@/services/canvas/canvas-errors.js';
import { RowBudget, type StagedTableSize } from '@/services/canvas/row-budget.js';
import type { DataTable } from '@/services/owid/data-table.js';
import { buildTable, numberColumn, textColumn } from '../helpers/build-table.js';
import { type Caller, expectOwnSqlError, failureOf, openCanvas } from '../helpers/sql-canvas.js';
import { failOnUnhandledRejections, quiet } from '../helpers/virtual-time.js';

const NOW = Date.UTC(2026, 11, 22, 12);
const MINUTE = 60_000;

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

/** A dataset of so many rows. */
const rowsOf = (count: number): DataTable =>
  buildTable(
    [numberColumn('n')],
    Array.from({ length: count }, (_, index) => ['France', `${index + 1}`, index] as const),
  );

/** A dataset of so many rows that says when each one is read, which is while it loads. */
function watchedRows(count: number, onRead: (row: number) => void): DataTable {
  const table = buildTable(
    [textColumn('t')],
    Array.from({ length: count }, (_, row) => ['France', `${row + 1}`, `text ${row}`] as const),
  );
  const [column] = table.columns;
  if (column?.valueType !== 'text') throw new Error('The column should hold text');
  const labels = new Proxy(column.labels, {
    get(target, key) {
      onRead(Number(key));
      return Reflect.get(target, key);
    },
  });
  return { ...table, columns: [{ ...column, labels }] };
}

/** What is left for a tenant to stage, found by staging it. */
async function expectRoomFor(caller: Caller, count: number): Promise<void> {
  expect((await failureOf(caller.stage(rowsOf(count + 1)))).data).toMatchObject({
    reason: 'stage_budget_exceeded',
  });
  await caller.drop((await caller.stage(rowsOf(count))).name);
}

/** Holds the next table back just before it loads. */
function holdNextLoad(): { readonly loading: Promise<void>; readonly release: () => void } {
  const loading = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const { registerTable } = CanvasInstance.prototype;
  vi.spyOn(CanvasInstance.prototype, 'registerTable').mockImplementationOnce(async function (
    this: CanvasInstance,
    ...args
  ) {
    loading.resolve();
    await held.promise;
    return await registerTable.apply(this, args);
  });
  return { loading: loading.promise, release: held.resolve };
}

describe('the limit', () => {
  it('is 2,500,000 rows, and ten minutes make a table idle', () => {
    expect(CANVAS_LIMITS).toMatchObject({ idleMs: 600_000, rows: 2_500_000 });
  });

  it('can be reached and not passed', async () => {
    const caller = openCanvas({ limits: { rows: 1500 } }).caller();
    const first = await caller.stage(rowsOf(1000));
    const error = await failureOf(caller.stage(rowsOf(501)));
    expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
    expect(error.message).toContain('501 rows do not fit beside the 1,000 in tables now in use');
    expect(error.message).toContain('At most 1,500 rows');
    expect(error.data).toEqual({
      inUse: 1000,
      limit: 1500,
      needed: 501,
      reason: 'stage_budget_exceeded',
      recovery: { hint: CANVAS_RECOVERY.stage_budget_exceeded },
      retryable: true,
    });
    const second = await caller.stage(rowsOf(500));
    expect(await caller.heldTables()).toEqual([first.name, second.name].sort());
  });

  it('is each tenant’s own', async () => {
    const { caller } = openCanvas({ limits: { rows: 3 } });
    const [one, two] = [caller('one'), caller('two')];
    await one.stage(rowsOf(3));
    await expect(two.stage(rowsOf(3))).resolves.toMatchObject({ rowCount: 3 });
  });

  it('counts a table no longer once it is dropped', async () => {
    const caller = openCanvas({ limits: { rows: 3 } }).caller();
    const { name } = await caller.stage(rowsOf(3));
    await caller.drop(name);
    await expectRoomFor(caller, 3);
  });
});

describe('calls that stage at once', () => {
  it('see the rows of a table that has yet to load', async () => {
    const caller = openCanvas({ limits: { rows: 5 } }).caller();
    const { loading, release } = holdNextLoad();
    const first = caller.stage(rowsOf(3));
    await loading;
    expect(await caller.heldTables()).toEqual([]);
    const error = await failureOf(caller.stage(rowsOf(3)));
    expect(error.data).toMatchObject({ inUse: 3, needed: 3, reason: 'stage_budget_exceeded' });
    // One that fits doesn't wait for the first.
    const second = await caller.stage(rowsOf(2));
    release();
    const names = [(await first).name, second.name].sort();
    expect(await caller.heldTables()).toEqual(names);
  });

  it('count a table once that has loaded and is not yet recorded', async () => {
    const caller = openCanvas({ limits: { rows: 5 } }).caller();
    const recording = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const set = caller.state.set.bind(caller.state);
    let isFirst = true;
    vi.spyOn(caller.state, 'set').mockImplementation(async (key, ...rest) => {
      if (key.startsWith('df-meta/') && isFirst) {
        isFirst = false;
        recording.resolve();
        await held.promise;
      }
      await set(key, ...rest);
    });
    const first = caller.stage(rowsOf(3));
    await recording.promise;
    expect(await caller.heldTables()).toHaveLength(1);
    const second = await caller.stage(rowsOf(2));
    held.resolve();
    const names = [(await first).name, second.name].sort();
    expect(await caller.heldTables()).toEqual(names);
    expect(await caller.recordedTables()).toEqual(names);
  });

  it('get in as long as there is room, and leave no trace when there is none', async () => {
    const caller = openCanvas({ limits: { rows: 7 } }).caller();
    const calls = await Promise.allSettled(
      Array.from({ length: 5 }, () => caller.stage(rowsOf(3))),
    );
    const staged = calls.flatMap((call) => (call.status === 'fulfilled' ? [call.value.name] : []));
    const refused = calls.flatMap((call) =>
      call.status === 'rejected' ? [call.reason.data.reason] : [],
    );
    expect(staged).toHaveLength(2);
    expect(refused).toEqual(Array(3).fill('stage_budget_exceeded'));
    expect(await caller.heldTables()).toEqual(staged.sort());
    expect(await caller.recordedTables()).toEqual(staged.sort());
    await expectRoomFor(caller, 1);
  });
});

describe('a load that comes to nothing', () => {
  it('leaves no table, no record and no rows taken when it fails', async () => {
    const caller = openCanvas({ limits: { rows: 3 } }).caller();
    const broken = watchedRows(3, (row) => {
      if (row === 1) throw new Error(`Out of Memory Error: ${process.cwd()}`);
    });
    const error = await failureOf(caller.stage(broken));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data).toEqual({
      reason: 'staging_failed',
      recovery: { hint: CANVAS_RECOVERY.staging_failed },
      retryable: true,
    });
    expectOwnSqlError(error);
    expect(await caller.heldTables()).toEqual([]);
    expect(await caller.recordedTables()).toEqual([]);
    await expectRoomFor(caller, 3);
  });

  it('leaves none when it is cancelled halfway', async () => {
    const caller = openCanvas({ limits: { rows: 3 } }).caller();
    const controller = new AbortController();
    const { signal } = controller;
    const table = watchedRows(3, (row) => {
      if (row === 1) controller.abort();
    });
    const error = await failureOf(caller.stage(table, { signal }));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(error.data?.reason).toBeUndefined();
    expect(await caller.heldTables()).toEqual([]);
    expect(await caller.recordedTables()).toEqual([]);
    await expectRoomFor(caller, 3);
  });

  it('gives other work its turn, which can cancel it', async () => {
    const caller = openCanvas().caller();
    const controller = new AbortController();
    const { signal } = controller;
    let last = -1;
    const table = watchedRows(20_001, (row) => {
      if (row === 0) setImmediate(() => controller.abort());
      last = row;
    });
    const error = await failureOf(caller.stage(table, { signal }));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(last).toBeLessThan(20_000);
  });

  it('leaves none when it is cancelled between the last row and the record', async () => {
    const caller = openCanvas({ limits: { rows: 3 } }).caller();
    const controller = new AbortController();
    const { registerTable } = CanvasInstance.prototype;
    vi.spyOn(CanvasInstance.prototype, 'registerTable').mockImplementationOnce(async function (
      this: CanvasInstance,
      ...args
    ) {
      const result = await registerTable.apply(this, args);
      controller.abort();
      return result;
    });
    const error = await failureOf(caller.stage(rowsOf(3), { signal: controller.signal }));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(await caller.heldTables()).toEqual([]);
    expect(await caller.recordedTables()).toEqual([]);
    await expectRoomFor(caller, 3);
  });

  it('fails in this server’s words when the canvas itself is gone', async () => {
    const { caller: callerOf, canvas } = openCanvas();
    const caller = callerOf();
    const { registerTable } = CanvasInstance.prototype;
    vi.spyOn(CanvasInstance.prototype, 'registerTable').mockImplementationOnce(async function (
      this: CanvasInstance,
      ...args
    ) {
      await canvas.drop(this.canvasId, caller.context());
      return await registerTable.apply(this, args);
    });
    const error = await failureOf(caller.stage(rowsOf(1)));
    expect(error.data).toEqual({
      reason: 'staging_failed',
      recovery: { hint: CANVAS_RECOVERY.staging_failed },
      retryable: true,
    });
    expectOwnSqlError(error);
    await expect(caller.stage(rowsOf(1))).resolves.toMatchObject({ rowCount: 1 });
  });

  it('leaves none when its source cannot be recorded', async () => {
    const caller = openCanvas({ limits: { rows: 3 } }).caller();
    const set = caller.state.set.bind(caller.state);
    const storage = vi.spyOn(caller.state, 'set').mockImplementation(async (key, ...rest) => {
      if (key.startsWith('df-meta/')) throw new Error(`EACCES: ${process.cwd()}`);
      await set(key, ...rest);
    });
    const error = await failureOf(caller.stage(rowsOf(3)));
    expect(error.data).toMatchObject({ reason: 'staging_failed' });
    expectOwnSqlError(error);
    storage.mockRestore();
    expect(await caller.heldTables()).toEqual([]);
    await expectRoomFor(caller, 3);
  });
});

describe('a table nobody has read for ten minutes', () => {
  it('makes way, while one that was read stays', async () => {
    const caller = openCanvas({ limits: { rows: 4 } }).caller();
    const idle = await caller.stage(rowsOf(2));
    const read = await caller.stage(rowsOf(2));
    setMinute(9);
    expect((await failureOf(caller.stage(rowsOf(2)))).data).toMatchObject({ inUse: 4 });
    // The engine takes a name in any case, so reading it in any has to count.
    await caller.query(`SELECT 1 FROM ${read.name.toLowerCase()}`);
    setMinute(10);
    const next = await caller.stage(rowsOf(2));
    expect(await caller.heldTables()).toEqual([next.name, read.name].sort());
    expect(await caller.recordedTables()).toEqual([next.name, read.name].sort());
    expect((await failureOf(caller.query(`FROM ${idle.name}`))).data).toMatchObject({
      reason: 'missing_table',
    });
  });

  it('is not one that was only described', async () => {
    const caller = openCanvas({ limits: { rows: 2 } }).caller();
    const { name } = await caller.stage(rowsOf(2));
    setMinute(9);
    await caller.describe(name);
    setMinute(10);
    const next = await caller.stage(rowsOf(2));
    expect(await caller.heldTables()).toEqual([next.name]);
  });

  it('goes only when it has to, the longest unread first', async () => {
    const caller = openCanvas({ limits: { rows: 10 } }).caller();
    const names: string[] = [];
    for (const minute of [0, 1, 2]) {
      setMinute(minute);
      names.push((await caller.stage(rowsOf(3))).name);
    }
    const [first = '', second = '', third = ''] = names;
    // The first is now the last one read.
    await caller.query(`SELECT 1 FROM ${first}`);
    setMinute(30);
    names.push((await caller.stage(rowsOf(1))).name);
    expect(await caller.heldTables()).toEqual(names.toSorted());
    const next = await caller.stage(rowsOf(3));
    expect(await caller.heldTables()).toEqual([first, third, names[3], next.name].sort());
    expect(await caller.heldTables()).not.toContain(second);
  });

  it('stays when dropping every one would still not make room', async () => {
    const caller = openCanvas({ limits: { rows: 5 } }).caller();
    const idle = [await caller.stage(rowsOf(2)), await caller.stage(rowsOf(1))];
    setMinute(30);
    const inUse = await caller.stage(rowsOf(2));
    expect((await failureOf(caller.stage(rowsOf(4)))).data).toMatchObject({
      reason: 'stage_budget_exceeded',
    });
    expect(await caller.heldTables()).toEqual([...idle, inUse].map(({ name }) => name).sort());
  });

  it('stays when it is read just before it would go', async () => {
    const caller = openCanvas({ limits: { rows: 2 } }).caller();
    const { name } = await caller.stage(rowsOf(2));
    setMinute(30);
    const { describe: look } = CanvasInstance.prototype;
    let isRead = false;
    vi.spyOn(CanvasInstance.prototype, 'describe').mockImplementation(async function (
      this: CanvasInstance,
      options,
    ) {
      // The one time it is asked for alone is right before it is dropped.
      if (options?.tableName === name && !isRead) {
        isRead = true;
        await caller.query(`SELECT 1 FROM ${name}`);
      }
      return await look.call(this, options);
    });
    const error = await failureOf(caller.stage(rowsOf(2)));
    expect(isRead).toBe(true);
    expect(error.data).toMatchObject({ inUse: 2, reason: 'stage_budget_exceeded' });
    expect(await caller.rows(`SELECT count(*) n FROM ${name}`)).toEqual([{ n: '2' }]);
  });
});

describe('RowBudget', () => {
  it('lets one call at a time make room', async () => {
    const budget = new RowBudget({ idleMs: 1, rows: 10, tableTtlMs: MINUTE });
    let tables: StagedTableSize[] = [{ expiresAtMs: NOW, name: 'idle', rowCount: 8 }];
    const dropping = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const staged = {
      dropUnread: async () => {
        tables = [];
        dropping.resolve();
        await held.promise;
        return true;
      },
      list: async () => tables,
    };
    const first = budget.reserve('tenant', { name: 'first', rowCount: 8 }, staged);
    await dropping.promise;
    // The idle table is gone and the first call has yet to reserve the rows it left.
    const second = budget.reserve('tenant', { name: 'second', rowCount: 4 }, staged);
    const refused = failureOf(second);
    await quiet();
    held.resolve();
    await first;
    expect((await refused).data).toMatchObject({ inUse: 8, needed: 4 });
  });

  it('counts the tables again when a load ends while it counts', async () => {
    const budget = new RowBudget({ idleMs: 1, rows: 5, tableTtlMs: MINUTE });
    const loaded: StagedTableSize = { expiresAtMs: NOW + MINUTE, name: 'first', rowCount: 3 };
    const nothing = { dropUnread: async () => false, list: async () => [] };
    const release = await budget.reserve('tenant', { name: 'first', rowCount: 3 }, nothing);

    // The first listing began before the table was there and ends after its reservation did.
    const listings: StagedTableSize[][] = [[], [loaded]];
    const second = budget.reserve(
      'tenant',
      { name: 'second', rowCount: 3 },
      {
        dropUnread: async () => false,
        list: async () => {
          if (listings.length === 2) release();
          return listings.shift() ?? [];
        },
      },
    );
    expect((await failureOf(second)).data).toMatchObject({ inUse: 3 });
  });
});
