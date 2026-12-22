/**
 * @fileoverview Tests for the `limit` input every paging tool shares, with the clamp on and off.
 * @module tests/mcp-server/tools/count-input.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { countInput } from '@/mcp-server/tools/count-input.js';

/** The metric's sink. Everything else of the framework's utilities stays as it is. */
const metric = vi.hoisted(() => ({ add: vi.fn(), created: [] as string[] }));
vi.mock(import('@cyanheads/mcp-ts-core/utils'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    createCounter: (...args: Parameters<typeof original.createCounter>) => {
      metric.created.push(args[0]);
      return Object.assign(original.createCounter(...args), { add: metric.add });
    },
  };
});

const SPEC = {
  cap: 5000,
  default: 100,
  description: 'Rows to return.',
  field: 'limit',
  tool: 'globalstats_get_data',
};
const clamping = countInput(SPEC, true);
const strict = countInput(SPEC, false);

const jsonSchema = ({ schema }: typeof clamping) => z.toJSONSchema(schema, { io: 'input' });

/** Parses a caller's value and clamps it, as a handler does. */
function serve(value: unknown, input = clamping) {
  const ctx = createMockContext();
  const served = input.clamp(input.schema.parse(value), ctx);
  return { calls: (ctx.log as MockContextLogger).calls, served };
}

beforeEach(() => {
  metric.add.mockClear();
});

describe('with the clamp on', () => {
  it.each([
    [undefined, 100],
    [1, 1],
    [100, 100],
    [5000, 5000],
  ])('serves %s as %i without a word', (value, count) => {
    const { calls, served } = serve(value);
    expect(served).toEqual({ count });
    expect(calls).toEqual([]);
    expect(metric.add).not.toHaveBeenCalled();
  });

  it.each([
    [5001, '5001'],
    [1e20, '100000000000000000000'],
    [Number.MAX_SAFE_INTEGER + 1, '9007199254740992'],
  ])('serves %s at the cap and names both numbers', (value, written) => {
    const { served } = serve(value);
    expect(served.count).toBe(5000);
    expect(served.notice).toContain(written);
    expect(served.notice).toContain('5000');
    expect(served.notice).toContain('limit');
  });

  it('logs and counts what it lowered, once', () => {
    const { calls } = serve(1e20);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      data: { cap: 5000, field: 'limit', requested: 1e20, tool: 'globalstats_get_data' },
      level: 'info',
    });
    expect(metric.created).toContain('globalstats.input.clamped');
    expect(metric.add.mock.calls).toEqual([[1, { field: 'limit', tool: 'globalstats_get_data' }]]);
  });

  it.each([1.5, 5000.5, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, '100', null])(
    'rejects %s, which no cap makes sense of',
    (value) => {
      expect(clamping.schema.safeParse(value).success).toBe(false);
    },
  );

  it('advertises an integer with a minimum, a default and no maximum', () => {
    const { description, ...schema } = jsonSchema(clamping);
    expect(schema).toMatchObject({ default: 100, minimum: 1, type: 'integer' });
    expect(schema).not.toHaveProperty('maximum');
    expect(schema).not.toHaveProperty('exclusiveMaximum');
    expect(description).toBe(
      'Rows to return. Default 100; a larger value returns at most 5000 and says so.',
    );
  });
});

describe('with the clamp off', () => {
  it.each([5001, 1e20, 1.5, 0, -1])('rejects %s', (value) => {
    expect(strict.schema.safeParse(value).success).toBe(false);
  });

  it.each([
    [undefined, 100],
    [1, 1],
    [5000, 5000],
  ])('takes %s', (value, count) => {
    expect(serve(value, strict).served).toEqual({ count });
  });

  it('advertises the cap as the maximum', () => {
    const { description, ...schema } = jsonSchema(strict);
    expect(schema).toMatchObject({ default: 100, maximum: 5000, minimum: 1, type: 'integer' });
    expect(description).toContain('5000');
    expect(description).not.toContain('a larger value returns');
  });
});
