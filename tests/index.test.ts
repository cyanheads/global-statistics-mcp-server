/**
 * @fileoverview Tests what the entry point sets up for each kind of deployment. The framework's
 * launcher is held back, so what the server passes to it can be used without starting anything.
 * @module tests/index.test
 */

import type { createApp } from '@cyanheads/mcp-ts-core';
import { parseConfig } from '@cyanheads/mcp-ts-core/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openCanvas } from './helpers/sql-canvas.js';

type AppOptions = NonNullable<Parameters<typeof createApp>[0]>;

const launch = vi.hoisted(() => vi.fn());

vi.mock('@cyanheads/mcp-ts-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core')>()),
  createApp: launch,
}));

const SIGNED = { MCP_AUTH_MODE: 'jwt', MCP_AUTH_SECRET_KEY: 'k'.repeat(32) };

beforeEach(() => {
  vi.resetModules();
  launch.mockReset();
  vi.stubEnv('CANVAS_PROVIDER_TYPE', undefined);
  vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', undefined);
  vi.stubEnv('GLOBALSTATS_DATAFRAME_DROP_ENABLED', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** What the entry point hands the framework. */
async function readOptions(): Promise<AppOptions> {
  await import('@/index.js');
  expect(launch).toHaveBeenCalledOnce();
  return launch.mock.calls[0]?.[0] as AppOptions;
}

const toolOf = ({ tools }: AppOptions, name: string) => {
  const found = tools?.find((tool) => tool.name === name);
  if (!found) throw new Error(`There is no tool ${name}`);
  return found as Parameters<ReturnType<ReturnType<typeof openCanvas>['caller']>['answer']>[0];
};

describe('listing tables without naming one', () => {
  /** A caller of a server that was set up in this environment. */
  async function start(env: Record<string, string>) {
    const options = await readOptions();
    const { caller, canvas } = openCanvas();
    options.setup?.({ canvas, config: parseConfig(env) } as unknown as Parameters<
      NonNullable<AppOptions['setup']>
    >[0]);
    return { caller: caller(), describeTool: toolOf(options, 'globalstats_dataframe_describe') };
  }

  it.each([
    ['over stdio', { MCP_TRANSPORT_TYPE: 'stdio' }],
    ['by default', {}],
    ['over HTTP with a token', { ...SIGNED, MCP_TRANSPORT_TYPE: 'http' }],
  ])('works %s, where nobody else’s are on the canvas', async (_, env) => {
    const { caller, describeTool } = await start(env);
    const { result } = await caller.answer<{ tables: object[] }>(describeTool, {});
    expect(result.tables).toEqual([]);
  });

  it('is refused over HTTP with auth off, where every caller shares one', async () => {
    const { caller, describeTool } = await start({
      MCP_AUTH_MODE: 'none',
      MCP_TRANSPORT_TYPE: 'http',
    });
    const { error } = await caller.refusal(describeTool, {});
    expect(error.data).toMatchObject({ reason: 'table_required' });
  });
});

describe('the canvas', () => {
  it('is turned on when the operator says nothing', async () => {
    await readOptions();
    expect(process.env.CANVAS_PROVIDER_TYPE).toBe('duckdb');
  });

  it('stays off when it was turned off, and the server is set up without it', async () => {
    vi.stubEnv('CANVAS_PROVIDER_TYPE', 'none');
    const options = await readOptions();
    expect(process.env.CANVAS_PROVIDER_TYPE).toBe('none');
    expect(options.instructions).not.toMatch(/dataframe|SQL/);
    const config = parseConfig({ CANVAS_PROVIDER_TYPE: 'none' });
    expect(() =>
      options.setup?.({ config } as unknown as Parameters<NonNullable<AppOptions['setup']>>[0]),
    ).not.toThrow();
  });
});
