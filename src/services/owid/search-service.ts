/**
 * @fileoverview The upstream's two searches: charts by keyword and indicators by meaning. Every hit
 * carries the `dataset` value that the data tools take.
 * @module services/owid/search-service
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type McpError, validationError } from '@cyanheads/mcp-ts-core/errors';
import { logger, withExtra } from '@cyanheads/mcp-ts-core/utils';
import { sourceUnavailable } from './dataset-errors.js';
import { datasetUrl, formatDatasetRef, parseDatasetRef } from './dataset-ref.js';
import { type OwidAnswer, type OwidCall, type OwidClient, rejectionText } from './owid-client.js';
import { findGroupName, lookUpPlace, normalizeName, plainPunctuation } from './regions.js';
import { optionalNumber, optionalText } from './upstream-schema.js';

/** The most hits either search puts in one answer. */
export const MAX_HITS = 100;

/** How many of a chart search's matches can be paged to, whatever the page size. */
export const MAX_REACHABLE_CHARTS = 1000;

/** The most `~`-separated country names the upstream chart search accepts in one request. */
export const MAX_SEARCH_COUNTRIES = 50;

/** What to look for. Without `query`, `countries` or `topic` it lists every chart. */
export interface ChartSearch {
  /** Clamp over-cap post-translation countries when `requireAllCountries` is false. Defaults to true. */
  readonly clampCountries?: boolean | undefined;
  /** As the caller wrote them: names, codes or aliases. */
  readonly countries: readonly string[];
  /** At most {@link MAX_HITS}. */
  readonly limit: number;
  /** Zero-based. */
  readonly page: number;
  readonly query?: string | undefined;
  readonly requireAllCountries: boolean;
  readonly topic?: string | undefined;
}

/** A country the search was filtered by, under the name the upstream was sent. */
export interface SearchedCountry {
  /** False for a name no list has. It went out as the caller wrote it, but for its punctuation. */
  readonly isKnown: boolean;
  readonly name: string;
}

/** A chart, or one view of a multi-view chart. What the upstream left out is absent. */
export interface ChartHit {
  readonly dataset: string;
  readonly entityCount?: number | undefined;
  /** The searched countries it covers, spelled as in the chart. Absent without a country filter. */
  readonly matchedCountries?: string[] | undefined;
  /** Of the multi-view chart a view belongs to. */
  readonly parentTitle?: string | undefined;
  readonly sources?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly title?: string | undefined;
  readonly type: 'chart' | 'view';
  readonly updatedAt?: string | undefined;
  readonly url: string;
  /** Tells apart charts that share a title. */
  readonly variant?: string | undefined;
}

/** One page of a chart search. */
export interface ChartSearchPage {
  readonly countries: readonly SearchedCountry[];
  /** Caller `countries` items left out to stay within {@link MAX_SEARCH_COUNTRIES} translated names. */
  readonly droppedCountries: readonly string[];
  readonly hits: ChartHit[];
  /** Hits left out of `hits` because no `dataset` value can name them, such as explorer views. */
  readonly omittedCount: number;
  /** Pages of this size that the upstream serves, which can be fewer than `totalCount` fills. */
  readonly pageCount: number;
  readonly totalCount: number;
  /** The upstream stopped counting at `totalCount`, and more probably match. */
  readonly totalIsLowerBound: boolean;
}

/** Another release of the same indicator series, from an older or uncharted catalog version. */
export interface IndicatorRelease {
  readonly dataset: string;
  readonly release: string;
  readonly title?: string | undefined;
}

/** An indicator. What the upstream left out is absent. */
export interface IndicatorHit {
  readonly catalogPath?: string | undefined;
  readonly chartCount?: number | undefined;
  readonly dataset: string;
  readonly description?: string | undefined;
  /** Other releases of the same series, newest first. Absent when only one release matched. */
  readonly otherReleases?: IndicatorRelease[] | undefined;
  readonly popularity?: number | undefined;
  /** The upstream's similarity to the query, unchanged. */
  readonly score?: number | undefined;
  readonly title?: string | undefined;
}

/** Deduplicated results of an indicator search. */
export interface IndicatorSearchResult {
  readonly hits: IndicatorHit[];
  /** Raw hits the upstream returned before collapsing releases, up to {@link MAX_HITS}. */
  readonly rawCount: number;
  /** Distinct series found within the upstream's raw hits, before slicing to `limit`. */
  readonly totalSeries: number;
}

/** Only what names a hit is required, so one with a field missing doesn't cost the whole page. */
const RawChartHitSchema = z.object({
  availableEntities: z.array(z.string()).nullish(),
  containerTitle: optionalText,
  originalAvailableEntities: z.array(z.string()).nullish(),
  queryParams: optionalText,
  slug: z.string(),
  source: optionalText,
  subtitle: optionalText,
  title: optionalText,
  type: z.string(),
  updatedAt: optionalText,
  variantName: optionalText,
});

const ChartAnswerSchema = z.object({
  /** Only ever sent as false. */
  exhaustiveNbHits: z.boolean().nullish(),
  nbHits: z.number(),
  nbPages: z.number(),
  results: z.array(RawChartHitSchema),
  warnings: z.array(z.string()).nullish(),
});

const IndicatorAnswerSchema = z.object({
  results: z.array(
    z.object({
      catalog_path: optionalText,
      description: optionalText,
      indicator_id: z.int().positive(),
      n_charts: optionalNumber,
      popularity: optionalNumber,
      score: optionalNumber,
      title: optionalText,
    }),
  ),
});

const RejectionSchema = z.object({ error: z.string() });

/** The third documented type, `explorerView`, names an explorer, which has no `dataset` value. */
const HIT_TYPES: ReadonlyMap<string, ChartHit['type']> = new Map([
  ['chart', 'chart'],
  ['multiDimView', 'view'],
]);

/**
 * Two or three letters, or a prefixed code such as `OWID_WRL`. One case throughout, because charts
 * also have entities called `Chad`, `Tea` and `Ankh_large`.
 */
const CODE_SHAPE =
  /^(?:[A-Z]{2,3}|[a-z]{2,3}|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)$/;

/** Separates the names in the upstream's `countries` parameter. */
const COUNTRY_SEPARATOR = '~';

/** Separates the names in the upstream's list of topics. */
const TOPIC_SEPARATOR = ', ';

/** Runs both searches. Neither is cached: a search is cheap and its paging must stay current. */
export class SearchService {
  readonly #client: OwidClient;

  constructor(client: OwidClient) {
    this.#client = client;
  }

  /**
   * Searches charts and chart views. Throws `unknown_country` for a code nothing knows,
   * `too_many_countries` when >{@link MAX_SEARCH_COUNTRIES} translated names cannot be clamped,
   * before any request, and `unknown_topic` with the upstream's own list of topics.
   */
  async searchCharts(search: ChartSearch, call: OwidCall): Promise<ChartSearchPage> {
    const { countries, dropped } = searchedCountries(search);
    const answer = await this.#requestCharts(search, countries, call);
    if (answer.warnings?.length) {
      const { warnings } = answer;
      logger.warning('The chart search ignored a parameter', withExtra(call.context, { warnings }));
    }
    const wanted = new Set(countries.map(({ name }) => normalizeName(name)));
    const hits = answer.results.flatMap((hit) => readChartHit(hit, wanted) ?? []);
    return {
      countries,
      droppedCountries: dropped,
      hits,
      omittedCount: answer.results.length - hits.length,
      pageCount: answer.nbPages,
      totalCount: answer.nbHits,
      totalIsLowerBound: answer.exhaustiveNbHits === false,
    };
  }

  /**
   * Searches indicators by meaning, best match first, collapsing catalog releases of the same
   * series (matching path and title) within the top {@link MAX_HITS} upstream matches into one hit.
   * Always requests {@link MAX_HITS} raw hits in one request so `limit` counts distinct series. It
   * has no pages.
   */
  async searchIndicators(
    query: string,
    limit: number,
    call: OwidCall,
  ): Promise<IndicatorSearchResult> {
    const parameters = Object.entries({ q: query, limit: String(MAX_HITS) });
    const { results } = answeredValue(
      await this.#client.getJson(
        { host: 'search', path: '/indicators', query: parameters },
        IndicatorAnswerSchema,
        call,
      ),
    );
    const series = deduplicateIndicators(results);
    return {
      hits: series.slice(0, limit),
      rawCount: results.length,
      totalSeries: series.length,
    };
  }

  async #requestCharts(
    search: ChartSearch,
    countries: readonly SearchedCountry[],
    call: OwidCall,
  ): Promise<z.infer<typeof ChartAnswerSchema>> {
    const { limit, page, query, requireAllCountries, topic } = search;
    const parameters = Object.entries({
      type: 'charts',
      hitsPerPage: String(limit),
      page: String(page),
      ...(query && { q: query }),
      ...(topic && { topics: topic }),
      ...(countries.length > 0 && {
        countries: countries.map(({ name }) => name).join(COUNTRY_SEPARATOR),
        requireAllCountries: String(requireAllCountries),
      }),
    });
    try {
      return answeredValue(
        await this.#client.getJson(
          { host: 'site', path: '/api/search', query: parameters, explains400: true },
          ChartAnswerSchema,
          call,
        ),
      );
    } catch (error) {
      const topics = availableTopics(error);
      if (topic === undefined || topics === undefined) throw error;
      // The upstream compares case, so `energy` is refused although `Energy` is on its list.
      const listed = listedSpelling(topic, topics);
      if (listed === undefined || listed === topic) throw unknownTopic(topic, topics, error);
      return this.#requestCharts({ ...search, topic: listed }, countries, call);
    }
  }
}

let service: SearchService | undefined;

/** Creates the process's search service. Call it once, in `setup()`. */
export function initSearchService(client: OwidClient): void {
  service = new SearchService(client);
}

/** The service {@link initSearchService} created. */
export function getSearchService(): SearchService {
  if (!service) throw new Error('initSearchService() has not run; call it in setup().');
  return service;
}

/** A search has no meaning for the other answers, which are about one dataset. */
function answeredValue<T>(answer: OwidAnswer<T>): T {
  if (answer.kind === 'ok') return answer.value;
  throw sourceUnavailable('Our World in Data did not answer the search.', answer.url.href, {
    retryable: false,
  });
}

interface TranslatedCountries {
  readonly countries: readonly SearchedCountry[];
  readonly dropped: readonly string[];
}

/**
 * The upstream matches names alone, case by case, and finds nothing for a code. So codes and aliases
 * become names, and names get the spelling that charts have. An alias that is also a listed group goes
 * out beside the name it stands for, unless a chart has to cover both. Whole caller items are kept up
 * to {@link MAX_SEARCH_COUNTRIES} translated names when clamping is allowed.
 */
function searchedCountries({
  clampCountries = true,
  countries: inputs,
  requireAllCountries,
}: Pick<ChartSearch, 'clampCountries' | 'countries' | 'requireAllCountries'>): TranslatedCountries {
  const unknownCodes: string[] = [];
  const translatedItems: {
    readonly entries: readonly { readonly country: SearchedCountry; readonly key: string }[];
    readonly raw: string;
  }[] = [];
  const allKeys = new Set<string>();

  for (const raw of inputs) {
    const entries: { readonly country: SearchedCountry; readonly key: string }[] = [];
    const seenInItem = new Set<string>();
    for (const part of raw.split(COUNTRY_SEPARATOR)) {
      const given = plainPunctuation(part).replace(/\s+/g, ' ').trim();
      if (!given) continue;
      const known = [lookUpPlace(given)?.name, findGroupName(given)].filter(
        (name) => name !== undefined,
      );
      if (known.length === 0 && CODE_SHAPE.test(given)) {
        unknownCodes.push(given);
        continue;
      }
      const names =
        known.length === 0 ? [given] : known.slice(0, requireAllCountries ? 1 : undefined);
      for (const name of names) {
        const key = normalizeName(name);
        allKeys.add(key);
        if (seenInItem.has(key)) continue;
        seenInItem.add(key);
        entries.push({ country: { isKnown: known.length > 0, name }, key });
      }
    }
    if (entries.length > 0) translatedItems.push({ entries, raw });
  }

  if (unknownCodes.length > 0) throw unknownCountry(unknownCodes);

  if (allKeys.size > MAX_SEARCH_COUNTRIES && (requireAllCountries || !clampCountries)) {
    throw tooManyCountries(allKeys.size, requireAllCountries);
  }

  const countries = new Map<string, SearchedCountry>();
  const dropped: string[] = [];
  const droppedKeys = new Set<string>();
  let overflowed = false;

  for (const { entries, raw } of translatedItems) {
    const additions = entries.filter(({ key }) => !countries.has(key));
    if (additions.length === 0) continue;
    if (overflowed || countries.size + additions.length > MAX_SEARCH_COUNTRIES) {
      overflowed = true;
      const droppedKey = normalizeName(raw);
      if (!droppedKeys.has(droppedKey)) {
        droppedKeys.add(droppedKey);
        dropped.push(raw);
      }
      continue;
    }
    for (const { country, key } of additions) {
      countries.set(key, country);
    }
  }

  if (countries.size === 0 && dropped.length > 0) {
    throw tooManyCountries(allKeys.size, requireAllCountries);
  }

  return { countries: [...countries.values()], dropped };
}

/** @param wanted - The searched countries' names, normalized. Empty when there was no filter. */
function readChartHit(
  hit: z.infer<typeof RawChartHitSchema>,
  wanted: ReadonlySet<string>,
): ChartHit | undefined {
  const type = HIT_TYPES.get(hit.type);
  const query = hit.queryParams?.replace(/^\??/, '?') ?? '';
  const parsed = parseDatasetRef(`grapher/${hit.slug}${query}`);
  if (!type || !parsed.ok) return;
  /**
   * With no query, the upstream trims `availableEntities` on some charts, to 84 of 265 for life
   * expectancy, and keeps the full list beside it. Elsewhere the second list is empty.
   */
  const entities = hit.originalAvailableEntities?.length
    ? hit.originalAvailableEntities
    : (hit.availableEntities ?? undefined);
  return {
    dataset: formatDatasetRef(parsed.ref),
    entityCount: entities?.length,
    matchedCountries:
      wanted.size > 0 ? entities?.filter((name) => wanted.has(normalizeName(name))) : undefined,
    parentTitle: hit.containerTitle,
    sources: hit.source,
    subtitle: hit.subtitle,
    title: hit.title,
    type,
    updatedAt: hit.updatedAt,
    url: datasetUrl(parsed.ref),
    variant: hit.variantName,
  };
}

/**
 * The list of valid names in the upstream's refusal of a topic. It stays one string because one of
 * the names contains the separator: "Living Conditions, Community and Wellbeing".
 */
function availableTopics(error: unknown): string | undefined {
  const body = rejectionText(error);
  if (body === undefined) return;
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // Not the refusal this looks for; the caller rethrows the original error.
    return;
  }
  const { data } = RejectionSchema.safeParse(json);
  return data && /Available topics: (.+)$/s.exec(data.error)?.[1];
}

/**
 * The topic as the list spells it, compared by {@link normalizeName}. A topic that contains the
 * list's separator is compared with as many of its parts in a row.
 */
function listedSpelling(topic: string, topics: string): string | undefined {
  const wanted = normalizeName(topic);
  const parts = topics.split(TOPIC_SEPARATOR);
  const length = wanted.split(TOPIC_SEPARATOR).length;
  return parts
    .map((_, start) => parts.slice(start, start + length).join(TOPIC_SEPARATOR))
    .find((listed) => normalizeName(listed) === wanted);
}

/** The calling tool's `errors[]` holds the recovery for this and for {@link unknownCountry}. */
function unknownTopic(topic: string, topics: string, cause: unknown): McpError {
  return validationError(
    `Our World in Data has no topic "${topic}". Its topics: ${topics}.`,
    { availableTopics: topics, reason: 'unknown_topic', topic },
    { cause, literals: [topic] },
  );
}

function unknownCountry(codes: readonly string[]): McpError {
  return validationError(
    `No country or region has the code ${codes.join(', ')}.`,
    { codes, reason: 'unknown_country' },
    { literals: codes },
  );
}

function tooManyCountries(translatedCount: number, requireAllCountries: boolean): McpError {
  const message = requireAllCountries
    ? `Our World in Data takes at most ${MAX_SEARCH_COUNTRIES} countries in one search, and this list translates to ${translatedCount}. Searching only part of the list with require_all_countries true would return charts that do not cover the rest. Pass at most ${MAX_SEARCH_COUNTRIES} countries, or set require_all_countries to false.`
    : `Our World in Data takes at most ${MAX_SEARCH_COUNTRIES} countries in one search, and this list translates to ${translatedCount}. Pass fewer countries (some aliases expand to two names).`;
  return validationError(message, {
    cap: MAX_SEARCH_COUNTRIES,
    reason: 'too_many_countries',
    requireAllCountries,
    translatedCount,
  });
}

/** Date-shaped catalog version: `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`. `latest` does not match. */
const RELEASE_DATE = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/;

type RawIndicatorHit = z.infer<typeof IndicatorAnswerSchema>['results'][number];

interface IndexedIndicator {
  readonly hit: IndicatorHit;
  readonly rank: number;
  readonly release: string;
}

/**
 * Collapses raw indicator hits that share `<channel>/<namespace>/<release>/<rest>` (with a
 * date-shaped `<release>`) and exact `title` into one hit per series at its best-matched upstream
 * position.
 */
function deduplicateIndicators(rawHits: readonly RawIndicatorHit[]): IndicatorHit[] {
  const groups: ([IndexedIndicator, ...IndexedIndicator[]] | IndicatorHit)[] = [];
  const bySeries = new Map<string, [IndexedIndicator, ...IndexedIndicator[]]>();

  for (const [rank, raw] of rawHits.entries()) {
    const hit: IndicatorHit = {
      catalogPath: raw.catalog_path,
      chartCount: raw.n_charts,
      dataset: formatDatasetRef({ id: raw.indicator_id, kind: 'indicator' }),
      description: raw.description,
      popularity: raw.popularity,
      score: raw.score,
      title: raw.title,
    };
    const parsed = parseSeriesKey(hit.catalogPath, hit.title);
    if (!parsed) {
      groups.push(hit);
      continue;
    }
    const existing = bySeries.get(parsed.key);
    const entry: IndexedIndicator = { hit, rank, release: parsed.release };
    if (existing) {
      existing.push(entry);
    } else {
      const entries: [IndexedIndicator, ...IndexedIndicator[]] = [entry];
      bySeries.set(parsed.key, entries);
      groups.push(entries);
    }
  }

  return groups.map((group) => (Array.isArray(group) ? collapseSeries(group) : group));
}

/**
 * Splits `<channel>/<namespace>/<release>/<rest>` and exact `title` into a series identity and its
 * release date. Returns `undefined` when `catalogPath` is absent, has fewer than four segments, or
 * has a non-date release segment such as `latest`, or when `title` is absent — those hits stand
 * alone.
 */
function parseSeriesKey(
  catalogPath: string | undefined,
  title: string | undefined,
): { readonly key: string; readonly release: string } | undefined {
  if (!catalogPath || !title) return undefined;
  const parts = catalogPath.split('/');
  if (parts.length < 4) return undefined;
  const [channel, namespace, release, ...rest] = parts;
  if (!channel || !namespace || !release || !RELEASE_DATE.test(release)) return undefined;
  const suffix = rest.join('/');
  if (!suffix) return undefined;
  return { key: `${channel}\0${namespace}\0${suffix}\0${title}`, release };
}

/**
 * Picks the leading release (newest with `chartCount > 0`, else newest; ties broken by higher
 * `chartCount`, then earlier upstream rank) and attaches the remaining releases newest-first.
 */
function collapseSeries(entries: readonly [IndexedIndicator, ...IndexedIndicator[]]): IndicatorHit {
  if (entries.length === 1) return entries[0].hit;
  const leader = entries.reduce((best, candidate) =>
    compareLeader(candidate, best) < 0 ? candidate : best,
  );
  const otherReleases: IndicatorRelease[] = entries
    .filter((entry) => entry !== leader)
    .sort(compareReleaseDesc)
    .map(({ hit, release }) => ({
      dataset: hit.dataset,
      release,
      ...(hit.title !== undefined && { title: hit.title }),
    }));
  return { ...leader.hit, otherReleases };
}

function compareLeader(a: IndexedIndicator, b: IndexedIndicator): number {
  const aCharted = (a.hit.chartCount ?? 0) > 0;
  const bCharted = (b.hit.chartCount ?? 0) > 0;
  if (aCharted !== bCharted) return aCharted ? -1 : 1;
  return compareReleaseDesc(a, b);
}

/**
 * Sorts `YYYY-MM-DD`, `YYYY-MM`, and `YYYY` newest-first by ASCII code-unit order, then higher
 * `chartCount`, then earlier upstream rank.
 */
function compareReleaseDesc(a: IndexedIndicator, b: IndexedIndicator): number {
  if (a.release !== b.release) return a.release > b.release ? -1 : 1;
  const chartDiff = (b.hit.chartCount ?? 0) - (a.hit.chartCount ?? 0);
  if (chartDiff !== 0) return chartDiff;
  return a.rank - b.rank;
}
