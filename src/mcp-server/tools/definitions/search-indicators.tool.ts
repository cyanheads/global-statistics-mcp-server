/**
 * @fileoverview Finds single indicators by meaning, including those no chart shows.
 * @module mcp-server/tools/definitions/search-indicators.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdown } from '@cyanheads/mcp-ts-core/utils';
import { toolSwitches } from '@/config/server-config.js';
import { DATASET_RECOVERY } from '@/services/owid/dataset-errors.js';
import { openCall } from '@/services/owid/owid-client.js';
import {
  getSearchService,
  type IndicatorHit,
  type IndicatorRelease,
  type IndicatorSearchResult,
  MAX_HITS,
} from '@/services/owid/search-service.js';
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
  {
    cap: MAX_HITS,
    default: 10,
    description: 'Indicator series to return.',
    field: 'limit',
    tool: TOOL,
  },
  toolSwitches().clampLimits,
);

export const searchIndicatorsTool = tool(TOOL, {
  title: 'Search indicators',
  description:
    "Search Our World in Data indicators by meaning, grouping releases that share a catalog path and title among the top 100 matches into one hit per series with its other matched releases in otherReleases. It reaches single data series that no chart shows, along with older versions of current ones. Each hit's dataset value works in the other globalstats tools. To find a published chart, or to filter by country or topic, use globalstats_search_charts.",
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    query: searchText
      .regex(/\S/, 'Expected some words to look for')
      .describe('What the indicator measures, such as "average years of schooling".'),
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
                "Where the indicator sits in the source's catalog, including its release date. Other matched releases of the same series are listed in otherReleases.",
              ),
            otherReleases: z
              .array(
                z
                  .object({
                    dataset: z.string().describe('Pass this to the other globalstats tools.'),
                    release: z.string().describe('Release date from the catalog path.'),
                    title: z.string().optional().describe('Title of this release.'),
                  })
                  .describe('Another release of the same series.'),
              )
              .optional()
              .describe(
                'Other releases of the same indicator series found in the top 100 matches, newest first. Absent when only one release matched.',
              ),
          })
          .describe('An indicator.'),
      )
      .describe(
        'Matching indicator series, best match first. Each groups releases sharing a catalog path and title among the top 100 matches, leading with the newest release used by charts, or the newest release.',
      ),
  }),
  enrichment: {
    truncated: z
      .boolean()
      .describe(
        'True when more series matched than limit, or when the search reached its 100-match ceiling.',
      ),
    shown: z.number().describe('Indicator series returned.'),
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
    const result = await getSearchService().searchIndicators(input.query, cap, openCall(ctx));
    const truncated = result.totalSeries > cap || result.rawCount >= MAX_HITS;
    ctx.enrich({ truncated, shown: result.hits.length, cap });
    setNotice(ctx, [notice, describeMatches(result.hits), describeTruncation(result, cap)]);
    return { indicators: result.hits };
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
            labeled(
              'Other releases',
              indicator.otherReleases?.length ? indicator.otherReleases : undefined,
              formatOtherReleases,
            ),
          ].flat(),
        );
    }
    return [{ type: 'text', text: text.build() }];
  },
});

function formatOtherReleases(releases: readonly IndicatorRelease[]): string {
  return releases
    .map(({ dataset, release, title }) =>
      title === undefined
        ? `${code(dataset)} (${escapeMarkdownInline(release)})`
        : `${code(dataset)} (${escapeMarkdownInline(release)} — ${escapeMarkdownInline(title)})`,
    )
    .join('; ');
}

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

const EXACT_TITLE_HINT = `Search by an indicator's exact title to check for newer or charted releases outside the top ${MAX_HITS} matches.`;

/** Explains why the result is cut off: more series behind a higher limit, or the 100-match ceiling. */
function describeTruncation(
  { hits, rawCount, totalSeries }: IndicatorSearchResult,
  cap: number,
): string | undefined {
  if (totalSeries > cap) {
    return rawCount >= MAX_HITS
      ? `Showing ${hits.length} of ${totalSeries} series from the top ${MAX_HITS} matches. Raise limit to see the rest, or use a more specific query to find others. ${EXACT_TITLE_HINT}`
      : `Showing ${hits.length} of ${totalSeries} matching series. Raise limit to see the rest.`;
  }
  if (rawCount >= MAX_HITS) {
    return totalSeries < rawCount
      ? `The search reached its ${MAX_HITS}-match ceiling (${totalSeries} series after grouping releases), and there is no next page. Use a more specific query to find others. ${EXACT_TITLE_HINT}`
      : `${MAX_HITS} is the most one search returns, and there is no next page. Use a more specific query to find others. ${EXACT_TITLE_HINT}`;
  }
  return undefined;
}
