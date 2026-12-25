/**
 * @fileoverview Reads single indicators: the record that documents one, and its values.
 * @module services/owid/indicator-service
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  type AnnotationRecord,
  parseEntityAnnotationsMap,
  readAnnotations,
} from './annotations.js';
import { approximateByteSize, ByteLruCache, CACHE_TTL_MS } from './byte-lru-cache.js';
import { PROJECTED_SUFFIX } from './chart-columns.js';
import { citationFromIndicator } from './credit.js';
import { readNumber } from './csv-table.js';
import {
  type ColumnDocumentation,
  type ColumnSpec,
  compareNames,
  type DataTable,
  identifyEntities,
  TableBuilder,
  type TableEntity,
  valueTypeFor,
} from './data-table.js';
import {
  datasetNotFound,
  datasetTooLarge,
  datasetUnreadable,
  isSourceFailure,
  notRedistributable,
  requestBlocked,
  sourceUnavailable,
} from './dataset-errors.js';
import { datasetUrl, formatDatasetRef, type IndicatorRef } from './dataset-ref.js';
import type { OwidCall, OwidClient } from './owid-client.js';
import {
  formatDay,
  isYearly,
  type Period,
  parseDay,
  periodOfDay,
  readAxisLabel,
  type TimeAxis,
  type TimeKind,
} from './periods.js';
import { RequestGroup } from './request-group.js';
import { SharedLoads } from './shared-loads.js';
import {
  annotationRecords,
  optionalMarkdown,
  optionalNumber,
  optionalText,
} from './upstream-schema.js';

/** With the chart service's metadata and dimensions, 16 MB in all. */
const RECORD_CACHE_BYTES = 8 * 1024 * 1024;

/** How old a cached record may be when values are loaded beside it. The edge serves copies this old. */
const RECORD_REUSE_MS = 5 * 60_000;

/** Day 0 of an indicator that counts days and doesn't say from when. */
const DEFAULT_ZERO_DAY = '2020-01-21';

/**
 * Raw upstream codes (before Pass-2 country-alias promotion) for each record built by
 * {@link readRecord}, so {@link coverageOf} and {@link buildTable} re-run two-pass resolution on
 * the exact upstream codes without leaking promoted codes as if the upstream had supplied them.
 */
const rawCodesByRecord = new WeakMap<Coverage, ReadonlyMap<string, string | undefined>>();

const RecordSchema = z.object({
  annotations: annotationRecords,
  /** `channel/namespace/version/dataset/table#indicator`, where the version is usually a date. */
  catalogPath: optionalText,
  datasetName: optionalText,
  descriptionFromProducer: optionalMarkdown,
  descriptionKey: optionalMarkdown,
  descriptionProcessing: optionalMarkdown,
  descriptionShort: optionalText,
  dimensions: z.object({
    entities: z.object({
      values: z.array(z.object({ code: optionalText, id: z.number(), name: z.string() })),
    }),
    years: z.object({ values: z.array(z.object({ id: z.int() })) }),
  }),
  display: z
    .object({
      conversionFactor: optionalNumber,
      entityAnnotationsMap: optionalText,
      isProjection: z.boolean().nullish(),
      name: optionalText,
      shortUnit: optionalText,
      timeInterval: z.enum(['day', 'week', 'month', 'quarter', 'year', 'decade']).nullish(),
      unit: optionalText,
      zeroDay: optionalText,
    })
    .nullish()
    .transform((display) => display ?? undefined),
  name: optionalText,
  nonRedistributable: z.boolean().nullish(),
  origins: z
    .array(
      z.object({
        attribution: optionalText,
        citationFull: optionalText,
        dateAccessed: optionalText,
        datePublished: optionalText,
        license: z.object({ name: optionalText, url: optionalText }).nullish(),
        producer: optionalText,
        title: optionalText,
        urlMain: optionalText,
      }),
    )
    .nullish()
    .transform((origins) => origins ?? []),
  presentation: z.object({ attribution: optionalText, titlePublic: optionalText }).nullish(),
  processingLevel: optionalText,
  shortName: optionalText,
  shortUnit: optionalText,
  /** What older records have in place of `origins`. */
  source: z
    .object({
      dataPublishedBy: optionalText,
      dataPublisherSource: optionalText,
      link: optionalText,
      name: optionalText,
      retrievedDate: optionalText,
    })
    .nullish(),
  timespan: optionalText,
  type: optionalText,
  unit: optionalText,
  updatePeriodDays: optionalNumber,
});

type RawRecord = z.infer<typeof RecordSchema>;

/** Three parallel arrays, one item per value. `years` counts days for periods under a year. */
const ValuesSchema = z
  .object({
    entities: z.array(z.int()),
    values: z.array(z.union([z.number(), z.string(), z.null()])),
    years: z.array(z.int()),
  })
  .refine(
    ({ entities, values, years }) =>
      entities.length === values.length && years.length === values.length,
  );

type RawValues = z.infer<typeof ValuesSchema>;

/** A producer's own record of the data behind an indicator. */
export interface ProducerRecord {
  readonly accessed?: string;
  readonly citation?: string;
  readonly license?: { readonly name?: string; readonly url?: string };
  readonly producer?: string;
  readonly published?: string;
  readonly title?: string;
  readonly url?: string;
}

/** The entities and times something has values for, in the form a table has them. */
export interface Coverage {
  readonly entities: readonly TableEntity[];
  readonly timeAxis: TimeAxis;
}

/** Everything the upstream says about an indicator, without its values. */
export interface IndicatorRecord extends ColumnDocumentation, Coverage {
  /** How the file of values is written. */
  readonly encoding: {
    readonly conversionFactor: number;
    readonly entityById: ReadonlyMap<number, TableEntity>;
    /** The day number of day 0, for periods under a year. */
    readonly zeroDay: number;
  };
  readonly fetchedAt: number;
  /** Absent when the record doesn't say. */
  readonly isRedistributable?: boolean;
  readonly producerDescription?: string;
  readonly producers: readonly ProducerRecord[];
  readonly ref: IndicatorRef;
}

/** Outcome of {@link IndicatorService.records}. */
export interface IndicatorRecords {
  /** IDs whose record could not be had. */
  readonly failed: readonly number[];
  readonly records: ReadonlyMap<number, IndicatorRecord>;
}

/** An indicator's values with the record that describes them. */
export interface LoadedIndicator {
  readonly record: IndicatorRecord;
  readonly table: DataTable;
}

/** Reads indicators. Keeps records for an hour; values are the caller's to keep. */
export class IndicatorService {
  readonly #client: OwidClient;
  readonly #loads = new SharedLoads<IndicatorRecord>();
  readonly #records = new ByteLruCache<IndicatorRecord>({
    maxBytes: RECORD_CACHE_BYTES,
    ttlMs: CACHE_TTL_MS,
  });

  constructor(client: OwidClient) {
    this.#client = client;
  }

  /** @throws {McpError} `dataset_not_found`, besides what the client throws. */
  record(id: number, call: OwidCall): Promise<IndicatorRecord> {
    return this.#getRecord(id, CACHE_TTL_MS, call);
  }

  /**
   * The records behind a chart's columns. One that can't be had is listed in `failed`, since the
   * chart can be described without it. Only a cancelled call throws.
   */
  async records(ids: Iterable<number>, call: OwidCall): Promise<IndicatorRecords> {
    const distinct = [...new Set(ids)];
    const outcomes = await Promise.allSettled(distinct.map((id) => this.record(id, call)));
    const records = new Map<number, IndicatorRecord>();
    const failed: number[] = [];
    for (const [index, id] of distinct.entries()) {
      const outcome = outcomes[index] as PromiseSettledResult<IndicatorRecord>;
      if (outcome.status === 'fulfilled') records.set(id, outcome.value);
      else if (isSourceFailure(outcome.reason)) failed.push(id);
      else throw outcome.reason;
    }
    return { failed, records };
  }

  /**
   * Loads an indicator's values, converted the way a chart converts them.
   *
   * @throws {McpError} The reasons `dataset_not_found`, `not_redistributable` and
   *   `dataset_too_large`; `SerializationError` for values that contradict each other; besides what
   *   the client throws.
   */
  async load(ref: IndicatorRef, call: OwidCall): Promise<LoadedIndicator> {
    await using requests = new RequestGroup(call);
    const recordRequest = requests.start(this.#getRecord(ref.id, RECORD_REUSE_MS, requests.call));
    const valuesRequest = requests.start(
      this.#client.getJson(indicatorRequest(ref.id, 'data'), ValuesSchema, requests.call),
    );

    // An unknown ID and a restricted indicator both fail here first, with the clearer answer.
    const record = await recordRequest;
    const dataset = formatDatasetRef(ref);
    if (record.isRedistributable === false) throw notRedistributable(dataset, datasetUrl(ref));
    const values = await valuesRequest;
    switch (values.kind) {
      case 'ok':
        return { record, table: buildTable(record, values.value, values.url.href) };
      case 'missing':
        throw sourceUnavailable(
          'Our World in Data describes this indicator but has no values for it.',
          values.url.href,
        );
      case 'forbidden':
        throw values.body === 'html'
          ? requestBlocked(values.url.href)
          : notRedistributable(dataset, datasetUrl(ref));
      case 'too_large':
        throw datasetTooLarge(dataset, values.url.href, values.limitBytes);
    }
  }

  /** Fetches a record, unless a copy no older than `maxAgeMs` is at hand. */
  async #getRecord(id: number, maxAgeMs: number, call: OwidCall): Promise<IndicatorRecord> {
    const cached = this.#records.get(String(id));
    if (cached && Date.now() - cached.fetchedAt < maxAgeMs) return cached;

    return await this.#loads.run(String(id), call, async (shared) => {
      const request = indicatorRequest(id, 'metadata');
      const answer = await this.#client.getJson(request, RecordSchema, shared);
      const ref: IndicatorRef = { id, kind: 'indicator' };
      switch (answer.kind) {
        case 'ok': {
          const record = readRecord(ref, answer.value);
          this.#records.set(String(id), record, approximateByteSize(record));
          return record;
        }
        case 'missing':
          throw datasetNotFound(formatDatasetRef(ref));
        case 'forbidden':
          // Records are open even when values aren't.
          throw requestBlocked(answer.url.href);
        case 'too_large':
          throw sourceUnavailable('The record is larger than this server reads.', answer.url.href, {
            retryable: false,
          });
      }
    });
  }
}

let service: IndicatorService | undefined;

/** Creates the service. Call it in `setup()`. */
export function initIndicatorService(client: OwidClient): IndicatorService {
  service = new IndicatorService(client);
  return service;
}

/** The service {@link initIndicatorService} created. */
export function getIndicatorService(): IndicatorService {
  if (!service) throw new Error('initIndicatorService() has not run; call it in setup().');
  return service;
}

/**
 * What a chart of these indicators covers, joined as the upstream joins them: when any has periods
 * under a year, those set the rows and the yearly ones only fill in. `undefined` without a record.
 */
export function coverageOf(records: readonly Coverage[]): Coverage | undefined {
  const finer = records.filter(({ timeAxis }) => !isYearly(timeAxis.kind));
  const counted = finer.length > 0 ? finer : records;
  const kind = commonKind(counted.map(({ timeAxis }) => timeAxis.kind));
  if (!kind) return;
  const rawEntities = new Map<string, string | undefined>();
  const periods = new Map<string, Period>();
  for (const record of counted) {
    const rawCodes = rawCodesByRecord.get(record);
    for (const entity of record.entities) {
      const code = rawCodes ? rawCodes.get(entity.name) : entity.code;
      if (!rawEntities.has(entity.name) || (code && !rawEntities.get(entity.name))) {
        rawEntities.set(entity.name, code);
      }
    }
    for (const period of record.timeAxis.periods) {
      const shown = record.timeAxis.kind === kind ? period : periodOfDay(period.startDay, kind);
      periods.set(shown.label, shown);
    }
  }
  const entities = identifyEntities(
    [...rawEntities.entries()].map(([name, code]) => ({ code, name })),
  );
  return {
    entities: inNameOrder(entities),
    timeAxis: { kind, periods: inTimeOrder(periods.values()) },
  };
}

function indicatorRequest(id: number, file: 'data' | 'metadata') {
  return { host: 'api', path: `/v1/indicators/${id}.${file}.json` } as const;
}

function readRecord(ref: IndicatorRef, raw: RawRecord): IndicatorRecord {
  const { display, dimensions } = raw;
  const kind = display?.timeInterval ?? 'year';
  const zeroDay = parseDay(display?.zeroDay ?? DEFAULT_ZERO_DAY) ?? Number.NaN;
  const rawEntities = dimensions.entities.values;
  const identified = identifyEntities(rawEntities);
  const entityById = new Map(
    rawEntities.map(({ id }, index) => [id, identified[index] as TableEntity]),
  );
  const periods = new Map<string, Period>();
  for (const { id } of dimensions.years.values) {
    const period = readAxisLabel(labelOfTime(id, kind, zeroDay), kind);
    if (period) periods.set(period.label, period);
  }
  const lastUpdated = lastUpdatedOf(raw);
  const nextUpdate = nextUpdateOf(lastUpdated, raw.updatePeriodDays);
  const record: IndicatorRecord = {
    column: describeColumn(ref, raw, kind, lastUpdated),
    encoding: { conversionFactor: display?.conversionFactor ?? 1, entityById, zeroDay },
    entities: inNameOrder(entityById.values()),
    fetchedAt: Date.now(),
    ...(typeof raw.nonRedistributable === 'boolean' && {
      isRedistributable: !raw.nonRedistributable,
    }),
    ...(raw.descriptionKey && { keyPoints: raw.descriptionKey }),
    ...(nextUpdate && { nextUpdate }),
    ...(raw.descriptionProcessing && { processing: raw.descriptionProcessing }),
    ...(raw.descriptionFromProducer && { producerDescription: raw.descriptionFromProducer }),
    producers: readProducers(raw),
    ref,
    timeAxis: { kind, periods: inTimeOrder(periods.values()) },
  };
  rawCodesByRecord.set(record, new Map(rawEntities.map(({ code, name }) => [name, code])));
  return record;
}

/** The indicator as the column of a table, named and worded as a chart's metadata would have it. */
function describeColumn(
  { id }: IndicatorRef,
  raw: RawRecord,
  kind: TimeKind,
  lastUpdated: string | undefined,
): ColumnSpec {
  const { display, presentation } = raw;
  const isProjection = display?.isProjection === true;
  const name = `${raw.shortName ?? `indicator_${id}`}${isProjection ? PROJECTED_SUFFIX : ''}`;
  const title = presentation?.titlePublic ?? display?.name ?? raw.name ?? name;
  const citation = citationFromIndicator({
    attribution: presentation?.attribution,
    origins: raw.origins,
    processingLevel: raw.processingLevel,
    sourceName: raw.source?.name,
  });
  // The display unit describes the values once they are converted.
  const unit = display?.unit ?? raw.unit;
  const shortUnit = display?.shortUnit ?? raw.shortUnit;
  const notes: readonly AnnotationRecord[] = [
    ...raw.annotations,
    ...parseEntityAnnotationsMap(display?.entityAnnotationsMap ?? ''),
  ];
  return {
    annotations: readAnnotations(notes, kind),
    ...(citation && { citation }),
    ...(raw.descriptionShort && { description: raw.descriptionShort }),
    indicatorId: id,
    ...(lastUpdated && { lastUpdated }),
    name,
    role: isProjection ? 'projection' : 'observation',
    ...(shortUnit && { shortUnit }),
    ...(raw.timespan && { timespan: raw.timespan }),
    title,
    ...(unit && { unit }),
    valueType: valueTypeFor(raw.type),
  };
}

/** The release date in the catalog path, or else the latest day a source was read. */
function lastUpdatedOf({ catalogPath, origins }: RawRecord): string | undefined {
  const version = catalogPath?.split('/')[2];
  if (version && parseDay(version) !== undefined) return version;
  return origins
    .flatMap(({ dateAccessed }) => dateAccessed ?? [])
    .sort()
    .at(-1);
}

/** Left out once it has passed, when it says nothing about the next one. */
function nextUpdateOf(lastUpdated: string | undefined, periodDays: number | undefined) {
  const updatedDay = lastUpdated === undefined ? undefined : parseDay(lastUpdated);
  if (updatedDay === undefined || !periodDays) return;
  const day = updatedDay + periodDays;
  return day * 86_400_000 > Date.now() ? formatDay(day) : undefined;
}

/** Each distinct source once. One record can list the same one seven times. */
function readProducers({ datasetName, origins, source }: RawRecord): readonly ProducerRecord[] {
  const listed = [
    ...origins.map((origin) => ({
      accessed: origin.dateAccessed,
      citation: origin.citationFull,
      license: origin.license,
      producer: origin.producer,
      published: origin.datePublished,
      title: origin.title,
      url: origin.urlMain,
    })),
    ...(source
      ? [
          {
            accessed: source.retrievedDate,
            citation: source.dataPublisherSource,
            license: undefined,
            producer: source.dataPublishedBy ?? source.name,
            published: undefined,
            title: datasetName,
            url: source.link,
          },
        ]
      : []),
  ];
  const distinct = new Map<string, ProducerRecord>();
  for (const { accessed, citation, license, producer, published, title, url } of listed) {
    const key = JSON.stringify([producer, title, citation, url]);
    if (distinct.has(key)) continue;
    distinct.set(key, {
      ...(accessed && { accessed }),
      ...(citation && { citation }),
      ...((license?.name || license?.url) && {
        license: {
          ...(license.name && { name: license.name }),
          ...(license.url && { url: license.url }),
        },
      }),
      ...(producer && { producer }),
      ...(published && { published }),
      ...(title && { title }),
      ...(url && { url }),
    });
  }
  return [...distinct.values()];
}

/** Joins the three arrays into a table through the record's list of entities. */
function buildTable(record: IndicatorRecord, raw: RawValues, url: string): DataTable {
  const { column, encoding, ref, timeAxis } = record;
  const { conversionFactor, entityById, zeroDay } = encoding;
  const { kind } = timeAxis;
  const unreadable = (problem: string, found: unknown): McpError =>
    datasetUnreadable(formatDatasetRef(ref), problem, found);
  const builder = new TableBuilder(kind, [column]);
  const rawCodes = rawCodesByRecord.get(record);
  const timeIndexes = new Map<number, number>();

  for (const [row, value] of raw.values.entries()) {
    const entity = entityById.get(raw.entities[row] as number);
    if (!entity) {
      throw sourceUnavailable(
        "The indicator's values are for an entity its record does not list.",
        url,
      );
    }
    const time = raw.years[row] as number;
    let timeIndex = timeIndexes.get(time);
    if (timeIndex === undefined) {
      timeIndex = builder.timeIndex(labelOfTime(time, kind, zeroDay));
      if (timeIndex === undefined) {
        throw unreadable(`One of its times is not a ${kind}.`, { row, time });
      }
      timeIndexes.set(time, timeIndex);
    }
    const rawCode = rawCodes ? rawCodes.get(entity.name) : entity.code;
    builder.startRow(builder.entityIndex(entity.name, rawCode), timeIndex);
    if (value === null || (typeof value === 'string' && value.trim() === '')) continue;
    // As in a chart, only what the file holds as a number is converted.
    const cell = typeof value === 'number' ? value * conversionFactor : value;
    if (column.valueType === 'text') {
      builder.setText(0, String(cell));
      continue;
    }
    const number = typeof cell === 'number' ? cell : readNumber(cell, 0, cell.length);
    if (number === undefined) {
      throw unreadable('One of its values is text in a column of numbers.', { row, value });
    }
    builder.setNumber(0, number);
  }

  const result = builder.finish();
  if (!result.ok) {
    throw unreadable('Two of its values are for one entity and time.', result.problem);
  }
  return result.table;
}

/** A time as the CSV of a chart spells it. */
function labelOfTime(time: number, kind: TimeKind, zeroDay: number): string {
  return isYearly(kind) ? String(time) : periodOfDay(zeroDay + time, kind).label;
}

/** The coarsest unit that can hold periods of all the given ones. Weeks fit in no other. */
function commonKind(kinds: readonly TimeKind[]): TimeKind | undefined {
  const distinct = new Set(kinds);
  if (distinct.size <= 1) return kinds[0];
  if (distinct.has('day') || distinct.has('week')) return 'day';
  return distinct.has('month') ? 'month' : 'year';
}

/** In the order a table lists them. */
function inNameOrder(entities: Iterable<TableEntity>): readonly TableEntity[] {
  return [...entities].sort(compareNames);
}

function inTimeOrder(periods: Iterable<Period>): readonly Period[] {
  return [...periods].sort((a, b) => a.anchorDay - b.anchorDay);
}
