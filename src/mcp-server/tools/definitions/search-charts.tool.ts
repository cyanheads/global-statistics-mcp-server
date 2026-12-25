/**
 * @fileoverview Finds published charts and chart views by keyword, country and topic.
 * @module mcp-server/tools/definitions/search-charts.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { markdown, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { toolSwitches } from '@/config/server-config.js';
import { DATASET_RECOVERY } from '@/services/owid/dataset-errors.js';
import { isNearSpelling, suggestNames } from '@/services/owid/entity-resolver.js';
import { openCall } from '@/services/owid/owid-client.js';
import { findPlaces, groupNames, normalizeName, placeNames } from '@/services/owid/regions.js';
import {
  type ChartSearchPage,
  getSearchService,
  MAX_HITS,
  MAX_REACHABLE_CHARTS,
  MAX_SEARCH_COUNTRIES,
} from '@/services/owid/search-service.js';
import { blankAsUnset } from '../blank-as-unset.js';
import { countInput, MAX_CLAMPABLE_PLACES, placeListInput } from '../count-input.js';
import { code, codeList, labeled } from '../markdown-fields.js';
import {
  joinNotices,
  literal,
  literalList,
  type Notice,
  notice,
  noticeTrailer,
  setNotice,
} from '../notice.js';
import { chartSearchText, topicText } from '../text-input.js';

const TOOL = 'globalstats_search_charts';

const { clampLimits } = toolSwitches();

const limitInput = countInput(
  { cap: MAX_HITS, default: 20, description: 'Charts to return.', field: 'limit', tool: TOOL },
  clampLimits,
);

const countriesInput = placeListInput(
  {
    bounds: {
      clamp: `Searches up to ${MAX_SEARCH_COUNTRIES} translated names (some aliases expand to two); up to ${MAX_CLAMPABLE_PLACES} may be passed and the rest are left out with a notice unless require_all_countries is true.`,
      strict: `At most ${MAX_SEARCH_COUNTRIES} translated names (some aliases expand to two).`,
    },
    cap: MAX_SEARCH_COUNTRIES,
    description:
      "Keep charts that cover at least one of these countries or regions. Our World in Data's search index misses some, so search without it when a chart you expect is absent.",
    field: 'countries',
    itemDescription: 'A country or region: its English name, ISO code, or OWID_ code.',
    tool: TOOL,
  },
  clampLimits,
);

export const searchChartsTool = tool(TOOL, {
  title: 'Search charts',
  description:
    'Search Our World in Data charts by keyword. A hit is a chart or one view of a multi-view chart, and its dataset value goes to the other globalstats tools as is. Filter to charts that cover given countries or belong to a topic. Omit query to browse. To search by meaning, or to find a data series that no chart shows, use globalstats_search_indicators.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    query: blankAsUnset(chartSearchText.optional()).describe(
      'Words to look for, such as "child mortality". Put places in countries and not here, where "population of Nigeria" finds nothing. Omit it to browse.',
    ),
    countries: countriesInput.schema,
    require_all_countries: z
      .boolean()
      .default(false)
      .describe('Keep only charts that cover every one of countries.'),
    topic: blankAsUnset(topicText.optional()).describe(
      'Keep charts in one Our World in Data topic, such as Energy or Child Labor. An unknown topic fails with the full list.',
    ),
    limit: limitInput.schema,
    page: z
      .number()
      .int()
      .min(0)
      .max(999)
      .default(0)
      .describe('Page of results, counting from 0. Keep limit the same from page to page.'),
  }),
  output: z.object({
    charts: z
      .array(
        z
          .object({
            dataset: z
              .string()
              .describe('Pass this to the other globalstats tools. It names the chart and view.'),
            title: z.string().optional().describe('Title of the chart or view.'),
            variant: z
              .string()
              .optional()
              .describe('What sets this chart apart from others with the same title.'),
            parentTitle: z
              .string()
              .optional()
              .describe('Title of the multi-view chart this view belongs to.'),
            subtitle: z
              .string()
              .optional()
              .describe('What the chart shows and how it is measured.'),
            sources: z.string().optional().describe('Original producers, as the chart cites them.'),
            type: z
              .enum(['chart', 'view'])
              .describe('chart, or view for one view of a multi-view chart.'),
            url: z.string().describe('Page where the chart can be viewed.'),
            entityCount: z
              .number()
              .optional()
              .describe('Countries, regions and other entities the search index lists for it.'),
            matchedCountries: z
              .array(z.string().describe('A country or region, spelled as in the chart.'))
              .optional()
              .describe('Which of effectiveCountries the search index lists for it.'),
            updatedAt: z.string().optional().describe('When the chart was last updated.'),
          })
          .describe('A chart or chart view.'),
      )
      .describe('Matching charts, best match first.'),
  }),
  enrichment: {
    totalCount: z.number().describe('Charts that match, on all pages.'),
    totalIsEstimate: z
      .boolean()
      .describe('True when totalCount is a lower bound and more charts probably match.'),
    nextPage: z
      .number()
      .optional()
      .describe('Value of page for the next results. Absent on the last page that can be read.'),
    effectiveCountries: z
      .array(z.string().describe('A country or region name.'))
      .optional()
      .describe('The names countries was searched as, after codes and aliases were translated.'),
    notice: z.string().optional().describe('What to know about this page, or what to try next.'),
  },
  enrichmentTrailer: {
    totalIsEstimate: { label: 'Total is a lower bound' },
    nextPage: { label: 'Next page' },
    effectiveCountries: {
      render: (names) => labeled('Countries searched', names, codeList).join(''),
    },
    notice: noticeTrailer,
  },
  errors: [
    {
      reason: 'unknown_topic',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Our World in Data has no such topic.',
      recovery:
        'Use one of the topic names in this message, or drop topic and put the words in query.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_country',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A value in countries looks like a code, and no country or region has it.',
      recovery: "Use the country's English name or its ISO alpha-3 code in countries.",
      thrownBy: 'service',
    },
    {
      reason: 'too_many_countries',
      code: JsonRpcErrorCode.ValidationError,
      when: 'countries expands to more than 50 names and either require_all_countries is true or limit clamping is off, or a single item expands past 50 names.',
      recovery: clampLimits
        ? 'Pass at most 50 countries (some aliases expand to two names), or set require_all_countries to false.'
        : 'Pass at most 50 countries (some aliases expand to two names).',
      thrownBy: 'service',
    },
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
    const served = limitInput.clamp(input.limit, ctx);
    const requestedCountries = input.countries ?? [];
    const search = {
      clampCountries: clampLimits,
      countries: requestedCountries,
      limit: served.count,
      page: input.page,
      query: input.query,
      requireAllCountries: input.require_all_countries,
      topic: input.topic,
    };
    const found = await getSearchService().searchCharts(search, openCall(ctx));
    const countriesNotice = countriesInput.recordDrop(
      found.droppedCountries,
      found.countries.length,
      requestedCountries.length,
      ctx,
    );
    const hasNextPage = input.page + 1 < found.pageCount;
    const places = findPlaces(input.query ?? '');

    ctx.enrich.total(found.totalCount);
    ctx.enrich({
      totalIsEstimate: found.totalIsLowerBound,
      ...(hasNextPage && { nextPage: input.page + 1 }),
      ...(found.countries.length > 0 && {
        effectiveCountries: found.countries.map(({ name }) => name),
      }),
    });
    setNotice(ctx, [
      served.notice,
      countriesNotice,
      describeOmitted(found),
      describeEmptyPage(search, found, places),
      describePlaces(places, found),
      describeUnmatchedNames(found),
      describeReach(found, hasNextPage),
    ]);
    return { charts: found.hits };
  },

  format: ({ charts }) => {
    const text = markdown();
    if (charts.length === 0) text.paragraph('No charts on this page.');
    for (const chart of charts) {
      text
        .h3(`Dataset ${code(chart.dataset)}`)
        .list(
          [
            labeled('Title', chart.title),
            labeled('Variant', chart.variant),
            labeled('Part of', chart.parentTitle),
            labeled('Subtitle', chart.subtitle),
            labeled('Sources', chart.sources),
            labeled('Type', chart.type),
            labeled('URL', chart.url, (url) => markdownLink('Open the chart', url)),
            labeled('Entities', chart.entityCount),
            labeled('Matched countries', chart.matchedCountries, codeList),
            labeled('Updated', chart.updatedAt),
          ].flat(),
        );
    }
    return [{ type: 'text', text: text.build() }];
  },
});

/** The filters a search ran with, as far as the notices quote them. */
interface SearchedWith {
  readonly page: number;
  readonly requireAllCountries: boolean;
  readonly topic?: string | undefined;
}

function describeOmitted({ omittedCount }: ChartSearchPage): string | undefined {
  if (omittedCount === 0) return;
  const matches = omittedCount === 1 ? '1 match is' : `${omittedCount} matches are`;
  return `${matches} missing from this page, because the globalstats tools can't read that kind of chart.`;
}

/**
 * Why a page came back empty, with the one change most likely to help.
 *
 * @param places - Those named in the query, which {@link describePlaces} then gives advice on.
 */
function describeEmptyPage(
  { page, requireAllCountries, topic }: SearchedWith,
  { countries, hits, omittedCount, pageCount }: ChartSearchPage,
  places: readonly string[],
): Notice | undefined {
  if (hits.length + omittedCount > 0) return;
  if (page >= pageCount && pageCount > 0) {
    return notice`Page ${page} is past the last page, ${pageCount - 1}.`;
  }
  const filters = [
    ...(countries.length > 0 ? ['countries'] : []),
    ...(countries.length > 1 && requireAllCountries ? ['require_all_countries'] : []),
    ...(topic === undefined ? [] : ['topic']),
  ];
  if (filters.length === 0) {
    return notice`No chart matched. Try fewer or broader words, or globalstats_search_indicators, which matches by meaning.`;
  }
  const head = joinNotices([
    'No chart',
    topic === undefined ? undefined : notice`in topic ${literal(topic)}`,
    'matched',
    countries.length === 0
      ? undefined
      : notice`with these countries: ${literalList(
          countries.map(({ name }) => name),
          '; ',
        )}`,
  ]);
  const unlisted = countries.filter(({ isKnown }) => !isKnown).map(({ name }) => name);
  const suggestions = joinNotices(unlisted.map(withSuggestions), '; ');
  const spelling = suggestions ? notice`Possibly misspelled: ${suggestions}.` : undefined;
  const advice =
    places.length > 0
      ? undefined
      : `Call again ${filters.map((filter) => `without ${filter}`).join(', or ')}.`;
  return joinNotices([notice`${head ?? ''}.`, spelling, advice]);
}

/**
 * Names the regions table doesn't list and no hit covers. Beside a country that did match, a
 * misspelled one would otherwise go unnoticed.
 */
function describeUnmatchedNames({ countries, hits }: ChartSearchPage): Notice | undefined {
  if (hits.length === 0) return;
  const matched = new Set(
    hits.flatMap(({ matchedCountries = [] }) => matchedCountries.map(normalizeName)),
  );
  const unmatched = countries.filter(
    ({ isKnown, name }) => !isKnown && !matched.has(normalizeName(name)),
  );
  if (unmatched.length === 0) return;
  const names = joinNotices(
    unmatched.map(({ name }) => withSuggestions(name)),
    '; ',
  );
  if (!names) return;
  return notice`No chart on this page covers ${names}. Check the spelling in countries.`;
}

/** Groups count only for a near spelling: so many share a word that they would crowd out countries. */
function withSuggestions(name: string): Notice {
  const groups = [...groupNames].filter((group) => isNearSpelling(name, group));
  const similar = suggestNames(name, [...placeNames, ...groups]);
  return similar.length === 0
    ? literal(name)
    : notice`${literal(name)} (did you mean ${literalList(similar, ' or ')}?)`;
}

/**
 * Says to move places out of the query. The search takes them for words that a chart has to have, so
 * they leave out the main charts on a subject, and often all of them. Turkey can also be the meat and
 * Guinea the worm, so this is only a condition.
 */
function describePlaces(
  places: readonly string[],
  { countries }: ChartSearchPage,
): Notice | undefined {
  if (places.length === 0) return;
  const given = new Set(countries.map(({ name }) => name));
  const advice = places.every((name) => given.has(name))
    ? 'take it out of query'
    : 'pass it in countries instead';
  return notice`The search matches query as words, so a place there hides charts that cover it but don't name it. If you mean a place by ${literalList(places)}, ${advice}.`;
}

/** Matches that exist, or probably do, and that no page can show. */
function describeReach(
  { hits, totalCount, totalIsLowerBound }: ChartSearchPage,
  hasNextPage: boolean,
): string | undefined {
  if (totalCount > MAX_REACHABLE_CHARTS) {
    const [reachable, total] = [MAX_REACHABLE_CHARTS, totalCount].map((n) =>
      n.toLocaleString('en-US'),
    );
    return `Only the first ${reachable} of ${total} matches can be paged. Add words to query, or set topic or countries, to reach the rest.`;
  }
  if (!totalIsLowerBound || hasNextPage || hits.length === 0) return;
  return `This is the last page, and more than ${totalCount} charts probably match. Change the words in query, or set topic or countries, to find others.`;
}
