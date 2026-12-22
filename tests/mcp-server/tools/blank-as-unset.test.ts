/**
 * @fileoverview Tests that a blank optional string counts as unset without changing its schema.
 * @module tests/mcp-server/tools/blank-as-unset.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { blankAsUnset } from '@/mcp-server/tools/blank-as-unset.js';

const optionalYear = z
  .string()
  .regex(/^\d{4}$/)
  .optional();

describe('a blank string', () => {
  it.each(['', ' ', '\t\n'])('%j is unset, although the pattern refuses it', (value) => {
    expect(optionalYear.safeParse(value).success).toBe(false);
    expect(blankAsUnset(optionalYear).parse(value)).toBeUndefined();
  });

  it('takes the default, when there is one', () => {
    expect(blankAsUnset(z.string().default('latest')).parse(' ')).toBe('latest');
  });

  it('is still refused where a value is required', () => {
    expect(blankAsUnset(z.string()).safeParse('').success).toBe(false);
  });
});

describe('any other value', () => {
  it('is left as it is, spaces included', () => {
    expect(blankAsUnset(z.string().optional()).parse(' a ')).toBe(' a ');
    expect(blankAsUnset(optionalYear).parse('2020')).toBe('2020');
    expect(blankAsUnset(optionalYear).parse(undefined)).toBeUndefined();
  });

  it('is still checked', () => {
    for (const value of ['20', 2020, null]) {
      expect(blankAsUnset(optionalYear).safeParse(value).success).toBe(false);
    }
  });
});

it('advertises the schema it wraps, still optional, under its own description', () => {
  const properties = (field: z.ZodType) =>
    z.toJSONSchema(z.object({ year: field }), { io: 'input' });
  expect(properties(blankAsUnset(optionalYear).describe('A year.'))).toEqual(
    properties(optionalYear.describe('A year.')),
  );
});
