/**
 * @fileoverview Tests the most characters each text input takes and the most items each list takes,
 * through the schemas of the tools that search and read Our World in Data.
 * @module tests/mcp-server/tools/input-limits.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { placeListInput } from '@/mcp-server/tools/count-input.js';
import { describeDatasetTool } from '@/mcp-server/tools/definitions/describe-dataset.tool.js';
import { getDataTool } from '@/mcp-server/tools/definitions/get-data.tool.js';
import { rankEntitiesTool } from '@/mcp-server/tools/definitions/rank-entities.tool.js';
import { searchChartsTool } from '@/mcp-server/tools/definitions/search-charts.tool.js';
import { searchIndicatorsTool } from '@/mcp-server/tools/definitions/search-indicators.tool.js';
import { refusal, type ToolInput, withOwid } from '../../helpers/dataset-tool.js';

const TOOLS = {
  describe: describeDatasetTool,
  getData: getDataTool,
  rank: rankEntitiesTool,
  searchCharts: searchChartsTool,
  searchIndicators: searchIndicatorsTool,
};
type ToolName = keyof typeof TOOLS;

/** What each tool cannot be called without. */
const REQUIRED: Record<ToolName, ToolInput> = {
  describe: { dataset: 'life-expectancy' },
  getData: { dataset: 'life-expectancy' },
  rank: { dataset: 'life-expectancy' },
  searchCharts: {},
  searchIndicators: { query: 'life expectancy' },
};

/** Every text input with its limit in characters. `[]` stands for the items of a list. */
const TEXTS: readonly (readonly [ToolName, string, number])[] = [
  ['describe', 'dataset', 4000],
  ['getData', 'dataset', 4000],
  ['getData', 'entities[]', 200],
  ['getData', 'from', 50],
  ['getData', 'to', 50],
  ['getData', 'columns[]', 500],
  ['rank', 'dataset', 4000],
  ['rank', 'column', 500],
  ['rank', 'time', 50],
  ['rank', 'change_from', 50],
  ['rank', 'within', 200],
  ['rank', 'entities[]', 200],
  ['searchCharts', 'query', 500],
  ['searchCharts', 'countries[]', 200],
  ['searchCharts', 'topic', 200],
  ['searchIndicators', 'query', 500],
];

/** Every list with its limit in items (when `GLOBALSTATS_CLAMP_LIMITS` is on). */
const LISTS: readonly (readonly [ToolName, string, number])[] = [
  ['getData', 'entities', 500],
  ['getData', 'columns', 100],
  ['rank', 'entities', 500],
  ['searchCharts', 'countries', 500],
];

const TIMES = ['from', 'to', 'time', 'change_from'];
const TIME_FORMS =
  'Write a time as 2020, 2020-03, 2020-Q1, 2020-W10 or 2020-03-05, or leave it out.';

const fieldOf = (input: string): string => input.replace('[]', '');

/** A call with this text in this input. */
const withText = (tool: ToolName, input: string, text: string): ToolInput => ({
  ...REQUIRED[tool],
  [fieldOf(input)]: input.endsWith('[]') ? [text] : text,
});

/** A text of this length that the input takes when it is not too long. Spaces around a time are cut. */
const textFor = (input: string, length: number): string =>
  TIMES.includes(input) ? '2020'.padEnd(length) : 'x'.repeat(length);

const messageFor = (input: string, limit: number): string =>
  TIMES.includes(input) ? TIME_FORMS : `Expected at most ${limit} characters`;

const issuesOf = (tool: ToolName, input: ToolInput) =>
  TOOLS[tool].input.safeParse(input).error?.issues ?? [];

describe.each(TEXTS)('%s takes %s', (tool, input, limit) => {
  it(`of ${limit} characters`, () => {
    expect(issuesOf(tool, withText(tool, input, textFor(input, limit)))).toEqual([]);
  });

  it('and nothing longer, whose length is all it is told about', () => {
    const issues = issuesOf(tool, withText(tool, input, textFor(input, limit + 1)));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      code: 'too_big',
      maximum: limit,
      message: messageFor(input, limit),
      path: input.endsWith('[]') ? [fieldOf(input), 0] : [input],
    });
  });
});

describe.each(LISTS)('%s takes %s', (tool, input, limit) => {
  const list = (length: number) => ({
    ...REQUIRED[tool],
    [input]: Array.from({ length }, (_, index) => `x${index}`),
  });

  it(`with ${limit} items and no more`, () => {
    expect(issuesOf(tool, list(limit))).toEqual([]);
    expect(issuesOf(tool, list(limit + 1))).toMatchObject([
      {
        code: 'too_big',
        maximum: limit,
        message: `Expected at most ${limit} ${input}`,
        path: [input],
      },
    ]);
  });
});

it.each([
  ['searchCharts', 'query', '!'],
  ['searchIndicators', 'query', ' '],
  ['getData', 'from', 'x'],
  ['rank', 'time', '-'],
] as const)(
  'a %s %s that is too long is not also checked for its form',
  (tool, input, character) => {
    const issues = issuesOf(tool, withText(tool, input, character.repeat(501)));
    expect(issues.map(({ code }) => code)).toEqual(['too_big']);
  },
);

describe.each(LISTS)(
  '%s drops blank items from %s before counting its cap',
  (tool, input, limit) => {
    it('so blank entries never consume cap slots', () => {
      const padded = {
        ...REQUIRED[tool],
        [input]: ['', '  ', ...Array.from({ length: limit }, (_, index) => `x${index}`), ' \t '],
      };
      expect(issuesOf(tool, padded)).toEqual([]);
    });
  },
);

describe('tools/list', () => {
  interface Advertised {
    readonly enum?: readonly unknown[];
    readonly items?: Advertised;
    readonly maxItems?: number;
    readonly maxLength?: number;
    readonly properties?: Record<string, Advertised>;
    readonly type?: string;
  }

  /** Every free text and every list of a tool, with the limit its JSON Schema gives. */
  const advertised = Object.entries(TOOLS).flatMap(([tool, { input }]) => {
    const { properties = {} } = z.toJSONSchema(input, { io: 'input' }) as Advertised;
    return Object.entries(properties).flatMap(([name, field]) => [
      ...(field.type === 'array'
        ? [{ kind: 'list', limit: field.maxItems, tool, input: name }]
        : []),
      ...[
        { input: name, schema: field },
        { input: `${name}[]`, schema: field.items },
      ].flatMap(({ input: at, schema }) =>
        schema?.type === 'string' && !schema.enum
          ? [{ kind: 'text', limit: schema.maxLength, tool, input: at }]
          : [],
      ),
    ]);
  });

  it.each([
    ['text', TEXTS],
    ['list', LISTS],
  ])('gives the limit of every %s input, and there are no others', (kind, expected) => {
    const found = advertised.filter((one) => one.kind === kind);
    expect(found.map(({ input, limit, tool }) => [tool, input, limit]).sort()).toEqual(
      [...expected].sort(),
    );
  });
});

describe('a call with a text that is too long', () => {
  const upstream = withOwid();

  it.each(TEXTS)('to %s in %s is refused on both surfaces', async (tool, input, limit) => {
    const { error, text } = await refusal(
      TOOLS[tool],
      withText(tool, input, textFor(input, limit + 1)),
    );
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    for (const shown of [error.message, text]) {
      expect(shown).toContain(fieldOf(input));
      expect(shown).toContain(messageFor(input, limit));
      expect(shown.length).toBeLessThan(1000);
    }
    expect(upstream().requests).toEqual([]);
  });

  it('or with too many columns is refused the same way', async () => {
    const columns = Array.from({ length: 101 }, (_, index) => `column_${index}`);
    const { error, text } = await refusal(getDataTool, { ...REQUIRED.getData, columns });
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    for (const shown of [error.message, text]) {
      expect(shown).toContain('columns: Expected at most 100 columns');
    }
    expect(upstream().requests).toEqual([]);
  });
});

describe('placeListInput telemetry and definition lint', () => {
  it('logs over-cap clamps and post-translation drops with structured fields', () => {
    const input = placeListInput(
      {
        cap: 2,
        description: 'Places.',
        field: 'entities',
        itemDescription: 'A place.',
        tool: 'globalstats_get_data',
      },
      true,
    );
    const ctx = createMockContext();
    const within = input.clamp(['France', 'Peru'], ctx);
    expect(within).toEqual({ places: ['France', 'Peru'] });
    expect((ctx.log as MockContextLogger).calls).toEqual([]);

    const clamped = input.clamp(['France', 'Peru', 'Chad'], ctx);
    expect(clamped.places).toEqual(['France', 'Peru']);
    expect(clamped.notice?.plain).toContain('Chad');
    expect(clamped.notice?.markdown).toContain('`Chad`');
    expect((ctx.log as MockContextLogger).calls).toMatchObject([
      {
        data: {
          cap: 2,
          dropped: 1,
          field: 'entities',
          requested: 3,
          served: 2,
          tool: 'globalstats_get_data',
        },
        level: 'info',
      },
    ]);

    const searchCtx = createMockContext();
    const dropNotice = input.recordDrop(['EU'], 1, 2, searchCtx);
    expect(dropNotice?.plain).toContain('1 country name was searched and EU was left out.');
    expect(dropNotice?.markdown).toContain('`EU`');
    expect((searchCtx.log as MockContextLogger).calls).toMatchObject([
      {
        data: {
          cap: 2,
          dropped: 1,
          field: 'entities',
          requested: 2,
          served: 1,
          tool: 'globalstats_get_data',
        },
        level: 'info',
      },
    ]);
  });

  it('passes MCP definition lint for get_data, rank_entities, and search_charts', () => {
    const { errors, warnings } = validateDefinitions({
      tools: [getDataTool, rankEntitiesTool, searchChartsTool],
    });
    expect({ errors, warnings }).toEqual({ errors: [], warnings: [] });
  });
});
