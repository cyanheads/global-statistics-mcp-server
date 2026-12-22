/**
 * @fileoverview The one `limit` input every paging tool uses: its schema, and the clamp to its cap.
 * @module mcp-server/tools/count-input
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { createCounter } from '@cyanheads/mcp-ts-core/utils';

const clampedInputs = createCounter(
  'globalstats.input.clamped',
  'Count inputs above their cap, served at the cap',
  '{input}',
);

/** What one tool's count input is called, and its bounds. */
export interface CountInputSpec {
  /** The most one call serves. */
  readonly cap: number;
  readonly default: number;
  /** One sentence saying what is counted, such as "Rows to return." The bounds are appended. */
  readonly description: string;
  readonly field: string;
  readonly tool: string;
}

/** The count to serve, with the sentence to add to the result's `notice` when it was lowered. */
export interface ServedCount {
  readonly count: number;
  readonly notice?: string;
}

/** A count input's schema, for the tool's `input`, and its clamp, for the handler. */
export interface CountInput {
  /** Lowers an over-cap value to the cap, logging and counting it. */
  clamp(requested: number, ctx: Pick<Context, 'log'>): ServedCount;
  readonly schema: z.ZodDefault<z.ZodNumber>;
}

/**
 * Builds a tool's count input.
 *
 * @param clampLimits - From `toolSwitches()`. When false the schema carries the cap as its maximum
 *   and rejects more, so `clamp` has nothing left to lower.
 */
export function countInput(spec: CountInputSpec, clampLimits: boolean): CountInput {
  const { cap, field, tool } = spec;
  return {
    schema: countSchema(spec, clampLimits),
    clamp(requested, ctx) {
      if (requested <= cap) return { count: requested };
      ctx.log.info('Served an over-cap count at its cap', { tool, field, requested, cap });
      clampedInputs.add(1, { tool, field });
      return {
        count: cap,
        notice: `${field} ${requested} is above the maximum of ${cap}, so ${cap} was used.`,
      };
    },
  };
}

function countSchema(
  { cap, default: defaultCount, description }: CountInputSpec,
  clampLimits: boolean,
): CountInput['schema'] {
  const bounded = clampLimits ? z.number().min(1) : z.number().min(1).max(cap);
  const bounds = clampLimits
    ? `Default ${defaultCount}; a larger value returns at most ${cap} and says so.`
    : `Default ${defaultCount}, at most ${cap}.`;
  /**
   * `int()` also enforces the safe-integer range, which would reject 1e20 before the clamp sees it
   * and advertise that range as the maximum. The refinement checks only for a whole number, and the
   * metadata puts back the `integer` type that a refinement leaves out of the JSON Schema.
   */
  return bounded
    .refine(Number.isInteger, 'Expected a whole number')
    .meta({ type: 'integer' })
    .default(defaultCount)
    .describe(`${description} ${bounds}`);
}
