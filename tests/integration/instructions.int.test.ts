/**
 * @fileoverview Tests that the instructions speak only of tools the same server has. Each case loads
 * the whole server afresh, which takes real time. The framework's launcher is held back.
 * @module tests/integration/instructions.int.test
 */

import type { createApp } from '@cyanheads/mcp-ts-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AppOptions = NonNullable<Parameters<typeof createApp>[0]>;

const launch = vi.hoisted(() => vi.fn());

vi.mock('@cyanheads/mcp-ts-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core')>()),
  createApp: launch,
}));

const ALWAYS = [
  'globalstats_describe_dataset',
  'globalstats_get_data',
  'globalstats_rank_entities',
  'globalstats_search_charts',
  'globalstats_search_indicators',
];
const SQL = ['globalstats_dataframe_describe', 'globalstats_dataframe_query'];

const toolsIn = (text: string): string[] => [
  ...new Set(text.match(/\bglobalstats_[a-z_]*[a-z]/g) ?? []),
];

describe('the server that sends them', () => {
  beforeEach(() => {
    vi.resetModules();
    launch.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    [undefined, undefined, [...ALWAYS, ...SQL]],
    ['duckdb', 'false', [...ALWAYS, ...SQL]],
    ['duckdb', 'true', [...ALWAYS, ...SQL, 'globalstats_dataframe_drop']],
    ['none', undefined, ALWAYS],
    ['none', 'true', ALWAYS],
  ])('has every tool they name: canvas %s, drop %s', async (canvas, drop, expected) => {
    vi.stubEnv('CANVAS_PROVIDER_TYPE', canvas);
    vi.stubEnv('GLOBALSTATS_DATAFRAME_DROP_ENABLED', drop);
    await import('@/index.js');
    expect(launch).toHaveBeenCalledOnce();
    const options = launch.mock.calls[0]?.[0] as AppOptions;
    const { instructions, tools = [] } = options;
    // The framework registers no tool that carries this mark.
    const registered = tools.filter((tool) => !('__mcpDisabled' in tool)).map(({ name }) => name);
    expect(registered.sort()).toEqual([...expected].sort());

    const named = toolsIn(String(instructions));
    expect(named).toEqual(expect.arrayContaining(ALWAYS));
    expect(named.filter((name) => !registered.includes(name))).toEqual([]);
    expect(named.some((name) => SQL.includes(name))).toBe(canvas !== 'none');
  });
});
