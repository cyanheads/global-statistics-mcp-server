/**
 * @fileoverview Tests what a time input takes, what it says to anything else, and what it advertises.
 * @module tests/mcp-server/tools/time-input.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { timeInput } from '@/mcp-server/tools/time-input.js';
import { TIME_PATTERN } from '@/services/owid/periods.js';

const input = timeInput('First time to include.');

describe('a time', () => {
  it.each(['2020', '-10000', '2020-03', '2020-Q1', '2020-W10', '2020-03-05'])(
    'can be written %s',
    (time) => {
      expect(input.parse(time)).toBe(time);
    },
  );

  it('can have spaces around it, and be blank or absent', () => {
    expect(input.parse(' 2020 ')).toBe('2020');
    for (const unset of ['', '  ', undefined]) expect(input.parse(unset)).toBeUndefined();
  });

  it.each(['latest', '2020-3-5', '03/05/2020', '2020s', '2020-03-05T00:00:00Z'])(
    'in another form is refused with those it can have: %s',
    (time) => {
      const { error } = input.safeParse(time);
      expect(error?.issues.map(({ message }) => message)).toEqual([
        'Write a time as 2020, 2020-03, 2020-Q1, 2020-W10 or 2020-03-05, or leave it out.',
      ]);
    },
  );
});

it('advertises an optional string with the pattern and the most characters it can have', () => {
  const { properties, required } = z.toJSONSchema(z.object({ from: input }), { io: 'input' });
  expect(required).toBeUndefined();
  expect(properties?.from).toEqual({
    description: 'First time to include.',
    maxLength: 50,
    pattern: TIME_PATTERN.source,
    type: 'string',
  });
});
