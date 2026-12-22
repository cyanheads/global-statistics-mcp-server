/**
 * @fileoverview Joins what a dataset's columns say with the records of the indicators behind them:
 * coverage, original producers, terms, projections and names.
 * @module services/owid/dataset-description
 */

import { type ColumnAnnotation, readAnnotations } from './annotations.js';
import { PROJECTED_SUFFIX, spellAsCsv } from './chart-columns.js';
import type { ColumnDocumentation, ColumnSpec } from './data-table.js';
import {
  type Coverage,
  coverageOf,
  type IndicatorRecord,
  type ProducerRecord,
} from './indicator-service.js';
import { isYearly, type TimeKind } from './periods.js';

/** A column with what its indicator's record adds. */
export interface DescribedColumn extends ColumnDocumentation {
  /** Absent when only the record could say, and there is none. */
  readonly isProjection?: boolean;
  /** The producer's own account of the data. */
  readonly producerDescription?: string;
}

/** A producer's record with the columns it stands behind. */
export interface DatasetProducer extends ProducerRecord {
  readonly columns: readonly string[];
}

/** A dataset's documentation, joined. Its lists of names use the names in `columns`. */
export interface DatasetDescription {
  readonly columns: readonly DescribedColumn[];
  /** Value columns left out of `coverage`, `isRedistributable` and `producers`. */
  readonly columnsWithoutRecord: readonly string[];
  /** Absent when no value column has a record. */
  readonly coverage?: Coverage;
  /** Absent when no record forbids re-sharing but not every value column's record allows it. */
  readonly isRedistributable?: boolean;
  readonly producers: readonly DatasetProducer[];
  /** Columns the data tools may spell differently, since their indicators have no short name. */
  readonly respelled: readonly string[];
  /** Value columns by what their record says of re-sharing. One that doesn't say is in neither. */
  readonly sharing: {
    readonly allowed: readonly string[];
    readonly forbidden: readonly string[];
  };
  /** Yearly columns beside finer ones. Their values repeat, and `coverage` doesn't count them. */
  readonly yearlyAmongFiner: readonly string[];
}

/** A column that holds values, not a label, with its record when there is one. */
interface ValueColumn {
  readonly name: string;
  readonly record: IndicatorRecord | undefined;
}

/**
 * Joins columns with their records. An indicator read on its own is a dataset of one column, whose
 * documentation and record are the same object.
 */
export function describeDataset(
  documented: readonly ColumnDocumentation[],
  records: ReadonlyMap<number, IndicatorRecord>,
): DatasetDescription {
  const joined = documented.map((documentation) => {
    const { indicatorId, role } = documentation.column;
    const record =
      role === 'label' || indicatorId === undefined ? undefined : records.get(indicatorId);
    return { documentation, record, ...nameColumn(documentation.column, record) };
  });
  const values = joined.filter(({ documentation }) => documentation.column.role !== 'label');
  const recorded = values.flatMap(({ name, record }) => (record ? [{ name, record }] : []));
  const coverage = coverageOf(recorded.map(({ record }) => record));
  const timeKind = coverage?.timeAxis.kind;
  const isRedistributable = canRedistribute(values);
  const namesWhere = (test: (record: IndicatorRecord) => boolean) =>
    recorded.filter(({ record }) => test(record)).map(({ name }) => name);

  return {
    columns: joined.map(({ documentation, name, record }) =>
      describeColumn(documentation, name, record, timeKind),
    ),
    columnsWithoutRecord: values.filter(({ record }) => !record).map(({ name }) => name),
    ...(coverage && { coverage }),
    ...(isRedistributable !== undefined && { isRedistributable }),
    producers: mergeProducers(recorded),
    respelled: joined.filter(({ isNameCertain }) => !isNameCertain).map(({ name }) => name),
    sharing: {
      allowed: namesWhere((record) => record.isRedistributable === true),
      forbidden: namesWhere((record) => record.isRedistributable === false),
    },
    yearlyAmongFiner:
      timeKind && !isYearly(timeKind) ? namesWhere(({ timeAxis }) => isYearly(timeAxis.kind)) : [],
  };
}

/**
 * The name the data tools use, as far as it can be told without the CSV. Metadata doesn't mark
 * projections, whose names the CSV ends in `__projected`. It also has the full name of an indicator
 * without a short one, where the CSV respells the display name, which can be other words.
 */
function nameColumn(
  { name, role }: ColumnSpec,
  record: IndicatorRecord | undefined,
): { readonly isNameCertain: boolean; readonly name: string } {
  const isProjection = record?.column.role === 'projection';
  const suffix = isProjection && !name.endsWith(PROJECTED_SUFFIX) ? PROJECTED_SUFFIX : '';
  // A record's column is named by the short name, so the two agree whenever there is one.
  if (role === 'label' || record?.column.name === `${name}${suffix}`) {
    return { isNameCertain: true, name: `${name}${suffix}` };
  }
  const respelled = spellAsCsv(name);
  return { isNameCertain: !record && respelled === name, name: `${respelled}${suffix}` };
}

function describeColumn(
  documentation: ColumnDocumentation,
  name: string,
  record: IndicatorRecord | undefined,
  timeKind: TimeKind | undefined,
): DescribedColumn {
  const { column } = documentation;
  const annotations = timeKind
    ? column.annotations.flatMap((annotation) => respellTimes(annotation, timeKind))
    : column.annotations;
  const named = { ...column, annotations, name };
  const isProjection = column.role === 'projection' || record?.column.role === 'projection';
  const isProjectionKnown = record !== undefined || column.role !== 'observation';
  return {
    ...documentation,
    column:
      column.role === 'label'
        ? named
        : { ...named, role: isProjection ? 'projection' : 'observation' },
    ...(isProjectionKnown && { isProjection }),
    ...(record?.producerDescription && { producerDescription: record.producerDescription }),
  };
}

/** A note with its times in the dataset's own unit, as the data tools show and accept them. */
function respellTimes(
  annotation: ColumnAnnotation,
  timeKind: TimeKind,
): readonly ColumnAnnotation[] {
  const { timing } = annotation;
  if (timing.kind !== 'break' && timing.kind !== 'range') return [annotation];
  const { entities, text } = annotation;
  const [time, timeEnd] = [timing.from.label, timing.to.label];
  return readAnnotations([{ entities, text, time, timeEnd }], timeKind);
}

/** One refusal decides it. Otherwise every column has to be known to be free. */
function canRedistribute(values: readonly ValueColumn[]): boolean | undefined {
  const answers = values.map(({ record }) => record?.isRedistributable);
  if (answers.includes(false)) return false;
  return answers.length > 0 && answers.every((answer) => answer) ? true : undefined;
}

/**
 * Lists each producer's record once, with every column it is behind. Records that differ in a date
 * or a licence stay apart, because either would be wrong for some of the columns.
 */
function mergeProducers(
  recorded: readonly { readonly name: string; readonly record: IndicatorRecord }[],
): readonly DatasetProducer[] {
  const merged = new Map<string, ProducerRecord & { readonly columns: string[] }>();
  for (const { name, record } of recorded) {
    for (const producer of record.producers) {
      const key = JSON.stringify(producer);
      const existing = merged.get(key);
      if (existing) existing.columns.push(name);
      else merged.set(key, { ...producer, columns: [name] });
    }
  }
  return [...merged.values()];
}
