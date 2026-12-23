/**
 * @fileoverview Tests what a client is offered under every combination of the operator's switches,
 * as `tools/list` gives it, and that nothing speaks of SQL where there is none.
 * @module tests/mcp-server/tools/tool-switches.test
 */

import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { createWorkerHandler } from '@cyanheads/mcp-ts-core/worker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeUpstream } from '../../helpers/fake-upstream.js';
import { textOf } from '../../helpers/markdown-reader.js';
import { serveOwid } from '../../helpers/owid-site.js';

const DEFINITIONS = new URL('../../../src/mcp-server/tools/definitions/', import.meta.url);

/** Anything a caller could take for an offer of SQL. */
const SQL_WORDS = /dataframe|\bSQL\b|\bstag(?:e|ed|es|ing)\b|\bdf_|duckdb|canvas|is_former/i;

/** The most rows or hits each tool with a `limit` returns. */
const CAPS = {
  globalstats_dataframe_query: 5000,
  globalstats_get_data: 5000,
  globalstats_rank_entities: 5000,
  globalstats_search_charts: 100,
  globalstats_search_indicators: 100,
};

const DATAFRAME_TOOLS = [
  'globalstats_dataframe_describe',
  'globalstats_dataframe_query',
  'globalstats_dataframe_drop',
];

interface Switches {
  readonly canvas: boolean;
  readonly clamp: boolean;
  readonly drop: boolean;
}

interface ListedTool {
  readonly inputSchema: { readonly properties: Record<string, { readonly maximum?: number }> };
  readonly name: string;
  readonly outputSchema: { readonly properties: Record<string, unknown> };
}

const COMBINATIONS = [true, false].flatMap((canvas) =>
  [true, false].flatMap((clamp) => [true, false].map((drop) => ({ canvas, clamp, drop }))),
);

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Imports every tool file as a server with these switches does. */
async function loadTools({ canvas, clamp, drop }: Switches): Promise<AnyToolDefinition[]> {
  vi.stubEnv('CANVAS_PROVIDER_TYPE', canvas ? 'duckdb' : 'none');
  vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', String(clamp));
  vi.stubEnv('GLOBALSTATS_DATAFRAME_DROP_ENABLED', String(drop));
  const files = readdirSync(DEFINITIONS).filter((file) => file.endsWith('.tool.ts'));
  const modules = await Promise.all(
    files.map((file) => import(fileURLToPath(new URL(file, DEFINITIONS)))),
  );
  return modules.flatMap((module) => Object.values(module) as AnyToolDefinition[]);
}

/** What `tools/list` answers for these tools. */
async function listTools(tools: AnyToolDefinition[]): Promise<ListedTool[]> {
  // The tools have read it. What lists them runs without an engine.
  vi.stubEnv('CANVAS_PROVIDER_TYPE', 'none');
  const handler = createWorkerHandler({ name: 'test', title: 'test', tools });
  const version = '2026-07-28';
  const request = new Request('http://localhost/mcp', {
    body: JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/list',
      params: {
        _meta: {
          'io.modelcontextprotocol/clientCapabilities': {},
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
          'io.modelcontextprotocol/protocolVersion': version,
        },
      },
    }),
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-method': 'tools/list',
      'mcp-protocol-version': version,
    },
    method: 'POST',
  });
  const context = { passThroughOnException() {}, props: {}, waitUntil() {} };
  const response = await handler.fetch(request, { LOG_LEVEL: 'emerg' }, context as never);
  const { result } = (await response.json()) as { result: { tools: ListedTool[] } };
  return result.tools;
}

describe.each(COMBINATIONS)('with canvas $canvas, clamp $clamp and drop $drop', (switches) => {
  const { canvas, clamp, drop } = switches;

  it('every definition is valid', async () => {
    const { errors, warnings } = validateDefinitions({ tools: await loadTools(switches) });
    expect({ errors, warnings }).toEqual({ errors: [], warnings: [] });
  });

  it('a client is offered what the switches allow', async () => {
    const tools = await listTools(await loadTools(switches));
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(DATAFRAME_TOOLS.map((name) => byName.has(name))).toEqual([
      canvas,
      canvas,
      canvas && drop,
    ]);

    const getData = byName.get('globalstats_get_data');
    expect('stage' in (getData?.inputSchema.properties ?? {})).toBe(canvas);
    expect('table' in (getData?.outputSchema.properties ?? {})).toBe(canvas);

    const maximums = [...byName.values()].flatMap(({ inputSchema, name }) =>
      inputSchema.properties.limit ? [[name, inputSchema.properties.limit.maximum]] : [],
    );
    const expected = Object.entries(CAPS)
      .filter(([name]) => byName.has(name))
      .map(([name, cap]) => [name, clamp ? undefined : cap]);
    expect(Object.fromEntries(maximums)).toEqual(Object.fromEntries(expected));
  });
});

describe('without a canvas', () => {
  const off = { canvas: false, clamp: true, drop: true };

  it('no tool a client is offered mentions SQL, in its texts or its errors', async () => {
    const tools = await loadTools(off);
    const listed = await listTools(tools);
    expect(listed.length).toBeGreaterThanOrEqual(5);
    for (const tool of listed) {
      expect(JSON.stringify(tool), tool.name).not.toMatch(SQL_WORDS);
      const { errors } = tools.find(({ name }) => name === tool.name) ?? expect.fail();
      expect(JSON.stringify(errors), tool.name).not.toMatch(SQL_WORDS);
    }
  });

  it('those words are found with one, so their absence means something', async () => {
    const listed = await listTools(await loadTools({ ...off, canvas: true }));
    const mentioning = listed.filter((tool) => SQL_WORDS.test(JSON.stringify(tool)));
    expect(mentioning.map(({ name }) => name).sort()).toEqual(
      ['globalstats_get_data', ...DATAFRAME_TOOLS].sort(),
    );
  });

  describe('globalstats_get_data', () => {
    async function getData(input: Record<string, unknown>) {
      const tools = await loadTools(off);
      serveOwid(new FakeUpstream().install());
      // The same copies of the services as the tool has.
      const { initChartService } = await import('@/services/owid/chart-service.js');
      const { initDatasetService } = await import('@/services/owid/dataset-service.js');
      const { initIndicatorService } = await import('@/services/owid/indicator-service.js');
      const { OwidClient } = await import('@/services/owid/owid-client.js');
      const client = new OwidClient({ version: '1.2.3' });
      initDatasetService(initChartService(client), initIndicatorService(client));
      const tool = tools.find(({ name }) => name === 'globalstats_get_data') ?? expect.fail();
      const result = await runToolContract(tool, input);
      return { isError: false, ...result, text: textOf(result.content) };
    }

    it('has only the next page to offer for more rows', async () => {
      const { structuredContent, text } = await getData({ dataset: 'life-expectancy', limit: 3 });
      expect(structuredContent).toMatchObject({
        notice: '20 rows match. Continue with offset 3.',
        nextOffset: 3,
      });
      expect(text).not.toMatch(SQL_WORDS);
    });

    it.each([
      ['no rows', { dataset: 'life-expectancy', from: '2500' }, false],
      ['a page past the end', { dataset: 'life-expectancy', offset: 99 }, false],
      ['an unknown column', { columns: ['x'], dataset: 'life-expectancy' }, true],
      ['an unknown dataset', { dataset: 'no-such-chart' }, true],
      ['data that can’t be shared', { dataset: 'homicide-rate' }, true],
      ['an unset dimension', { dataset: 'electricity-mix' }, true],
    ])('has nothing to say of SQL for %s', async (_, input, isError) => {
      const { structuredContent, text, ...rest } = await getData(input);
      expect(rest.isError, text).toBe(isError);
      expect(`${text}${JSON.stringify(structuredContent)}`).not.toMatch(SQL_WORDS);
    });

    it('refuses stage like any argument it doesn’t have', async () => {
      const { isError, structuredContent } = await getData({
        dataset: 'life-expectancy',
        stage: true,
      });
      expect(isError).toBe(true);
      expect(structuredContent).toMatchObject({ error: { code: JsonRpcErrorCode.InvalidParams } });
    });
  });
});

describe('the instructions', () => {
  it.each([true, false])(
    'fit in 2,048 characters and mention SQL only with it: %s',
    async (canvas) => {
      const { buildInstructions } = await import('@/mcp-server/instructions.js');
      const instructions = buildInstructions({ canvas });
      expect(instructions.length).toBeLessThan(2048);
      expect(SQL_WORDS.test(instructions)).toBe(canvas);
    },
  );
});
