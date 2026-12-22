/**
 * @fileoverview Stages a dataset's rows as a SQL table, and describes, queries and drops the tables
 * the caller staged.
 * @module services/canvas/canvas-bridge
 *
 * Each tenant has one canvas, which the framework keeps and replaces when it expires. A table's rows
 * are on the canvas and its source is in tenant state, and neither is any use without the other: a
 * table with no record can't be credited, so nothing here shows or queries it.
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance, DataCanvas, TableInfo } from '@cyanheads/mcp-ts-core/canvas';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { createPacer, idGenerator, type Pacer } from '@cyanheads/mcp-ts-core/utils';
import { scopeAnnotations } from '../owid/annotations.js';
import { creditFor } from '../owid/credit.js';
import type { TableColumn } from '../owid/data-table.js';
import { callCancelled } from '../owid/dataset-errors.js';
import type { LoadedDataset } from '../owid/dataset-service.js';
import type { RowSelection } from '../owid/row-selection.js';
import {
  canvasFailed,
  invalidSql,
  isCanvasError,
  missingTable,
  queryTimedOut,
  resultTooLarge,
  sqlBusy,
  stagingFailed,
  type TableColumns,
  tableRequired,
} from './canvas-errors.js';
import { columnKey, describingSql, measuringSql, readColumns } from './result-size.js';
import { RowBudget, type StagedTableSize } from './row-budget.js';
import { rewriteSqlError } from './sql-failure.js';
import { parsingSql, readTableNames } from './sql-statement.js';
import {
  layOutColumns,
  readRows,
  type StagedColumn,
  selectRows,
  spansOfRows,
} from './staged-rows.js';
import {
  deleteRecords,
  listRecordedTables,
  type RecordedColumn,
  readRecords,
  type StageFilters,
  type TableRecord,
  writeRecord,
} from './table-records.js';

const HOUR_MS = 3_600_000;

/** How much may be staged and for how long, and how much a query may take and give. */
export const CANVAS_LIMITS = {
  /** Each holds one of the process's worker threads. Node has four, and other work needs some. */
  concurrentQueries: 2,
  /** How long a table must go unread before it is dropped to make room for another. */
  idleMs: 600_000,
  /** A query's wait for its turn is part of this. */
  queryTimeoutMs: 30_000,
  /** How many can wait for a turn. */
  queuedQueries: 20,
  /**
   * What a result may take, as `result-size.ts` counts it. At this size the reply added at most
   * 440 MB to the process, whatever it held, and 5,000 rows of the widest dataset seen take half.
   */
  resultBytes: 32_000_000,
  /** The engine takes about 130 KB for each, however few the rows. The widest dataset seen has 22. */
  resultColumns: 1000,
  /** Four times the largest dataset measured, or about 200 MB. */
  rows: 2_500_000,
  /** A table expires this long after it was last read. */
  tableTtlMs: HOUR_MS,
} as const;

/** What the bridge needs to know about this deployment. */
export interface CanvasBridgeOptions {
  /** Whether a caller may see every table on its canvas. False when it shares one with strangers. */
  readonly canListTables: boolean;
  /** {@link CANVAS_LIMITS} unless a test needs smaller ones. */
  readonly limits?: Readonly<Record<keyof typeof CANVAS_LIMITS, number>>;
  /** The longest a canvas can live, and so the longest a table's record can be needed. */
  readonly recordTtlSeconds: number;
}

/** What to stage: the rows a `get_data` call selected, all of them and not only its page. */
export interface StageRequest {
  /** The columns to load, labels included. */
  readonly columns: readonly TableColumn[];
  readonly dataset: LoadedDataset;
  /** The arguments that led to `selection`, for the table's description. */
  readonly filters: StageFilters;
  readonly selection: RowSelection;
}

/** A table that was just staged. */
export interface StagedTable {
  /** Which SQL column holds which dataset column. Leaves out those every table has. */
  readonly columns: readonly { readonly column: string; readonly name: string }[];
  readonly expiresAt: string;
  readonly name: string;
  readonly rowCount: number;
}

/** A staged table with everything known about it. */
export interface TableDescription extends TableRecord {
  readonly expiresAt: string;
}

/** The rows a query gave, and the tables they came from. */
export interface QueryAnswer {
  /** In order, and distinct: a repeated name has `:1`, `:2` and so on after it. */
  readonly columns: readonly string[];
  /** More rows matched than were asked for. */
  readonly isTruncated: boolean;
  /** Keyed by {@link columns}. A value is what JSON can hold, so a large integer is a string. */
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  /** Every staged table the SQL reads, in the order it names them. */
  readonly sources: readonly TableRecord[];
}

/** Stages tables and runs SQL over them. One instance serves every tenant. */
export class CanvasBridge {
  readonly #budget: RowBudget;
  readonly #canvas: DataCanvas;
  readonly #canListTables: boolean;
  readonly #limits: NonNullable<CanvasBridgeOptions['limits']>;
  readonly #recordTtlSeconds: number;
  /** Whose turn it is to run SQL. */
  readonly #turns: Pacer;

  constructor(canvas: DataCanvas, options: CanvasBridgeOptions) {
    this.#canvas = canvas;
    this.#canListTables = options.canListTables;
    this.#limits = options.limits ?? CANVAS_LIMITS;
    this.#recordTtlSeconds = options.recordTtlSeconds;
    this.#budget = new RowBudget(this.#limits);
    this.#turns = createPacer({
      maxConcurrent: this.#limits.concurrentQueries,
      maxQueueDepth: this.#limits.queuedQueries,
      name: 'canvas-queries',
    });
  }

  /**
   * Loads the selected rows into a new table and records their source.
   *
   * @throws {McpError} `stage_budget_exceeded` and `staging_failed`, and the code
   *   `RequestCancelled`. No table is left behind by any of them.
   */
  stage(request: StageRequest, ctx: Context): Promise<StagedTable> {
    return withOwnErrors(ctx, () => this.#stage(request, ctx), stagingFailed);
  }

  /**
   * Describes one table, or every table of the caller's, newest first. It doesn't count as reading
   * them, so it doesn't put off their expiry.
   *
   * @throws {McpError} `table_required` and `missing_table`.
   */
  describe(table: string | undefined, ctx: Context): Promise<readonly TableDescription[]> {
    return withOwnErrors(ctx, () => this.#describe(table, ctx), canvasFailed);
  }

  /**
   * Runs one `SELECT` over the caller's tables, which puts off the expiry of each one it reads. It
   * waits its turn when others are running.
   *
   * @param limit - The most rows to return.
   * @throws {McpError} `missing_table`, `sql_not_allowed`, `invalid_sql`, `sql_execution_error`,
   *   `query_timeout`, `query_out_of_memory`, `result_too_large` and `sql_busy`, and the code
   *   `RequestCancelled`.
   */
  query(sql: string, limit: number, ctx: Context): Promise<QueryAnswer> {
    const { queryTimeoutMs } = this.#limits;
    const deadline = AbortSignal.timeout(queryTimeoutMs);
    const signal = AbortSignal.any([ctx.signal, deadline]);
    const latestStart = Date.now() + queryTimeoutMs / 2;
    // One that starts with most of its time gone is stopped by the others and not by its own work.
    let wasHeldUp = true;
    const run = () => {
      wasHeldUp = Date.now() > latestStart;
      return this.#query(sql, { ctx, limit, signal });
    };
    return withOwnErrors(
      ctx,
      () =>
        this.#turns.run(run, { signal }).catch((error: unknown) => {
          if (isShed(error)) throw sqlBusy(error);
          // Past the deadline any failure is the deadline's, whatever the engine calls it.
          if (!deadline.aborted) throw error;
          throw wasHeldUp ? sqlBusy(error) : queryTimedOut(queryTimeoutMs, error);
        }),
      canvasFailed,
    );
  }

  /** Drops a table and its record. False when the caller has no such table. */
  drop(table: string, ctx: Context): Promise<boolean> {
    return withOwnErrors(
      ctx,
      async () => {
        const canvas = await this.#liveCanvas(ctx);
        const name = canonicalName(table);
        return canvas && name !== undefined ? await dropTable(canvas, name, ctx) : false;
      },
      canvasFailed,
    );
  }

  async #describe(table: string | undefined, ctx: Context): Promise<readonly TableDescription[]> {
    if (table === undefined && !this.#canListTables) throw tableRequired();
    const canvas = await this.#liveCanvas(ctx);
    const live = canvas ? await this.#clearExpired(canvas, ctx, ctx.signal) : [];
    const name = table === undefined ? undefined : canonicalName(table);
    const wanted = table === undefined ? live : live.filter((item) => item.name === name);
    const records = await readRecords(
      ctx.state,
      wanted.map((item) => item.name),
    );
    const described = wanted.flatMap(({ expiresAtMs, name: found }) => {
      const record = records.get(found);
      return record ? [{ ...record, expiresAt: new Date(expiresAtMs).toISOString() }] : [];
    });
    if (table !== undefined && described.length === 0) throw missingTable([table]);
    return described.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async #query(
    sql: string,
    call: { readonly ctx: Context; readonly limit: number; readonly signal: AbortSignal },
  ): Promise<QueryAnswer> {
    const { ctx, limit, signal } = call;
    const canvas = await this.#liveCanvas(ctx);
    if (!canvas) throw missingTable([]);
    // Before the SQL is sent in any form, since a table named in it has its expiry put off.
    const live = await this.#clearExpired(canvas, ctx, signal);
    const parsed = await canvas.query(parsingSql(sql), { rowLimit: 1, signal });
    const written = readTableNames(String(parsed.rows[0]?.parsed), sql);
    const sources = await findSources(written, live, ctx);
    const { resultBytes, resultColumns } = this.#limits;
    const run = (text: string, rowLimit: number) =>
      canvas.query(text, { denySystemCatalogs: true, rowLimit, signal }).catch((error: unknown) => {
        throw rewriteSqlError(error, { resultBytes, sql, tables: sources.map(columnsOf) });
      });
    const described = await run(describingSql(sql), resultColumns);
    if (described.truncated) throw resultTooLarge({ columns: resultColumns });
    const columns = readColumns(described.rows);
    // One more row than asked for tells whether there are more, so it is read and counted too.
    const measuring = measuringSql(sql, columns, { bytes: resultBytes, rows: limit + 1 });
    const result = await run(keepAlive(measuring, sources), limit);
    const names = distinctColumns(columns.map(({ name }) => name));
    return {
      columns: names,
      isTruncated: result.truncated === true,
      rows: result.rows.map((row) =>
        Object.fromEntries(names.map((name, index) => [name, row[columnKey(index)]])),
      ),
      sources,
    };
  }

  async #stage({ columns, dataset, filters, selection }: StageRequest, ctx: Context) {
    const rows = selectRows(dataset.table, selection);
    const layout = layOutColumns(dataset.table, columns);
    const name = newTableName();
    const canvas = await this.#canvas.acquireShared(ctx, { onReplace: () => forgetTables(ctx) });
    const release = await this.#budget.reserve(
      canvas.tenantId,
      { name, rowCount: rows.length },
      {
        list: () => this.#clearExpired(canvas, ctx, ctx.signal),
        dropUnread: async ({ expiresAtMs, name: idle }) => {
          const [now] = await describeTables(canvas, ctx.signal, idle);
          const isUnread = now && Date.parse(now.expiresAt ?? '') === expiresAtMs;
          return isUnread ? await dropTable(canvas, idle, ctx) : false;
        },
      },
    );
    try {
      const { tableTtlMs } = this.#limits;
      await canvas.registerTable(name, readRows(layout, rows), {
        schema: layout.map(({ column, type }) => ({ name: column, type })),
        signal: ctx.signal,
        ttlMs: tableTtlMs,
      });
      const expiresAt = new Date(Date.now() + tableTtlMs).toISOString();
      try {
        // A caller that has gone never learns the table's name.
        ctx.signal.throwIfAborted();
        const annotations = scopeAnnotations(columns, spansOfRows(dataset.table, rows));
        const { note, title, url } = dataset;
        const record: TableRecord = {
          annotations,
          columns: layout.map(recordColumn),
          createdAt: new Date().toISOString(),
          credit: creditFor(url, columns),
          dataset: dataset.dataset,
          filters,
          ...(note !== undefined && { note }),
          rowCount: rows.length,
          table: name,
          title,
          url,
        };
        await writeRecord(ctx.state, record, this.#recordTtlSeconds);
      } catch (error) {
        await dropIfThere(canvas, name);
        throw error;
      }
      ctx.log.info('Staged a table', { rowCount: rows.length, table: name });
      return {
        columns: layout.flatMap(({ column, source }) =>
          source ? [{ column, name: source.name }] : [],
        ),
        expiresAt,
        name,
        rowCount: rows.length,
      };
    } finally {
      release();
    }
  }

  /** The caller's canvas, or `undefined` when it has none or the one it had expired. */
  #liveCanvas(ctx: Context): Promise<CanvasInstance | undefined> {
    return this.#canvas.acquireShared(ctx, { create: false, onReplace: () => forgetTables(ctx) });
  }

  /**
   * Drops the tables that have expired, deletes the records of tables that are gone, and returns the
   * rest. The framework drops an expired table too, but only when its timer next runs, and it knows
   * nothing of the records.
   */
  async #clearExpired(
    canvas: CanvasInstance,
    ctx: Context,
    signal: AbortSignal,
  ): Promise<readonly StagedTableSize[]> {
    // Records first. The other way round, one written in between would seem to have no table.
    const recorded = await listRecordedTables(ctx.state);
    const now = Date.now();
    const tables = (await describeTables(canvas, signal)).map(
      ({ expiresAt, name, rowCount }): StagedTableSize => ({
        // One without an expiry has only just finished loading.
        expiresAtMs:
          expiresAt === undefined ? now + this.#limits.tableTtlMs : Date.parse(expiresAt),
        name,
        rowCount,
      }),
    );
    const live = tables.filter(({ expiresAtMs }) => expiresAtMs > now);
    for (const { expiresAtMs, name } of tables)
      if (expiresAtMs <= now) await dropIfThere(canvas, name);
    const names = new Set(live.map(({ name }) => name));
    await deleteRecords(
      ctx.state,
      recorded.filter((name) => !names.has(name)),
    );
    return live;
  }
}

let bridge: CanvasBridge | undefined;

/** Creates the bridge. Call it in `setup()` when the framework has a canvas. */
export function initCanvasBridge(canvas: DataCanvas, options: CanvasBridgeOptions): CanvasBridge {
  bridge = new CanvasBridge(canvas, options);
  return bridge;
}

/** The bridge {@link initCanvasBridge} created. */
export function getCanvasBridge(): CanvasBridge {
  if (!bridge) throw new Error('initCanvasBridge() has not run; call it in setup().');
  return bridge;
}

const NAME_CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function newTableName(): string {
  const part = () => idGenerator.generateRandomString(5, NAME_CHARACTERS);
  return `df_${part()}_${part()}`;
}

/** A table name in the case it was made with, or `undefined` for text no table can be named. */
function canonicalName(input: string): string | undefined {
  const parts = /^df_([a-z0-9]{5}_[a-z0-9]{5})$/i.exec(input.trim());
  return parts ? `df_${parts[1]?.toUpperCase()}` : undefined;
}

/** The records of the tables a statement reads. */
async function findSources(
  written: readonly string[],
  live: readonly StagedTableSize[],
  ctx: Context,
): Promise<readonly TableRecord[]> {
  const records = await readRecords(
    ctx.state,
    live
      .map(({ name }) => name)
      .filter((name) => written.some((text) => canonicalName(text) === name)),
  );
  const sources = new Set<TableRecord>();
  const missing: string[] = [];
  for (const text of written) {
    const record = records.get(canonicalName(text) ?? '');
    if (record) sources.add(record);
    else missing.push(text);
  }
  if (missing.length > 0) throw missingTable(missing);
  return [...sources];
}

/**
 * The SQL with its tables' names after it in a comment. The framework puts off a table's expiry when
 * its exact name is in the SQL, while the engine takes a name in any case, so a table in use could
 * otherwise look idle. SQL that has been parsed has no open quote or comment to swallow this one.
 */
function keepAlive(sql: string, sources: readonly TableRecord[]): string {
  return `${sql}\n-- ${sources.map(({ table }) => table).join(' ')}`;
}

/**
 * A query's columns as its rows are keyed. The engine's client numbers a repeated name, and two that
 * end up the same would leave one value where there were two.
 */
function distinctColumns(names: readonly string[]): readonly string[] {
  const counts = new Map<string, number>();
  const distinct = names.map((name) => {
    const count = counts.get(name) ?? 0;
    counts.set(name, count + 1);
    return count === 0 ? name : `${name}:${count}`;
  });
  const repeated = distinct.find((name, index) => distinct.indexOf(name) !== index);
  if (repeated !== undefined) {
    throw invalidSql({
      kind: 'other',
      literals: [repeated],
      sentence: `Two columns of the result are named ${repeated}. Give each its own name with AS.`,
    });
  }
  return distinct;
}

function columnsOf({ columns, table }: TableRecord): TableColumns {
  return { columns: columns.map(({ column }) => column), table };
}

function recordColumn({ column, source, type }: StagedColumn): RecordedColumn {
  if (!source) return { column, type };
  const { name, role, title, unit } = source;
  return {
    column,
    isProjection: role === 'projection',
    name,
    title,
    type,
    ...(unit !== undefined && { unit }),
  };
}

/**
 * The canvas's tables, or the one named. The canvas lists them and then counts each one's rows, and
 * fails if another call drops one in between, so it is then asked again.
 */
async function describeTables(
  canvas: CanvasInstance,
  signal: AbortSignal,
  tableName?: string,
): Promise<readonly TableInfo[]> {
  for (;;) {
    try {
      return await canvas.describe({
        kind: 'table',
        signal,
        ...(tableName !== undefined && { tableName }),
      });
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }
  }
}

/** Whether a call was turned away because as many as can wait were waiting. */
function isShed(error: unknown): boolean {
  return error instanceof McpError && error.data?.reason === 'pacer_shed';
}

function isMissingTable(error: unknown): boolean {
  return error instanceof McpError && error.data?.reason === 'missing_table';
}

/**
 * Drops a table. The canvas looks for it first and drops it after, and fails when another call drops
 * it in between.
 *
 * @returns Whether this call dropped it.
 */
async function dropIfThere(canvas: CanvasInstance, name: string): Promise<boolean> {
  try {
    return await canvas.drop(name);
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

async function dropTable(canvas: CanvasInstance, name: string, ctx: Context): Promise<boolean> {
  const isDropped = await dropIfThere(canvas, name);
  await deleteRecords(ctx.state, [name]);
  return isDropped;
}

/** Deletes every record, for a canvas that has expired with all its tables. */
async function forgetTables(ctx: Context): Promise<void> {
  await deleteRecords(ctx.state, await listRecordedTables(ctx.state));
}

/**
 * Runs a task so that it fails only with errors of this server's own.
 *
 * @param rebuild - Makes one from anything else that is thrown.
 */
async function withOwnErrors<T>(
  ctx: Context,
  task: () => Promise<T>,
  rebuild: (error: unknown) => McpError,
): Promise<T> {
  try {
    return await task();
  } catch (error) {
    // First, because a cancelled call can surface as any failure, a timeout among them.
    if (ctx.signal.aborted) throw callCancelled(error);
    throw isCanvasError(error) ? error : rebuild(error);
  }
}
