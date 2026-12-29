/**
 * @fileoverview Reads charts: metadata, the dimensions of a multi-view chart, and values.
 * @module services/owid/chart-service
 *
 * The upstream answers a view that is missing a dimension, or misspells one, with another dataset
 * and a 200. Everything here therefore settles which view a request got before using its answer.
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { approximateByteSize, ByteLruCache, CACHE_TTL_MS } from './byte-lru-cache.js';
import { describeColumns } from './chart-columns.js';
import { type CsvProblem, CsvTableParser } from './csv-table.js';
import type { ColumnDocumentation, DataTable } from './data-table.js';
import {
  type DimensionChoices,
  datasetNotFound,
  datasetTooLarge,
  datasetUnreadable,
  isSourceFailure,
  notRedistributable,
  requestBlocked,
  sourceUnavailable,
  timedOut,
  unknownView,
  type ViewProblem,
  viewRequired,
} from './dataset-errors.js';
import { type ChartRef, datasetUrl, formatDatasetRef, parseDatasetRef } from './dataset-ref.js';
import type { OwidAnswer, OwidCall, OwidClient } from './owid-client.js';
import { RequestGroup } from './request-group.js';
import { SharedLoads } from './shared-loads.js';
import {
  annotationRecords,
  optionalMarkdown,
  optionalNumber,
  optionalText,
} from './upstream-schema.js';

/** Eight megabytes in all, and as much again for the indicator service's records. */
const METADATA_CACHE_BYTES = 6 * 1024 * 1024;
const VIEWS_CACHE_BYTES = 1024 * 1024;
const REDIRECTS_CACHE_BYTES = 1024 * 1024;

/**
 * How old cached metadata may be when values are loaded beside it, so that a unit never describes
 * numbers from a later release. The upstream's own edge serves copies up to this old.
 */
const METADATA_REUSE_MS = 5 * 60_000;

/**
 * What the dimension lookup and the config check may each take, retries included. A load can go on
 * without them, so one that hangs must leave most of the call's time to the rest.
 */
const VIEW_CHECK_TIMEOUT_MS = 15_000;

/** A chart that was renamed redirects to one that exists. More than this is going in circles. */
const MAX_REDIRECTS = 2;

/** Maximum closest published views suggested for an unpublished combination. */
const MAX_CLOSEST_VIEWS = 5;

/** The CSV is then headed by the keys its metadata uses. */
const SHORT_NAMES = ['useColumnShortNames', 'true'] as const;

const UNCHECKED_VIEW =
  'The view could not be checked for completeness. A globalstats_search_charts hit always carries the full view.';
const UNLISTED_DIMENSIONS =
  'This chart holds several datasets, and its dimensions could not be listed. A globalstats_search_charts hit always carries the full view.';

const ColumnSchema = z.object({
  annotations: annotationRecords,
  citationLong: optionalText,
  /** The CSV's values are already multiplied by this. */
  conversionFactor: optionalNumber,
  descriptionKey: optionalMarkdown,
  descriptionProcessing: optionalMarkdown,
  descriptionShort: optionalText,
  lastUpdated: optionalText,
  nextUpdate: optionalText,
  owidVariableId: optionalNumber,
  shortUnit: optionalText,
  timespan: optionalText,
  titleLong: optionalText,
  titleShort: optionalText,
  type: optionalText,
  unit: optionalText,
});

const MetadataSchema = z.object({
  activeFilters: z
    .record(z.string(), z.unknown())
    .nullish()
    .transform((filters) => filters && new Map(Object.entries(filters))),
  chart: z.object({ note: optionalText, subtitle: optionalText, title: optionalText }),
  columns: z
    .record(z.string(), ColumnSchema)
    .transform((columns) => new Map(Object.entries(columns))),
});

/** The configuration of a multi-view chart, reduced to what a view is chosen from. */
const DimensionsSchema = z.object({
  dimensions: z
    .array(
      z.object({
        choices: z.array(z.object({ name: optionalText, slug: z.string() })),
        name: optionalText,
        slug: z.string(),
      }),
    )
    .nullish(),
  title: z.object({ title: optionalText }).nullish(),
  views: z
    .array(
      z.object({
        dimensions: z.record(z.string(), z.string()),
      }),
    )
    .nullish(),
});

/** Only whether there is a config matters: a chart with one view has one of its own. */
const ConfigSchema = z.object({});

/** A chart's `.metadata.json`, reduced to what results show. */
interface ChartMetadata {
  readonly chart: z.infer<typeof MetadataSchema>['chart'];
  readonly columns: z.infer<typeof MetadataSchema>['columns'];
  readonly fetchedAt: number;
  /** The view parameters the upstream recognized. */
  readonly recognized: ReadonlyMap<string, unknown> | null | undefined;
  /** The chart and view that answered, after any redirect. */
  readonly ref: ChartRef;
}

type MetadataAnswer =
  | { readonly kind: 'ok'; readonly metadata: ChartMetadata }
  /** `ref` is absent when the slug now leads to something other than a chart. */
  | { readonly kind: 'missing'; readonly ref: ChartRef | undefined };

/** Choice slugs of one published view, aligned by position with `dimensions[]`. */
type PublishedView = readonly string[];

/** Published views of a multi-view chart, with bare-slug choice counts per dimension. */
interface PublishedViews {
  /** Count of published choices per dimension on the bare slug, aligned with `dimensions`. */
  readonly choiceCounts: readonly number[];
  readonly views: readonly PublishedView[];
}

/** What is known of a slug's views, worth keeping. */
type KnownViews =
  | {
      readonly dimensions: readonly DimensionChoices[];
      readonly kind: 'listed';
      /** Published combinations and bare-slug choice counts, when the upstream lists them. */
      readonly published?: PublishedViews;
      readonly title?: string | undefined;
    }
  | { readonly kind: 'single_view' }
  /** The chart has several views, and the lookup has no list of them. */
  | { readonly kind: 'unlisted' };

/** What the lookup alone says. Its 404 is the same for a chart with one view and an unknown slug. */
type Lookup =
  KnownViews | { readonly kind: 'missing' } | { readonly error: McpError; readonly kind: 'failed' };

/** The slug has moved, and what was asked of it is to be asked of `ref`. */
export interface Redirected {
  readonly kind: 'redirected';
  readonly ref: ChartRef;
}

interface IncompleteView {
  readonly allCombinationsPublished: boolean;
  readonly dimensions: readonly DimensionChoices[];
  readonly hasOmittedChoices?: true;
  readonly kind: 'incomplete';
  readonly ref: ChartRef;
  readonly title?: string | undefined;
  readonly unset: readonly DimensionChoices[];
}

interface CompleteView {
  readonly dimensions: readonly DimensionChoices[];
  readonly hasOmittedChoices?: true;
  /** False when the outcome rests on a check that failed, so it must not be kept. */
  readonly isChecked: boolean;
  readonly kind: 'complete';
  readonly metadata: ChartMetadata;
  readonly notices: readonly string[];
}

/** What a chart is, apart from its columns and values. */
export interface ChartHeading {
  readonly note?: string;
  readonly ref: ChartRef;
  readonly subtitle?: string;
  readonly title: string;
}

interface ChartDescriptionBase extends ChartHeading {
  /**
   * Every dimension of a multi-view chart, with choices narrowed to those published with the other
   * selected parts when the chart lists its views. Empty for a single-view chart.
   */
  readonly dimensions: readonly DimensionChoices[];
  /**
   * Set when narrowing dropped at least one published choice from any dimension compared to the
   * bare slug.
   */
  readonly hasOmittedChoices?: true;
  readonly notices: readonly string[];
  /** The `dataset` that was asked for, when it leads to another. */
  readonly redirectedFrom?: string;
}

/** A chart described from its metadata, without its values. */
export type ChartDescription =
  | (ChartDescriptionBase & {
      readonly columns: readonly ColumnDocumentation[];
      /**
       * Set when the CSV says for some column which time a value is really from. Any column pinned to
       * one time is among those, and its name in the CSV then ends in `__in_<time>`. The metadata
       * doesn't say which column it is.
       */
      readonly hasOriginalTimes?: true;
      readonly isComplete: true;
    })
  /** A view with dimensions still to choose, listed in `unset`. No single dataset stands behind it. */
  | (ChartDescriptionBase & {
      /** True when every combination of the listed choices for `unset` is a published view. */
      readonly allCombinationsPublished: boolean;
      readonly isComplete: false;
      /** Empty when the chart's dimensions could not be listed. */
      readonly unset: readonly DimensionChoices[];
    });

/** A chart's values with what describes them. */
export interface LoadedChart extends ChartHeading {
  /**
   * False when the dimension lookup failed, so the view may lack a dimension. Check again with
   * {@link ChartService.describe} before serving a stored copy.
   */
  readonly isViewChecked: boolean;
  readonly kind: 'loaded';
  readonly notices: readonly string[];
  readonly table: DataTable;
}

/** Reads charts. Keeps metadata and dimensions for an hour; values are the caller's to keep. */
export class ChartService {
  readonly #client: OwidClient;
  readonly #configLoads = new SharedLoads<OwidAnswer<object>>();
  readonly #lookupLoads = new SharedLoads<Lookup>();
  readonly #metadata = new ByteLruCache<ChartMetadata>({
    maxBytes: METADATA_CACHE_BYTES,
    ttlMs: CACHE_TTL_MS,
  });
  readonly #metadataLoads = new SharedLoads<MetadataAnswer>();
  readonly #redirects = new ByteLruCache<ChartRef>({
    maxBytes: REDIRECTS_CACHE_BYTES,
    ttlMs: CACHE_TTL_MS,
  });
  readonly #views = new ByteLruCache<KnownViews>({
    maxBytes: VIEWS_CACHE_BYTES,
    ttlMs: CACHE_TTL_MS,
  });

  constructor(client: OwidClient) {
    this.#client = client;
  }

  /**
   * Describes a chart from its metadata and dimensions, never its CSV, so it also works for data
   * that can't be re-shared and for a multi-view chart with no view chosen.
   *
   * @throws {McpError} `dataset_not_found` or `unknown_view`, besides what the client throws.
   */
  async describe(requested: ChartRef, call: OwidCall): Promise<ChartDescription> {
    const view = await this.followRedirects(requested, (ref) => this.#readView(ref, call));
    const ref = view.kind === 'complete' ? view.metadata.ref : view.ref;
    const from = formatDatasetRef(requested);
    const redirectedFrom = from === formatDatasetRef(ref) ? {} : { redirectedFrom: from };
    if (view.kind === 'incomplete') {
      return {
        ...redirectedFrom,
        ...(view.hasOmittedChoices && { hasOmittedChoices: true }),
        allCombinationsPublished: view.allCombinationsPublished,
        dimensions: view.dimensions,
        isComplete: false,
        notices: view.dimensions.length === 0 ? [UNLISTED_DIMENSIONS] : [],
        ref,
        title: view.title ?? ref.slug,
        unset: view.unset,
      };
    }
    const { dimensions, metadata, notices } = view;
    const columns = documentColumns(metadata);
    return {
      ...headingOf(metadata),
      ...redirectedFrom,
      ...(view.hasOmittedChoices && { hasOmittedChoices: true }),
      columns,
      dimensions,
      // The entry shared by the original-time columns is the only kind that isn't documented.
      ...(columns.length < metadata.columns.size && { hasOriginalTimes: true }),
      isComplete: true,
      notices,
    };
  }

  /**
   * Loads a chart's values. Run it through {@link followRedirects}: a slug that has moved ends as
   * `redirected`, so that its values are loaded once, under the name they belong to.
   *
   * @throws {McpError} The reasons `dataset_not_found`, `view_required`, `unknown_view`,
   *   `not_redistributable` and `dataset_too_large`; `SerializationError` for a file that
   *   contradicts itself; besides what the client throws.
   */
  async load(ref: ChartRef, call: OwidCall): Promise<LoadedChart | Redirected> {
    const settled = settleByDimensions(ref, this.#views.get(ref.slug));
    if (settled) throw viewRequired(ref.slug, settled.unset);

    await using requests = new RequestGroup(call);
    const answer = requests.start(this.#getMetadata(ref, METADATA_REUSE_MS, requests.call));
    const lookup = requests.start(this.#lookUp(ref.slug, requests.call));
    const csv = requests.start(this.#getTable(ref, answer, requests.call));

    // A 403 or 404 from the CSV means nothing until it is known which view it answers for.
    const view = await this.#settleView(ref, answer, lookup, requests.call);
    if (view.kind === 'redirected') return view;
    if (view.kind === 'incomplete') throw viewRequired(ref.slug, view.unset);

    const file = await csv;
    const dataset = formatDatasetRef(ref);
    switch (file.kind) {
      case 'ok':
        return {
          ...headingOf(view.metadata),
          isViewChecked: view.isChecked,
          kind: 'loaded',
          notices: view.notices,
          table: file.value,
        };
      case 'missing':
        throw sourceUnavailable(
          'Our World in Data describes this dataset but has no file for it.',
          file.url.href,
        );
      case 'forbidden':
        throw file.body === 'html'
          ? requestBlocked(file.url.href)
          : notRedistributable(dataset, datasetUrl(ref));
      case 'too_large':
        throw datasetTooLarge(dataset, file.url.href, file.limitBytes);
    }
  }

  /**
   * Runs `read` for a chart, and again for the one it turns out to have moved to. The new name is
   * remembered for an hour, and until then the old one costs no request.
   */
  async followRedirects<T extends object>(
    requested: ChartRef,
    read: (ref: ChartRef) => Promise<Redirected | T>,
  ): Promise<T> {
    let ref = this.#redirects.get(formatDatasetRef(requested)) ?? requested;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const outcome = await read(ref);
      if (!isRedirected(outcome)) return outcome;
      ref = outcome.ref;
    }
    throw sourceUnavailable('Our World in Data keeps redirecting this chart.', datasetUrl(ref), {
      retryable: false,
    });
  }

  async #readView(
    ref: ChartRef,
    call: OwidCall,
  ): Promise<CompleteView | IncompleteView | Redirected> {
    const settled = settleByDimensions(ref, this.#views.get(ref.slug));
    if (settled) return settled;

    await using requests = new RequestGroup(call);
    const answer = requests.start(this.#getMetadata(ref, CACHE_TTL_MS, requests.call));
    const lookup = requests.start(this.#lookUp(ref.slug, requests.call));
    // Awaited here, or the group would close before the view is settled.
    return await this.#settleView(ref, answer, lookup, requests.call);
  }

  /**
   * Decides which dataset a reference stands for: one view of the chart, a view with dimensions
   * still to choose, or a chart that has moved. Anything else is an error.
   */
  async #settleView(
    ref: ChartRef,
    answer: Promise<MetadataAnswer>,
    lookup: Promise<Lookup>,
    call: OwidCall,
  ): Promise<CompleteView | IncompleteView | Redirected> {
    // The dimensions can decide this alone. A failed metadata request does too, and at once, and so
    // does a new name: waiting for the old one's dimensions would take time from the new one's.
    const answered = answer.then<Lookup | Redirected>((said) => {
      const target = said.kind === 'ok' ? said.metadata.ref : said.ref;
      const hasMoved = target !== undefined && !isSameDataset(target, ref);
      return hasMoved ? { kind: 'redirected', ref: target } : lookup;
    });
    const found = await Promise.race([lookup, answered]);
    if (found.kind === 'redirected') return found;
    const incomplete = settleByDimensions(ref, found);
    if (incomplete) return incomplete;

    const metadataAnswer = await answer;
    if (metadataAnswer.kind === 'missing') {
      const { ref: target } = metadataAnswer;
      if (target && !isSameDataset(target, ref)) return { kind: 'redirected', ref: target };
      if (found.kind === 'listed' || found.kind === 'unlisted') {
        const view = formatViewQuery(ref.view);
        const closest =
          found.kind === 'listed' && found.published
            ? closestPublishedViews(ref, found.dimensions, found.published.views)
            : [];
        throw unknownView(ref.slug, [
          { ...(closest.length > 0 && { closest }), kind: 'unpublished_combination', view },
        ]);
      }
      // Without the lookup, a chart whose default view isn't published looks like no chart at all.
      if (found.kind === 'failed' && target) throw found.error;
      throw datasetNotFound(ref.slug);
    }

    const { metadata } = metadataAnswer;
    if (!isSameDataset(metadata.ref, ref)) return { kind: 'redirected', ref: metadata.ref };
    const views =
      found.kind === 'missing' || found.kind === 'failed'
        ? await this.#checkConfig(ref.slug, found, call)
        : { isChecked: true, kind: found.kind };
    if (views.kind === 'unlisted' && ref.view.size === 0) return unlistedView(ref);
    checkRecognized(ref, metadata);
    const isUncertain = views.kind === 'unlisted' || views.kind === 'unknown';
    const dimensions =
      found.kind === 'listed'
        ? found.published
          ? narrowDimensions(ref.view, found.dimensions, found.published.views)
          : found.dimensions
        : [];
    const omitted =
      found.kind === 'listed' &&
      found.published !== undefined &&
      hasDroppedChoices(dimensions, found.published.choiceCounts);
    return {
      dimensions,
      ...(omitted && { hasOmittedChoices: true }),
      isChecked: views.isChecked,
      kind: 'complete',
      metadata,
      notices: [...(isUncertain ? [UNCHECKED_VIEW] : []), ...conversionNotices(metadata)],
    };
  }

  /** Fetches metadata, unless a copy no older than `maxAgeMs` is at hand. */
  async #getMetadata(ref: ChartRef, maxAgeMs: number, call: OwidCall): Promise<MetadataAnswer> {
    const dataset = formatDatasetRef(ref);
    const cached = this.#metadata.get(dataset);
    if (cached && Date.now() - cached.fetchedAt < maxAgeMs) return { kind: 'ok', metadata: cached };

    return await this.#metadataLoads.run(dataset, call, async (shared) => {
      const answer = await this.#client.getJson(
        chartRequest(ref, '.metadata.json'),
        MetadataSchema,
        shared,
      );
      const served = refFromUrl(answer.url);
      if (answer.kind === 'missing' || (answer.kind === 'ok' && !served)) {
        return { kind: 'missing', ref: served };
      }
      if (answer.kind !== 'ok' || !served) throw refused(answer);
      const { activeFilters, chart, columns } = answer.value;
      const metadata = {
        chart,
        columns,
        fetchedAt: Date.now(),
        recognized: activeFilters,
        ref: served,
      };
      this.#metadata.set(formatDatasetRef(served), metadata, approximateByteSize(metadata));
      if (!isSameDataset(served, ref)) {
        this.#redirects.set(dataset, served, approximateByteSize(served));
      }
      return { kind: 'ok', metadata };
    });
  }

  /**
   * Asks for a multi-view chart's dimensions, in the file the site's own pages read them from. The
   * API's `mdim-downloads` lists the same ones, but not for every chart. It never throws for a
   * failure of the upstream, since a chart can often be served without them.
   */
  async #lookUp(slug: string, call: OwidCall): Promise<Lookup> {
    const known = this.#views.get(slug);
    if (known) return known;
    try {
      return await this.#lookupLoads.run(slug, withinViewCheck(call), async (shared) => {
        const answer = await this.#client.getJson(
          { host: 'site', path: `/multi-dim/${slug}.json` },
          DimensionsSchema,
          shared,
        );
        if (answer.kind === 'missing') return { kind: 'missing' };
        if (answer.kind !== 'ok') throw refused(answer);
        const { dimensions, title, views } = answer.value;
        if (!dimensions || dimensions.length === 0) return { kind: 'missing' };
        const parsedDimensions: readonly DimensionChoices[] = dimensions.map(
          ({ choices, name, slug: dimension }) => ({
            choices: choices.map((choice) => ({ title: choice.name, value: choice.slug })),
            dimension,
            title: name,
          }),
        );
        const parsedViews = parsePublishedViews(parsedDimensions, views);
        const listed: KnownViews = {
          dimensions: parsedDimensions,
          kind: 'listed',
          ...(parsedViews.length > 0 && {
            published: {
              choiceCounts: narrowDimensions(
                new Map(),
                parsedDimensions,
                parsedViews,
                parsedViews,
              ).map(({ choices }) => choices.length),
              views: parsedViews,
            },
          }),
          title: title?.title,
        };
        this.#views.set(slug, listed, approximateByteSize(listed));
        return listed;
      });
    } catch (error) {
      if (!isSourceFailure(error)) throw error;
      const isTimeout = error.code === JsonRpcErrorCode.Timeout;
      return {
        error: isTimeout ? timedOut(VIEW_CHECK_TIMEOUT_MS / 1000, error) : error,
        kind: 'failed',
      };
    }
  }

  /**
   * Tells a chart with one view from one with several when the lookup listed nothing: only the first
   * has a config of its own. Call it for a slug that is known to exist, or a 404 says nothing.
   */
  async #checkConfig(
    slug: string,
    lookup: Extract<Lookup, { kind: 'failed' | 'missing' }>,
    call: OwidCall,
  ): Promise<{
    readonly isChecked: boolean;
    readonly kind: 'single_view' | 'unknown' | 'unlisted';
  }> {
    let kind: 'single_view' | 'unlisted';
    try {
      const request = chartRequest({ kind: 'chart', slug, view: new Map() }, '.config.json');
      const answer = await this.#configLoads.run(slug, withinViewCheck(call), (shared) =>
        this.#client.getJson(request, ConfigSchema, shared),
      );
      if (answer.kind !== 'ok' && answer.kind !== 'missing') throw refused(answer);
      kind = answer.kind === 'ok' ? 'single_view' : 'unlisted';
    } catch (error) {
      if (!isSourceFailure(error)) throw error;
      return { isChecked: false, kind: 'unknown' };
    }
    // The lookup may still list the views once it is back.
    const isChecked = kind === 'single_view' || lookup.kind === 'missing';
    if (isChecked) this.#views.set(slug, { kind }, approximateByteSize({ kind }));
    return { isChecked, kind };
  }

  /** Downloads the CSV, reading it once the metadata has said what its columns are. */
  #getTable(
    ref: ChartRef,
    metadata: Promise<MetadataAnswer>,
    call: OwidCall,
  ): Promise<OwidAnswer<DataTable>> {
    return this.#client.getCsv(
      chartRequest(ref, '.csv'),
      async (chunks, url) => {
        const answer = await metadata;
        const served = refFromUrl(url);
        if (
          answer.kind === 'missing' ||
          !served ||
          !isSameDataset(served, ref) ||
          !isSameDataset(served, answer.metadata.ref)
        ) {
          // Seen only when the two disagree, which can pass once the upstream's edge has caught up.
          // Without metadata the load ends on what that said, so the file isn't asked for again.
          throw sourceUnavailable(
            'Our World in Data sent a file for another dataset than the one it describes.',
            url.href,
            { retryable: answer.kind === 'ok' },
          );
        }
        const parser = new CsvTableParser(answer.metadata.columns);
        for await (const chunk of chunks) if (parser.write(chunk)) break;
        const result = parser.finish();
        if (!result.ok) throw csvError(formatDatasetRef(ref), url.href, result.problem);
        return result.table;
      },
      call,
    );
  }
}

let service: ChartService | undefined;

/** Creates the service. Call it in `setup()`. */
export function initChartService(client: OwidClient): ChartService {
  service = new ChartService(client);
  return service;
}

/** The service {@link initChartService} created. */
export function getChartService(): ChartService {
  if (!service) throw new Error('initChartService() has not run; call it in setup().');
  return service;
}

function chartRequest({ slug, view }: ChartRef, suffix: string) {
  return {
    host: 'site',
    path: `/grapher/${slug}${suffix}`,
    query: suffix === '.config.json' ? [] : [...view, SHORT_NAMES],
    redirectsWithin: '/grapher/',
  } as const;
}

/** The chart and view behind a request's final URL. Its host is the client's concern. */
function refFromUrl({ pathname, search }: URL): ChartRef | undefined {
  const result = parseDatasetRef(`${pathname}${search}`);
  return result.ok && result.ref.kind === 'chart' ? result.ref : undefined;
}

function isSameDataset(a: ChartRef, b: ChartRef): boolean {
  return formatDatasetRef(a) === formatDatasetRef(b);
}

function isRedirected<T extends object>(outcome: Redirected | T): outcome is Redirected {
  return 'kind' in outcome && outcome.kind === 'redirected';
}

function withinViewCheck(call: OwidCall): OwidCall {
  return { ...call, deadlineAt: Math.min(call.deadlineAt, Date.now() + VIEW_CHECK_TIMEOUT_MS) };
}

/** For the documents that are open even when a chart's values aren't. */
function refused(answer: OwidAnswer<unknown>): McpError {
  return answer.kind === 'too_large'
    ? sourceUnavailable('The answer is larger than this server reads.', answer.url.href, {
        retryable: false,
      })
    : requestBlocked(answer.url.href);
}

/**
 * What a chart's dimensions alone say of a view: a view still incomplete, or `undefined` when the
 * metadata has to decide. A part the chart doesn't have, or a combination absent from `views`, is
 * an error.
 */
function settleByDimensions(ref: ChartRef, found: Lookup | undefined): IncompleteView | undefined {
  if (found?.kind === 'unlisted' && ref.view.size === 0) return unlistedView(ref);
  if (found?.kind !== 'listed') return;
  const { dimensions, published, title } = found;
  const problems = findViewProblems(ref.view, dimensions);
  if (problems.length > 0) throw unknownView(ref.slug, problems);
  if (!published) {
    const unset = dimensions.filter(({ dimension }) => !ref.view.has(dimension));
    return unset.length > 0
      ? { allCombinationsPublished: false, dimensions, kind: 'incomplete', ref, title, unset }
      : undefined;
  }
  const matching = matchingViews(ref.view, dimensions, published.views);
  if (matching.length === 0) {
    const closest = closestPublishedViews(ref, dimensions, published.views);
    throw unknownView(ref.slug, [
      {
        ...(closest.length > 0 && { closest }),
        kind: 'unpublished_combination',
        view: formatViewQuery(ref.view),
      },
    ]);
  }
  if (dimensions.every(({ dimension }) => ref.view.has(dimension))) return;
  const narrowed = narrowDimensions(ref.view, dimensions, published.views, matching);
  const unset = narrowed.filter(({ dimension }) => !ref.view.has(dimension));
  return {
    allCombinationsPublished: areAllCombinationsPublished(matching.length, unset),
    dimensions: narrowed,
    ...(hasDroppedChoices(narrowed, published.choiceCounts) && { hasOmittedChoices: true }),
    kind: 'incomplete',
    ref,
    title,
    unset,
  };
}

function unlistedView(ref: ChartRef): IncompleteView {
  return { allCombinationsPublished: false, dimensions: [], kind: 'incomplete', ref, unset: [] };
}

function parsePublishedViews(
  dimensions: readonly DimensionChoices[],
  rawViews: z.infer<typeof DimensionsSchema>['views'],
): readonly PublishedView[] {
  if (!rawViews || rawViews.length === 0) return [];
  const seen = new Set<string>();
  const parsed: PublishedView[] = [];
  for (const entry of rawViews) {
    const tuple: string[] = [];
    let complete = true;
    for (const { dimension } of dimensions) {
      if (!Object.hasOwn(entry.dimensions, dimension)) {
        complete = false;
        break;
      }
      tuple.push(entry.dimensions[dimension] as string);
    }
    if (!complete) continue;
    const key = tuple.join('\0');
    if (seen.has(key)) continue;
    seen.add(key);
    parsed.push(tuple);
  }
  return parsed;
}

function matchingViews(
  view: ReadonlyMap<string, string>,
  dimensions: readonly DimensionChoices[],
  views: readonly PublishedView[],
): readonly PublishedView[] {
  const selected = dimensions.map(({ dimension }) => view.get(dimension));
  return views.filter((tuple) =>
    selected.every((value, index) => value === undefined || tuple[index] === value),
  );
}

/**
 * Narrows each dimension's choices to those appearing in published views that match every *other*
 * selected dimension (`k !== d`). Unset dimensions therefore offer only compatible completions,
 * while selected dimensions retain valid sibling swaps.
 */
function narrowDimensions(
  view: ReadonlyMap<string, string>,
  dimensions: readonly DimensionChoices[],
  views: readonly PublishedView[],
  matching?: readonly PublishedView[],
): readonly DimensionChoices[] {
  const selected = dimensions.map(({ dimension }) => view.get(dimension));
  return dimensions.map((dim, dimIndex) => {
    const allowed = new Set<string>();
    if (selected[dimIndex] === undefined && matching !== undefined) {
      for (const tuple of matching) allowed.add(tuple[dimIndex] as string);
    } else {
      for (const tuple of views) {
        if (
          selected.every((value, k) => k === dimIndex || value === undefined || tuple[k] === value)
        ) {
          allowed.add(tuple[dimIndex] as string);
        }
      }
    }
    return {
      ...dim,
      choices: dim.choices.filter(({ value }) => allowed.has(value)),
    };
  });
}

function hasDroppedChoices(
  narrowed: readonly DimensionChoices[],
  publishedChoiceCounts: readonly number[],
): boolean {
  return narrowed.some((dim, index) => {
    const count = publishedChoiceCounts[index];
    return count !== undefined && dim.choices.length < count;
  });
}

function areAllCombinationsPublished(
  matchingCount: number,
  unset: readonly DimensionChoices[],
): boolean {
  let combinations = 1;
  for (const { choices } of unset) {
    combinations *= choices.length;
    if (combinations > matchingCount) return false;
  }
  return combinations === matchingCount;
}

/**
 * Up to {@link MAX_CLOSEST_VIEWS} canonical `dataset` strings matching the most chosen dimensions
 * (at least one, and differing on at least one), selected round-robin across distinct differing
 * dimension subsets in dimension order so every minimal single-dimension fix is represented.
 */
function closestPublishedViews(
  ref: ChartRef,
  dimensions: readonly DimensionChoices[],
  views: readonly PublishedView[],
): readonly string[] {
  const chosen: { readonly index: number; readonly value: string }[] = [];
  for (const [index, { dimension }] of dimensions.entries()) {
    const value = ref.view.get(dimension);
    if (value !== undefined) chosen.push({ index, value });
  }
  if (chosen.length === 0) return [];

  let maxMatches = 0;
  const groups = new Map<
    string,
    { readonly differing: readonly number[]; readonly tuples: PublishedView[] }
  >();
  for (const tuple of views) {
    let matches = 0;
    const differing: number[] = [];
    for (const { index, value } of chosen) {
      if (tuple[index] === value) matches += 1;
      else differing.push(index);
    }
    if (matches < 1 || differing.length === 0) continue;
    if (matches > maxMatches) {
      maxMatches = matches;
      groups.clear();
    }
    if (matches === maxMatches) {
      const key = differing.join(',');
      let group = groups.get(key);
      if (!group) {
        group = { differing, tuples: [] };
        groups.set(key, group);
      }
      group.tuples.push(tuple);
    }
  }
  if (groups.size === 0) return [];
  const orderedGroups = [...groups.values()].sort((a, b) =>
    compareIndexLists(a.differing, b.differing),
  );

  const picked: string[] = [];
  for (let round = 0; picked.length < MAX_CLOSEST_VIEWS; round++) {
    let added = false;
    for (const { tuples } of orderedGroups) {
      const tuple = tuples[round];
      if (!tuple) continue;
      picked.push(formatPublishedView(ref.slug, dimensions, tuple));
      added = true;
      if (picked.length === MAX_CLOSEST_VIEWS) break;
    }
    if (!added) break;
  }
  return picked;
}

function compareIndexLists(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (a[i] as number) - (b[i] as number);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function formatPublishedView(
  slug: string,
  dimensions: readonly DimensionChoices[],
  tuple: PublishedView,
): string {
  const entries = dimensions
    .map(({ dimension }, index) => [dimension, tuple[index] as string] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return formatDatasetRef({ kind: 'chart', slug, view: new Map(entries) });
}

function formatViewQuery(view: ReadonlyMap<string, string>): string {
  return new URLSearchParams([...view]).toString();
}

/** Checks a view against the dimensions the chart has. Unset dimensions aren't a problem here. */
function findViewProblems(
  view: ReadonlyMap<string, string>,
  dimensions: readonly DimensionChoices[],
): readonly ViewProblem[] {
  return [...view].flatMap(([name, value]): ViewProblem[] => {
    const known = dimensions.find(({ dimension }) => dimension === name);
    if (!known) {
      const names = dimensions.map(({ dimension }) => dimension);
      return [{ dimension: name, dimensions: names, kind: 'unknown_dimension' }];
    }
    if (known.choices.some((choice) => choice.value === value)) return [];
    return [{ choices: known.choices, dimension: name, kind: 'unknown_choice', value }];
  });
}

/** The upstream repeats the parameters it used. One it ignored didn't select the data it sent. */
function checkRecognized(ref: ChartRef, { recognized }: ChartMetadata): void {
  if (ref.view.size === 0) return;
  if (!recognized) {
    throw sourceUnavailable('Our World in Data did not say which view it sent.', datasetUrl(ref), {
      retryable: false,
    });
  }
  const problems = [...ref.view]
    .filter(([name, choice]) => recognized.get(name) !== choice)
    .map(([parameter]) => ({ kind: 'ignored_parameter', parameter }) as const);
  if (problems.length > 0) throw unknownView(ref.slug, problems);
}

function headingOf({ chart, columns, ref }: ChartMetadata): ChartHeading {
  const { note, subtitle, title } = chart;
  const firstColumn = [...describeColumns(columns).values()].find(({ role }) => role !== 'label');
  return {
    ...(note && { note }),
    ref,
    ...(subtitle && { subtitle }),
    title: title ?? firstColumn?.title ?? ref.slug,
  };
}

function documentColumns({ columns }: ChartMetadata): readonly ColumnDocumentation[] {
  return [...describeColumns(columns)].map(([key, column]) => {
    const { citationLong, descriptionKey, descriptionProcessing, nextUpdate } =
      columns.get(key) ?? {};
    return {
      column,
      ...(citationLong && { fullCitation: citationLong }),
      ...(descriptionKey && { keyPoints: descriptionKey }),
      ...(nextUpdate && { nextUpdate }),
      ...(descriptionProcessing && { processing: descriptionProcessing }),
    };
  });
}

/** A column whose values a chart scaled from its indicator. */
export interface ConvertedColumn {
  readonly column: string;
  readonly conversionFactor: number;
  readonly indicator: string;
}

const CONVERSION_NOTICE_RE =
  /^The values of ([\s\S]+) are those of its indicator multiplied by ([^,]+), and the unit given here may describe them before that\. Compare it with (indicator:\S+) before citing it\.$/;

/**
 * Extracts the column, conversion factor, and indicator from a conversion notice emitted by this
 * service, so tool handlers can render copy-back identifiers in code spans while keeping the plain
 * `notices: readonly string[]` service contract intact.
 */
export function parseConversionNotice(text: string): ConvertedColumn | undefined {
  const match = CONVERSION_NOTICE_RE.exec(text);
  if (!match) return;
  const [, column, factor, indicator] = match;
  if (column === undefined || factor === undefined || indicator === undefined) return;
  const conversionFactor = Number(factor);
  if (Number.isNaN(conversionFactor)) return;
  return { column, conversionFactor, indicator };
}

/** The upstream converts a chart's values and leaves the unit in its metadata as it was. */
function conversionNotices({ columns }: ChartMetadata): readonly string[] {
  return [...columns]
    .filter(([, { conversionFactor = 1 }]) => conversionFactor !== 1)
    .map(
      ([name, { conversionFactor, owidVariableId }]) =>
        `The values of ${name} are those of its indicator multiplied by ${conversionFactor}, and the unit given here may describe them before that. Compare it with indicator:${owidVariableId} before citing it.`,
    );
}

/**
 * Maps a problem in a CSV to an error. A damaged file can come from a download that went wrong, and
 * unknown columns from an edge that is behind on one of the two files, so both are asked for again.
 * A value that breaks the format's rules will still be there.
 */
function csvError(dataset: string, url: string, problem: CsvProblem): McpError {
  switch (problem.kind) {
    case 'bad_encoding':
    case 'bad_quoting':
    case 'not_a_dataset':
    case 'wrong_field_count':
      return sourceUnavailable('Our World in Data sent a damaged file.', url, { cause: problem });
    case 'undescribed_columns':
      return sourceUnavailable(
        'The columns of the file are not the ones Our World in Data describes.',
        url,
        { cause: problem },
      );
    case 'bad_number':
      return datasetUnreadable(
        dataset,
        `Row ${problem.record} has text in a column of numbers.`,
        problem,
      );
    case 'bad_time':
      return datasetUnreadable(
        dataset,
        `Row ${problem.record} has a time that is not a ${problem.timeKind}.`,
        problem,
      );
    case 'blank_entity':
      return datasetUnreadable(dataset, `Row ${problem.record} names no entity.`, problem);
    case 'duplicate_column':
      return datasetUnreadable(dataset, 'Two of its columns have the same name.', problem);
    case 'duplicate_row':
      return datasetUnreadable(dataset, 'Two of its rows are for one entity and time.', problem);
    case 'unknown_time_header':
      return datasetUnreadable(
        dataset,
        'Its times are in a unit this server does not know.',
        problem,
      );
  }
}
