/**
 * @fileoverview The `limit` and place-list inputs shared across tools: their schemas, clamping to
 * caps, logging, and telemetry.
 * @module mcp-server/tools/count-input
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { createCounter } from '@cyanheads/mcp-ts-core/utils';
import { plainPunctuation } from '@/services/owid/regions.js';
import { omitBlankItems } from './blank-as-unset.js';
import { literalList, type Notice, notice } from './notice.js';
import { placeText } from './text-input.js';

/** The most places a tool accepts in schema when `GLOBALSTATS_CLAMP_LIMITS` is on. */
export const MAX_CLAMPABLE_PLACES = 500;

const clampedInputs = createCounter(
  'globalstats.input.clamped',
  'Inputs above their cap, served at the cap',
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

/** What one tool's place-list input is called, and its bounds. */
export interface PlaceListInputSpec {
  /** Optional custom bounds sentences appended to `description`. */
  readonly bounds?: { readonly clamp: string; readonly strict: string } | undefined;
  /** The most places one call serves. */
  readonly cap: number;
  /** Base description of the input; the bounds sentence is appended. */
  readonly description: string;
  readonly field: string;
  /** Description of one item in the array. */
  readonly itemDescription: string;
  /** Extra sentence appended to the clamping notice when items were left out. */
  readonly scopeNote?: string | undefined;
  readonly tool: string;
}

/** The places to serve, with the `Notice` to add when items were left out. */
export interface ServedPlaces {
  readonly notice?: Notice | undefined;
  readonly places?: readonly string[] | undefined;
}

/** A place-list input's schema and its clamping / telemetry helpers. */
export interface PlaceListInput {
  /** Slices an over-cap list to `cap`, logging, counting, and returning a notice naming dropped items. */
  clamp(places: readonly string[] | undefined, ctx: Pick<Context, 'log'>): ServedPlaces;
  /**
   * Logs, counts, and formats a clamping notice for callers whose cap is enforced after upstream
   * translation (such as `search_charts.countries`).
   */
  recordDrop(
    dropped: readonly string[],
    searchedCount: number,
    requestedCount: number,
    ctx: Pick<Context, 'log'>,
  ): Notice | undefined;
  readonly schema: ReturnType<typeof placeListSchema>;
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

/**
 * Builds a tool's optional place-list input. Drops blank and invisible-only items before counting
 * against the schema maximum, maps empty/all-blank lists to `undefined`, and accepts up to
 * {@link MAX_CLAMPABLE_PLACES} items when `clampLimits` is true.
 */
export function placeListInput(spec: PlaceListInputSpec, clampLimits: boolean): PlaceListInput {
  const { cap, field, scopeNote, tool } = spec;
  const schema = placeListSchema(spec, clampLimits);

  return {
    schema,
    clamp(places, ctx) {
      if (!places || places.length <= cap) return { places };
      const served = places.slice(0, cap);
      const dropped = places.slice(cap);
      recordPlaceClamp(ctx, {
        cap,
        dropped: dropped.length,
        field,
        requested: places.length,
        served: served.length,
        tool,
      });
      const verb = dropped.length === 1 ? 'was' : 'were';
      const base = notice`${field} has ${places.length} items, above the maximum of ${cap}, so the first ${served.length} were used and ${literalList(dropped)} ${verb} left out.`;
      return {
        notice: scopeNote ? notice`${base} ${scopeNote}` : base,
        places: served,
      };
    },
    recordDrop(dropped, searchedCount, requestedCount, ctx) {
      if (dropped.length === 0) return;
      recordPlaceClamp(ctx, {
        cap,
        dropped: dropped.length,
        field,
        requested: requestedCount,
        served: searchedCount,
        tool,
      });
      const verb = dropped.length === 1 ? 'was' : 'were';
      const searched =
        searchedCount === 1 ? '1 country name was' : `${searchedCount} country names were`;
      return notice`${field} exceeds the search limit of ${cap} names, so ${searched} searched and ${literalList(dropped)} ${verb} left out.`;
    },
  };
}

function placeListSchema(
  { bounds, cap, description, field, itemDescription }: PlaceListInputSpec,
  clampLimits: boolean,
) {
  const maxItems = clampLimits ? MAX_CLAMPABLE_PLACES : cap;
  const boundsText = clampLimits
    ? (bounds?.clamp ??
      `Serves up to ${cap}; up to ${MAX_CLAMPABLE_PLACES} may be passed and the rest are left out with a notice.`)
    : (bounds?.strict ?? `At most ${cap}.`);
  return omitBlankItems(
    z
      .array(placeText.describe(itemDescription))
      .max(maxItems, `Expected at most ${maxItems} ${field}`)
      .optional(),
    isBlankPlace,
  ).describe(`${description} ${boundsText}`);
}

function isBlankPlace(value: string): boolean {
  return plainPunctuation(value).trim() === '';
}

function recordPlaceClamp(
  ctx: Pick<Context, 'log'>,
  details: {
    readonly cap: number;
    readonly dropped: number;
    readonly field: string;
    readonly requested: number;
    readonly served: number;
    readonly tool: string;
  },
): void {
  ctx.log.info('Served an over-cap place list at its cap', details);
  clampedInputs.add(1, { field: details.field, tool: details.tool });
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
