/**
 * @fileoverview Turns a `dataset` string into a loaded table, whatever it names.
 * @module services/owid/dataset-service
 */

import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { ByteLruCache, CACHE_TTL_MS } from './byte-lru-cache.js';
import type { ChartService, Redirected } from './chart-service.js';
import { type DataTable, tableByteSize } from './data-table.js';
import { invalidDataset, viewRequired } from './dataset-errors.js';
import {
  type ChartRef,
  type DatasetRef,
  type DatasetRefProblem,
  datasetUrl,
  formatDatasetRef,
  type IndicatorRef,
  parseDatasetRef,
} from './dataset-ref.js';
import type { IndicatorService } from './indicator-service.js';
import type { OwidCall } from './owid-client.js';
import { SharedLoads } from './shared-loads.js';

/** Three of the largest datasets, or several hundred typical ones. */
const DATASET_CACHE_BYTES = 64 * 1024 * 1024;

/** Four of the largest at once add under 300 MB. It must stay below the client's own request limit. */
const MAX_CONCURRENT_LOADS = 4;

/** A `dataset` input, read. */
export interface DatasetInput {
  readonly notices: readonly string[];
  readonly ref: DatasetRef;
}

/** A dataset held in memory: its table and what every result says about it. */
export interface LoadedDataset {
  /** The canonical `dataset` value. */
  readonly dataset: string;
  readonly note?: string;
  readonly ref: DatasetRef;
  /** When the values were fetched. Two results with one `retrievedAt` come from the same copy. */
  readonly retrievedAt: string;
  readonly subtitle?: string;
  readonly table: DataTable;
  readonly title: string;
  /** Its public address, for the credit. */
  readonly url: string;
}

/** Outcome of {@link DatasetService.load}. */
export interface DatasetLoad {
  readonly dataset: LoadedDataset;
  /** What the caller must be told, a sentence or two each. */
  readonly notices: readonly string[];
  /** The canonical form of what the caller asked for, when the upstream has moved it. */
  readonly redirectedFrom?: string;
}

interface StoredDataset {
  readonly dataset: LoadedDataset;
  /** False when the view could not be checked, so it is checked again each time this is served. */
  readonly isViewChecked: boolean;
  readonly notices: readonly string[];
}

/** Loads datasets, one download for each however many callers ask, and keeps them for an hour. */
export class DatasetService {
  readonly #chartLoads = new SharedLoads<Redirected | StoredDataset>();
  readonly #charts: ChartService;
  readonly #indicatorLoads = new SharedLoads<StoredDataset>();
  readonly #indicators: IndicatorService;
  readonly #slots = createPacer({ maxConcurrent: MAX_CONCURRENT_LOADS, name: 'owid-datasets' });
  readonly #stored = new ByteLruCache<StoredDataset>({
    maxBytes: DATASET_CACHE_BYTES,
    ttlMs: CACHE_TTL_MS,
  });

  constructor(charts: ChartService, indicators: IndicatorService) {
    this.#charts = charts;
    this.#indicators = indicators;
  }

  /**
   * Loads the dataset an input names.
   *
   * @throws {McpError} The reasons `invalid_dataset`, `dataset_not_found`, `view_required`,
   *   `unknown_view`, `not_redistributable`, `dataset_too_large` and `rate_limited`, and the codes
   *   `ServiceUnavailable`, `SerializationError`, `Timeout` and `RequestCancelled`.
   */
  async load(input: string, call: OwidCall): Promise<DatasetLoad> {
    const { notices, ref } = readDatasetInput(input);
    const requested = formatDatasetRef(ref);
    const { dataset, notices: loadNotices } =
      ref.kind === 'chart'
        ? await this.#charts.followRedirects(ref, (target) => this.#getChart(target, call))
        : await this.#getIndicator(ref, call);
    return {
      dataset,
      notices: [...notices, ...loadNotices],
      ...(requested !== dataset.dataset && { redirectedFrom: requested }),
    };
  }

  async #getChart(ref: ChartRef, call: OwidCall): Promise<Redirected | StoredDataset> {
    const key = formatDatasetRef(ref);
    const stored = this.#stored.get(key);
    if (!stored) {
      return await this.#chartLoads.run(key, call, (shared) =>
        this.#inSlot(shared, async () => {
          const chart = await this.#charts.load(ref, shared);
          if (chart.kind === 'redirected') return chart;
          const { isViewChecked, kind: _, notices, ...heading } = chart;
          return this.#store(heading, { isViewChecked, notices });
        }),
      );
    }
    if (stored.isViewChecked) return stored;

    // Loaded while the dimensions could not be had. These are the values the view gave, but only a
    // new check can say whether it is complete.
    const chart = await this.#charts.describe(ref, call);
    if (!chart.isComplete) throw viewRequired(ref.slug, chart.unset);
    return { ...stored, notices: chart.notices };
  }

  async #getIndicator(ref: IndicatorRef, call: OwidCall): Promise<StoredDataset> {
    const key = formatDatasetRef(ref);
    return (
      this.#stored.get(key) ??
      (await this.#indicatorLoads.run(key, call, (shared) =>
        this.#inSlot(shared, async () => {
          const { record, table } = await this.#indicators.load(ref, shared);
          const heading = { ref, table, title: record.column.title };
          return this.#store(heading, { isViewChecked: true, notices: [] });
        }),
      ))
    );
  }

  /**
   * Waits for one of the load slots. A load must not wait for another while it has one, which is why
   * a redirected chart gives its slot back before its new name is loaded.
   */
  #inSlot<T>({ signal }: OwidCall, load: () => Promise<T>): Promise<T> {
    return this.#slots.run(load, { signal });
  }

  #store(
    content: Omit<LoadedDataset, 'dataset' | 'retrievedAt' | 'url'>,
    view: Omit<StoredDataset, 'dataset'>,
  ): StoredDataset {
    const { ref, table } = content;
    const dataset = formatDatasetRef(ref);
    const retrievedAt = new Date().toISOString();
    const stored = { ...view, dataset: { ...content, dataset, retrievedAt, url: datasetUrl(ref) } };
    this.#stored.set(dataset, stored, tableByteSize(table));
    return stored;
  }
}

let service: DatasetService | undefined;

/** Creates the service. Call it in `setup()`, after the two it reads from. */
export function initDatasetService(
  charts: ChartService,
  indicators: IndicatorService,
): DatasetService {
  service = new DatasetService(charts, indicators);
  return service;
}

/** The service {@link initDatasetService} created. */
export function getDatasetService(): DatasetService {
  if (!service) throw new Error('initDatasetService() has not run; call it in setup().');
  return service;
}

/**
 * Reads a tool's `dataset` input.
 *
 * @throws {McpError} `invalid_dataset`.
 */
export function readDatasetInput(input: string): DatasetInput {
  const result = parseDatasetRef(input);
  if (!result.ok) throw invalidDataset(input, explain(result.problem));
  const { dropped, ref } = result;
  const notices =
    dropped.length === 0
      ? []
      : [
          `The ${dropped.join(' and ')} selection in the link was not applied. Choose places and times with the inputs of the data tools.`,
        ];
  return { notices, ref };
}

/** What the caller can't see from the general message. */
function explain({ kind }: DatasetRefProblem): string | undefined {
  switch (kind) {
    case 'explorer_link':
      return 'An explorer page is not a chart and has no single dataset.';
    case 'invalid_indicator_id':
      return 'An indicator ID is a whole number above 0.';
    case 'other_host':
      return 'Only links to ourworldindata.org name a dataset.';
    case 'other_page':
      return 'Only links to charts, under /grapher/, name a dataset.';
    case 'repeated_dimension':
      return 'It gives one dimension two different choices.';
    case 'empty':
    case 'invalid_slug':
      return;
  }
}
