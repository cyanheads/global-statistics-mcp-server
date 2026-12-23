/**
 * @fileoverview Staged tables on a real SQL engine, as the callers of a deployment see them. Every
 * canvas a test opens has an engine of its own, which is closed when the test ends. Tests that use it
 * go in `tests/integration`, because an engine takes real time.
 * @module tests/helpers/sql-canvas
 */

import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context, ContextState } from '@cyanheads/mcp-ts-core';
import {
  CanvasRegistry,
  DataCanvas,
  DEFAULT_CANVAS_REGISTRY_OPTIONS,
  DuckdbProvider,
} from '@cyanheads/mcp-ts-core/canvas';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
// Loaded here, and not by the canvas on first use, so that no test's time goes to that.
import { DuckDBConnection } from '@duckdb/node-api';
import { expect, onTestFinished, vi } from 'vitest';
import {
  CANVAS_LIMITS,
  type CanvasBridge,
  type CanvasBridgeOptions,
  initCanvasBridge,
  type QueryAnswer,
  type StagedTable,
  type TableDescription,
} from '@/services/canvas/canvas-bridge.js';
import type { StageFilters } from '@/services/canvas/table-records.js';
import type { DataTable } from '@/services/owid/data-table.js';
import type { LoadedDataset } from '@/services/owid/dataset-service.js';
import type { TimeRange } from '@/services/owid/row-selection.js';
import type { ErrorResult } from './error-result.js';
import { textOf } from './markdown-reader.js';

const WEEK_SECONDS = 604_800;
const RECORD_PREFIX = 'df-meta/';

/** The tool definition's type, whatever its schemas are. */
type AnyTool = Parameters<typeof runToolContract>[0];

/** How a deployment differs from a local one with the usual limits. */
export interface CanvasSetup {
  /** False where every caller shares one canvas. */
  readonly canListTables?: boolean;
  readonly limits?: Partial<NonNullable<CanvasBridgeOptions['limits']>>;
  readonly memoryLimitMb?: number;
}

/** Which of a dataset's rows and columns to stage. All of them but the labels when left out. */
export interface StageChoice {
  readonly columns?: readonly string[];
  readonly entities?: readonly string[];
  readonly filters?: StageFilters;
  readonly latestOnly?: boolean;
  readonly signal?: AbortSignal;
  readonly times?: TimeRange;
}

/** A deployment's canvas with the bridge to it, which the dataframe tools also use. */
export interface TestCanvas {
  readonly bridge: CanvasBridge;
  /** Someone who calls this deployment. Each tenant has its own tables and state. */
  readonly caller: (tenantId?: string) => Caller;
  readonly canvas: DataCanvas;
}

/** What a caller reaches, and as whom. */
interface Connection {
  readonly bridge: CanvasBridge;
  readonly canvas: DataCanvas;
  /** Makes this canvas the one the tools use, which is the one connected last. */
  readonly connect: () => void;
  readonly tenantId: string;
}

/**
 * Opens a canvas until the test ends. Fake the clock first in a test that moves it: the canvas keeps
 * the one it finds.
 *
 * @param whenDone - Takes what closes the canvas. Pass `afterAll` for one that tests which only read
 *   share.
 */
export function openCanvas(
  setup: CanvasSetup = {},
  whenDone: (close: () => Promise<void>) => void = onTestFinished,
): TestCanvas {
  const provider = new DuckdbProvider({
    defaultRowLimit: 10_000,
    exportRootPath: join(tmpdir(), 'global-statistics-exports'),
    memoryLimitMb: setup.memoryLimitMb ?? 256,
    schemaSniffRows: 100,
  });
  // The timer that drops expired tables is off, as it is between two of its runs.
  const registry = new CanvasRegistry(provider, {
    ...DEFAULT_CANVAS_REGISTRY_OPTIONS,
    sweeperIntervalMs: 0,
  });
  const canvas = new DataCanvas(provider, registry);
  whenDone(() => canvas.shutdown(createMockContext()));
  const connect = () =>
    initCanvasBridge(canvas, {
      canListTables: setup.canListTables ?? true,
      limits: { ...CANVAS_LIMITS, ...setup.limits },
      recordTtlSeconds: WEEK_SECONDS,
    });
  const bridge = connect();
  return {
    bridge,
    caller: (tenantId = 'default') => new Caller({ bridge, canvas, connect, tenantId }),
    canvas,
  };
}

/** One tenant, whose state lasts from call to call. */
export class Caller {
  readonly #bridge: CanvasBridge;
  readonly #canvas: DataCanvas;
  readonly #connect: () => void;
  readonly #tenantId: string;
  /** What is stored for the tenant. Replace a method of it to make storage fail. */
  readonly state: ContextState;

  constructor({ bridge, canvas, connect, tenantId }: Connection) {
    this.#bridge = bridge;
    this.#canvas = canvas;
    this.#connect = connect;
    this.#tenantId = tenantId;
    this.state = createMockContext({ tenantId }).state;
  }

  /** The context of one call. */
  context(signal?: AbortSignal): Context {
    const { state } = this;
    return withState(
      createMockContext({ tenantId: this.#tenantId, ...(signal && { signal }) }),
      state,
    );
  }

  stage(source: DataTable | LoadedDataset, choice: StageChoice = {}): Promise<StagedTable> {
    const dataset = 'table' in source ? source : datasetOf(source);
    const { table } = dataset;
    const columns = table.columns.filter(({ name, role }) =>
      choice.columns ? choice.columns.includes(name) : role !== 'label',
    );
    return this.#bridge.stage(
      {
        columns,
        dataset,
        filters: choice.filters ?? {},
        selection: {
          columns: columns.filter(({ role }) => role !== 'label'),
          entities: choice.entities?.map((name) =>
            table.entities.findIndex((entity) => entity.name === name),
          ),
          latestOnly: choice.latestOnly ?? false,
          times: choice.times ?? { end: table.timeAxis.periods.length, start: 0 },
        },
      },
      this.context(choice.signal),
    );
  }

  query(
    sql: string,
    { limit = 100, signal }: { readonly limit?: number; readonly signal?: AbortSignal } = {},
  ): Promise<QueryAnswer> {
    return this.#bridge.query(sql, limit, this.context(signal));
  }

  /** The rows of a query that must succeed. */
  async rows(sql: string): Promise<QueryAnswer['rows']> {
    return (await this.query(sql)).rows;
  }

  describe(table?: string): Promise<readonly TableDescription[]> {
    return this.#bridge.describe(table, this.context());
  }

  drop(table: string): Promise<boolean> {
    return this.#bridge.drop(table, this.context());
  }

  /** The tables the engine holds for the tenant, as it lists them itself. */
  async heldTables(): Promise<string[]> {
    const instance = await this.#canvas.acquireShared(this.context(), { create: false });
    return ((await instance?.describe()) ?? []).map(({ name }) => name).sort();
  }

  /** The tables whose source is stored. */
  async recordedTables(): Promise<string[]> {
    const { items } = await this.state.list(RECORD_PREFIX);
    return items.map(({ key }) => key.slice(RECORD_PREFIX.length)).sort();
  }

  /** Runs a tool that must succeed, and gives both surfaces of its result as a client gets them. */
  async answer<T>(
    tool: AnyTool,
    input: Record<string, unknown>,
  ): Promise<{ result: T; text: string }> {
    const { isError, structuredContent, text } = await this.#run(tool, input);
    expect(isError, text).toBeFalsy();
    return { result: structuredContent as T, text };
  }

  /** Runs a tool that must fail. */
  async refusal(
    tool: AnyTool,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ErrorResult> {
    const { isError, structuredContent, text } = await this.#run(tool, input, signal);
    expect(isError, text).toBe(true);
    return { ...(structuredContent as Pick<ErrorResult, 'error'>), text };
  }

  async #run(tool: AnyTool, input: Record<string, unknown>, signal?: AbortSignal) {
    this.#connect();
    const stored: AnyTool = {
      ...tool,
      handler: (args, ctx) => tool.handler(args, withState(ctx, this.state)),
    };
    const result = await runToolContract(stored, input, {
      context: { tenantId: this.#tenantId, ...(signal && { signal }) },
    });
    // As a client receives it, where a field that is undefined is absent.
    return { ...JSON.parse(JSON.stringify(result)), text: textOf(result.content) };
  }
}

/** A dataset as it is once loaded, around a table made for a test. */
export function datasetOf(
  table: DataTable,
  { dataset = 'test-data', ...rest }: Partial<Omit<LoadedDataset, 'ref' | 'table'>> = {},
): LoadedDataset {
  return {
    dataset,
    ref: { kind: 'chart', slug: dataset, view: new Map() },
    retrievedAt: '2026-12-22T12:00:00.000Z',
    table,
    title: 'Test data',
    url: `https://ourworldindata.org/grapher/${dataset}`,
    ...rest,
  };
}

/** The error of a call that must fail. */
export async function failureOf(call: Promise<unknown>): Promise<McpError> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(McpError);
  return error as McpError;
}

/** How the engine starts its messages, and what it puts in them besides. */
const ENGINE_TEXT =
  /\b(?:Binder|Catalog|Conversion|Invalid Input|IO|Memory|Out of Range|Parser|Permission|INTERNAL) Error|LINE \d|Did you mean|Candidate|mcp-canvas|memory_limit|canvas/i;

/** Nothing the engine wrote, and no path of this machine, is in what a caller sees. */
export function expectNoEngineText(seen: string): void {
  expect(seen).not.toMatch(ENGINE_TEXT);
  for (const path of [tmpdir(), homedir(), process.cwd()]) expect(seen).not.toContain(path);
}

/** The same for an error, which also keeps none of the messages it was made from. */
export function expectOwnSqlError(error: McpError): void {
  const seen = `${error.message} ${JSON.stringify(error.data ?? {})}`;
  expectNoEngineText(seen);
  for (let cause = error.cause; cause instanceof Error; cause = cause.cause) {
    expect(seen).not.toContain(cause.message);
  }
}

/** The context with the tenant's lasting state, which a cancelled call can no longer use. */
function withState(ctx: Context, state: ContextState): Context {
  const guarded = new Proxy(state, {
    get(target, key) {
      const member: unknown = Reflect.get(target, key);
      if (typeof member !== 'function') return member;
      return async (...args: unknown[]) => {
        ctx.signal.throwIfAborted();
        return await member.apply(target, args);
      };
    },
  });
  return Object.create(ctx, { state: { enumerable: true, value: guarded } }) as Context;
}

/** Calls back once the engine has begun a query that starts with `SELECT count(*)`. */
export function whenBegun(callback: () => void): void {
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

/** Puts the time limit of the next query in the test's hands. */
export function holdDeadline() {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
  const pass = () => deadline.abort(new DOMException('It took too long', 'TimeoutError'));
  return { pass, timeout };
}
