/**
 * @fileoverview The input for a time, as the tools that read values take it.
 * @module mcp-server/tools/time-input
 */

import { z } from '@cyanheads/mcp-ts-core';
import { TIME_PATTERN } from '@/services/owid/periods.js';
import { blankAsUnset } from './blank-as-unset.js';

/** The longest time that {@link TIME_PATTERN} takes has 13 characters. Spaces around it count too. */
const MAX_TIME_LENGTH = 50;

/** For any text that isn't a time, one that is too long included. */
const TIME_FORMS =
  'Write a time as 2020, 2020-03, 2020-Q1, 2020-W10 or 2020-03-05, or leave it out.';

/** An optional time in one of the upstream's spellings. Whether it exists is for the dataset to say. */
export function timeInput(description: string) {
  const time = z
    .string()
    .max(MAX_TIME_LENGTH, { abort: true, error: TIME_FORMS })
    .trim()
    .regex(TIME_PATTERN, TIME_FORMS);
  return blankAsUnset(time.optional()).describe(description);
}
