/**
 * @fileoverview Finds single indicators by meaning, including those no chart shows.
 * @module mcp-server/tools/definitions/search-indicators.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { markdown } from '@cyanheads/mcp-ts-core/utils';
import { toolSwitches } from '@/config/server-config.js';
import { DATASET_RECOVERY } from '@/services/owid/dataset-errors.js';
import { openCall } from '@/services/owid/owid-client.js';
import { getSearchService, type IndicatorHit, MAX_HITS } from '@/services/owid/search-service.js';
import { countInput } from '../count-input.js';
import { code, labeled } from '../markdown-fields.js';
import { noticeTrailer, setNotice } from '../notice.js';
import { searchText } from '../text-input.js';

const TOOL = 'globalstats_search_indicators';

/**
 * The search always finds something. In five checks, text unrelated to any indicator scored
 * 0.66–0.72 at best, and real queries 0.83 and up.
 */
const WEAK_SCORE = 0.75;

const limitInput = countInput(
  { cap: MAX_HITS, default: 10, description: 'Indicators to return.', field: 'limit', tool: TOOL },
  toolSwitches().clampLimits,
);

export const searchIndicatorsTool = tool(TOOL, {
  title: 'Search indicators',
  description:
    "Search Our World in Data indicators by meaning. It reaches single data series that no chart shows, along with older versions of current ones. Each hit's dataset value works in the other globalstats tools. To find a published chart, or to filter by country or topic, use globalstats_search_charts.",
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    query: searchText
      .regex(/\S/, 'Expected some words to look for')
      .describe('What the indicator measures, such as "share of electricity from solar".'),
    limit: limitInput.schema,
  }),
  output: z.object({
    indicators: z
      .array(
        z
          .object({
            dataset: z.string().describe('Pass this to the other globalstats tools.'),
            title: z.string().optional().describe('Title of the indicator.'),
            description: z.string().optional().describe('What the indicator measures.'),
            score: z
              .number()
              .optional()
              .describe('Similarity to the query, at most 1. Unrelated text scores about 0.7.'),
            chartCount: z.number().optional().describe('Published charts that use the indicator.'),
            popularity: z
              .number()
              .optional()
              .describe("Our World in Data's popularity score, from 0 to 1."),
            catalogPath: z
              .string()
              .optional()
              .describe(
                "Where the indicator sits in the source's catalog. The date in it is the release, which tells apart versions with the same title.",
              ),
          })
          .describe('An indicator.'),
      )
      .describe('Matching indicators, best match first.'),
  }),
  enrichment: {
    truncated: z
      .boolean()
      .describe('True when limit was reached, so more indicators probably match.'),
    shown: z.number().describe('Indicators returned.'),
    cap: z.number().describe('The limit that was applied.'),
    notice: z.string().optional().describe('What to know about this result, or what to try next.'),
  },
  enrichmentTrailer: {
    truncated: { label: 'Limit reached' },
    shown: { label: 'Shown' },
    cap: { label: 'Limit' },
    notice: noticeTrailer,
  },
  errors: [
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Our World in Data is limiting requests.',
      recovery: DATASET_RECOVERY.rate_limited,
      retryable: true,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { count: cap, notice } = limitInput.clamp(input.limit, ctx);
    const hits = await getSearchService().searchIndicators(input.query, cap, openCall(ctx));
    const truncated = hits.length >= cap;
    ctx.enrich({ truncated, shown: hits.length, cap });
    setNotice(ctx, [
      notice,
      describeMatches(hits),
      truncated && cap === MAX_HITS
        ? `${MAX_HITS} is the most one search returns, and there is no next page. Use a more specific query to find others.`
        : undefined,
    ]);
    return { indicators: hits };
  },

  format: ({ indicators }) => {
    const text = markdown();
    if (indicators.length === 0) text.paragraph('No indicators.');
    for (const indicator of indicators) {
      text
        .h3(`Dataset ${code(indicator.dataset)}`)
        .list(
          [
            labeled('Title', indicator.title),
            labeled('Description', indicator.description),
            labeled('Score', indicator.score),
            labeled('Charts', indicator.chartCount),
            labeled('Popularity', indicator.popularity),
            labeled('Catalog path', indicator.catalogPath, code),
          ].flat(),
        );
    }
    return [{ type: 'text', text: text.build() }];
  },
});

/** Warns when nothing came back, or when what did is no closer than unrelated text would be. */
function describeMatches(hits: readonly IndicatorHit[]): string | undefined {
  if (hits.length === 0) {
    return 'No indicator matched. Try other words, or globalstats_search_charts, which matches by keyword.';
  }
  const scores = hits.flatMap(({ score }) => score ?? []);
  const best = Math.max(...scores);
  if (scores.length === 0 || best >= WEAK_SCORE) return;
  return `The best match scores ${best.toFixed(2)}. Text unrelated to any indicator scores about this much, so check the titles before using one.`;
}
